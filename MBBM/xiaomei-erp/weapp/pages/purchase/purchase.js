// v3.82 只读列表 + v3.88 移动端开单 + v3.91 序列号逐件登记（现场收货连 SN 一起录）
const api = require('../../utils/request.js');
const { ensureLogin, toast, money, receiptWarn } = require('../../utils/util.js');
const { editor } = require('../../utils/tradeCreate.js');

function fmtTime(ts) {
  const n = Number(ts);
  if (!n) return '';
  const d = new Date(n);
  const p = (x) => (x < 10 ? '0' + x : '' + x);
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

const STATUS = { draft: '草稿', confirmed: '已确认', partial: '部分入库', completed: '已完成', cancelled: '已取消' };

Page(Object.assign({}, editor, {
  data: {
    mode: 'list', // list | create
    filter: '', list: [], loading: false, detail: null,
    count: 0, totalText: '¥0.00',
    // 开单区
    warehouses: [], whNames: ['请选择入库仓库'], whIndex: -1,
    suppliers: [], supNames: ['不指定供应商'], supIndex: 0,
    lines: [], code: '', note: '', total: 0, stockWarn: 0, trackedCnt: 0, serialShort: 0, creating: false,
  },

  onShow() { if (ensureLogin()) { if (this.data.mode === 'list') this.load(); } },
  onPullDownRefresh() { this.load().then(() => wx.stopPullDownRefresh()); },

  // ---- 列表 ----
  async load() {
    this.setData({ loading: true });
    try {
      const r = await api.get('/api/purchases?status=' + this.data.filter + '&page=1&pageSize=30');
      const rows = (r && r.rows) || [];
      const list = rows.map((x) => ({
        id: x.id, code: x.code || ('#' + x.id),
        party: x.supplier_name || '未指定供应商',
        wh: x.warehouse_name || '', amount: money(x.total || 0),
        status: x.status || '', statusLabel: STATUS[x.status] || x.status || '',
        time: fmtTime(x.created_at), note: x.note || '', model: x.machine_model_name || '',
      }));
      this.setData({ list, count: rows.length, totalText: money(rows.reduce((n, x) => n + Number(x.total || 0), 0)) });
    } catch (e) {
      toast(e.message || '采购单加载失败');
      this.setData({ list: [], count: 0 });
    } finally {
      this.setData({ loading: false });
    }
  },
  onFilter(e) { this.setData({ filter: e.currentTarget.dataset.v || '' }, () => this.load()); },
  onDetail(e) { const row = this.data.list[Number(e.currentTarget.dataset.i)]; if (row) this.setData({ detail: row }); },
  closeDetail() { this.setData({ detail: null }); },

  // ---- 开单 ----
  async enterCreate() {
    if (!ensureLogin()) return;
    this.setData({ mode: 'create', whIndex: -1, supIndex: 0, lines: [], code: '', note: '', total: 0, stockWarn: 0, trackedCnt: 0, serialShort: 0 });
    this.loadMeta();
  },
  exitCreate() { this.setData({ mode: 'list' }); this.load(); },

  async loadMeta() {
    try {
      const [wh, su] = await Promise.all([
        api.get('/api/warehouses'),
        api.get('/api/suppliers?pageSize=200'),
      ]);
      const warehouses = (wh && wh.rows) || [];
      const suppliers = (su && su.rows) || [];
      this.setData({
        warehouses,
        whNames: ['请选择入库仓库'].concat(warehouses.map((w) => w.name)),
        suppliers,
        supNames: ['不指定供应商'].concat(suppliers.map((s) => s.name)),
      });
    } catch (e) { toast(e.message || '加载基础数据失败'); }
  },
  onWhChange(e) { this.setData({ whIndex: Number(e.detail.value) }); },
  onSupChange(e) { this.setData({ supIndex: Number(e.detail.value) }); },
  currentWhId() { const w = this.data.warehouses[this.data.whIndex]; return w ? w.id : null; },
  linePrice(p) { return Number(p.cost_price || p.price || 0); },

  async onSubmit() {
    if (this.data.mode !== 'create') return;
    if (this.data.whIndex < 0) { toast('请先选择入库仓库'); return; }
    if (!this.data.lines.length) { toast('请先添加商品'); return; }
    // v3.91：序列号追踪件改为「逐件登记」，不再甩给网页/安卓端。
    // 登记件数必须与数量配平 —— 少登记会让库存有货却查无此件，多登记会注册出无货件。
    if (this.data.serialShort > 0) {
      wx.showModal({
        title: '序列号未配平',
        content: '有 ' + this.data.serialShort + ' 项追踪件的序列号件数与数量不一致，请逐件录入或扫码补齐。',
        showCancel: false,
      });
      return;
    }
    if (this.data.stockWarn > 0) {
      const ok = await new Promise((r) => wx.showModal({ title: '库存不足', content: '有 ' + this.data.stockWarn + ' 项本仓可用量不足，仍可入库（入库是增加库存）。仍要提交吗？', success: (x) => r(!!x.confirm), fail: () => r(false) }));
      if (!ok) return;
    }
    const wh = this.data.warehouses[this.data.whIndex];
    const body = {
      warehouse_id: wh.id,
      items: this.data.lines.map((l) => {
        const it = { product_id: l.product_id, qty: l.qty, price: l.price };
        // 后端 confirmPurchase → applyPurchaseSerials 按行登记为「在库」，并记 in_ref=单号
        if (l.tracked && (l.serials || []).length) it.serial_nos = l.serials;
        return it;
      }),
    };
    if (this.data.supIndex > 0) body.supplier_id = this.data.suppliers[this.data.supIndex - 1].id;
    if (this.data.note.trim()) body.note = this.data.note.trim();
    try {
      const r = await this.submitPipeline(() => body, '/api/purchases', '/api/purchases/{id}/confirm', 'id');
      const ser = (r && r.confirm && r.confirm.serials) || null;
      let tip = ser && Number(ser.registered) > 0
        ? '采购单 #' + r.id + ' 已入库，登记序列号 ' + ser.registered + ' 件'
          + (ser.skipped && ser.skipped.length ? '（跳过已存在 ' + ser.skipped.length + ' 件）' : '')
        : '采购单 #' + r.id + ' 已提交并入库';
      // v3.99：回执里的件告警同样要露出来，别让「已入库」盖掉「有 N 件没回写」
      const warn = receiptWarn(r && r.confirm);
      if (warn) tip += '\n\n⚠ ' + warn;
      wx.showModal({ title: '入库成功', content: tip, showCancel: false, success: () => this.exitCreate() });
    } catch (e) { toast(e.message || '提交失败'); }
  },

  noop() {},
}));
