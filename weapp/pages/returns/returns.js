// v3.82 只读列表 + v3.88 移动端开单 + v3.93 退货逐件指定序列号
const api = require('../../utils/request.js');
const { ensureLogin, toast, money } = require('../../utils/util.js');
const { editor } = require('../../utils/tradeCreate.js');

function fmtTime(ts) {
  const n = Number(ts);
  if (!n) return '';
  const d = new Date(n);
  const p = (x) => (x < 10 ? '0' + x : '' + x);
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

const STATUS = { draft: '草稿', confirmed: '已确认', cancelled: '已取消' };

Page(Object.assign({}, editor, {
  data: {
    kind: 'sale', // sale | purchase
    mode: 'list', filter: '', list: [], loading: false, detail: null,
    count: 0, totalText: '¥0.00',
    warehouses: [], whNames: ['请选择退货仓库'], whIndex: -1,
    parties: [], partyNames: ['不指定'], partyIndex: 0,
    lines: [], code: '', note: '', total: 0, stockWarn: 0, trackedCnt: 0, serialShort: 0,
    // v3.93 逐件指定：销售从「该客户已售件」里选，采购从「本仓在库件」里选
    showSerials: false, serialLine: -1, serialTarget: null,
    serialAvailable: [], serialSelected: [], serialLoading: false,
  },

  onShow() { if (ensureLogin()) { if (this.data.mode === 'list') this.load(); } },
  onPullDownRefresh() { this.load().then(() => wx.stopPullDownRefresh()); },

  onKind(e) {
    const kind = e.currentTarget.dataset.v || 'sale';
    this.setData({ kind, filter: '', partyIndex: 0 }, () => {
      if (this.data.mode === 'list') this.load(); else this.loadMeta();
    });
  },

  async load() {
    this.setData({ loading: true });
    const path = this.data.kind === 'purchase' ? '/api/purchase-returns' : '/api/returns';
    try {
      const r = await api.get(path + '?status=' + this.data.filter + '&page=1&pageSize=30');
      const rows = (r && r.rows) || [];
      const purchase = this.data.kind === 'purchase';
      const list = rows.map((x) => ({
        id: x.id, code: x.code || ('#' + x.id),
        party: (purchase ? x.supplier_name : x.customer_name) || '未指定往来单位',
        wh: x.warehouse_name || '', source: x.source_code || '',
        amount: money(x.total || 0),
        status: x.status || '', statusLabel: STATUS[x.status] || x.status || '',
        time: fmtTime(x.created_at), reason: x.reason || x.note || '',
      }));
      this.setData({ list, count: rows.length, totalText: money(rows.reduce((n, x) => n + Number(x.total || 0), 0)) });
    } catch (e) {
      toast(e.message || '退货单加载失败');
      this.setData({ list: [], count: 0 });
    } finally {
      this.setData({ loading: false });
    }
  },
  onFilter(e) { this.setData({ filter: e.currentTarget.dataset.v || '' }, () => this.load()); },
  onDetail(e) { const row = this.data.list[Number(e.currentTarget.dataset.i)]; if (row) this.setData({ detail: row }); },
  closeDetail() { this.setData({ detail: null }); },

  async enterCreate() {
    if (!ensureLogin()) return;
    this.setData({ mode: 'create', whIndex: -1, partyIndex: 0, lines: [], code: '', note: '', total: 0, stockWarn: 0, trackedCnt: 0, serialShort: 0 });
    this.loadMeta();
  },
  exitCreate() { this.setData({ mode: 'list' }); this.load(); },

  async loadMeta() {
    try {
      const [wh, pa] = await Promise.all([
        api.get('/api/warehouses'),
        api.get(this.data.kind === 'purchase' ? '/api/suppliers?pageSize=200' : '/api/customers?pageSize=200'),
      ]);
      const warehouses = (wh && wh.rows) || [];
      const parties = (pa && pa.rows) || [];
      this.setData({
        warehouses,
        whNames: ['请选择退货仓库'].concat(warehouses.map((w) => w.name)),
        parties,
        partyNames: ['不指定'].concat(parties.map((x) => x.name)),
      });
    } catch (e) { toast(e.message || '加载基础数据失败'); }
  },
  onWhChange(e) { this.setData({ whIndex: Number(e.detail.value) }); },
  onPartyChange(e) { this.setData({ partyIndex: Number(e.detail.value) }); },
  currentWhId() { const w = this.data.warehouses[this.data.whIndex]; return w ? w.id : null; },
  linePrice(p) { return Number(this.data.kind === 'purchase' ? (p.cost_price || p.price || 0) : (p.sale_price || p.price || 0)); },

  async onSubmit() {
    if (this.data.mode !== 'create') return;
    if (this.data.whIndex < 0) { toast('请先选择退货仓库'); return; }
    const sale = this.data.kind !== 'purchase';
    if (this.data.partyIndex <= 0) { toast(sale ? '销售退货必须指定客户' : '请选择供应商'); return; }
    if (!this.data.lines.length) { toast('请先添加商品'); return; }
    // v3.93 追踪件不再甩给网页/安卓。未指定件时后端只在「候选件数恰好等于退货数」才自动认定，
    // 其余只入库存、不回写件状态 —— 后果必须说清楚，让人自己决定要不要补录。
    if (this.data.serialShort > 0) {
      const ok = await new Promise((res) => wx.showModal({
        title: '未指定序列号',
        content: '有 ' + this.data.serialShort + ' 项追踪件未逐件指定。候选件数与退货数一致时会自动认定；否则只入库存、件状态不变（该件仍挂原客户 / 仍在库）。仍要提交吗？',
        success: (x) => res(!!x.confirm), fail: () => res(false),
      }));
      if (!ok) return;
    }
    const wh = this.data.warehouses[this.data.whIndex];
    const base = {
      warehouse_id: wh.id,
      items: this.data.lines.map((l) => {
        const it = { product_id: l.product_id, qty: l.qty, price: l.price };
        // 后端 confirmSaleReturn/confirmPurchaseReturn → planReturnSerials 按行回写件状态
        if (l.tracked && (l.serials || []).length) it.serial_nos = l.serials;
        return it;
      }),
    };
    if (this.data.partyIndex > 0) {
      const id = this.data.parties[this.data.partyIndex - 1].id;
      if (this.data.kind === 'purchase') base.supplier_id = id; else base.customer_id = id;
    }
    if (this.data.note.trim()) base.note = this.data.note.trim();

    const createPath = sale ? '/api/returns' : '/api/purchase-returns';
    const confirmPath = sale ? '/api/returns/{id}/confirm' : '/api/purchase-returns/{id}/confirm';
    const label = sale ? '销售退货' : '采购退货';
    try {
      const r = await this.submitPipeline(() => base, createPath, confirmPath, 'id');
      const ser = (r && r.confirm && r.confirm.serials) || null;
      let tip = label + '单 #' + r.id + ' 已提交';
      if (ser && Number(ser.reverted) > 0) tip += '，已回写 ' + ser.reverted + ' 件序列号';
      const warn = (ser && ser.warnings) || [];
      if (warn.length) tip += '\n⚠ ' + warn.join('；');
      wx.showModal({ title: warn.length ? '退货完成（有待核对）' : '退货成功', content: tip, showCancel: false, success: () => this.exitCreate() });
    } catch (e) { toast(e.message || '提交失败'); }
  },

  // ===================== v3.93 逐件指定 =====================
  async openSerials(e) {
    const i = Number(e.currentTarget.dataset.i);
    const line = this.data.lines[i];
    if (!line) return;
    const sale = this.data.kind !== 'purchase';
    this.setData({
      showSerials: true, serialLine: i,
      serialTarget: { name: line.name, need: Number(line.qty) || 0 },
      serialAvailable: [], serialSelected: (line.serials || []).slice(), serialLoading: true,
    });
    try {
      let q = '/api/serials?product_id=' + encodeURIComponent(line.product_id) + '&page_size=200';
      if (sale) {
        const cus = this.data.parties[this.data.partyIndex - 1];
        q += '&status=sold' + (cus ? '&party_id=' + encodeURIComponent(cus.id) : '');
      } else {
        const wh = this.data.warehouses[this.data.whIndex];
        q += '&status=instock' + (wh ? '&warehouse_id=' + encodeURIComponent(wh.id) : '');
      }
      const r = await api.get(q);
      const sel = this.data.serialSelected;
      const rows = ((r && r.rows) || []).map((x) => ({ sn: x.sn, on: sel.indexOf(x.sn) >= 0 }));
      this.setData({ serialAvailable: rows, serialLoading: false });
    } catch (err) {
      this.setData({ serialLoading: false });
      toast(err.message || '加载可退件失败');
    }
  },
  closeSerials() { this.setData({ showSerials: false }); },
  toggleSerial(e) {
    const sn = e.currentTarget.dataset.sn;
    const need = Number(this.data.serialTarget && this.data.serialTarget.need) || 0;
    const sel = this.data.serialSelected.slice();
    const at = sel.indexOf(sn);
    if (at >= 0) sel.splice(at, 1);
    else {
      if (need > 0 && sel.length >= need) { toast('只需选 ' + need + ' 件（与退货数量一致）'); return; }
      sel.push(sn);
    }
    // wxml 不支持数组方法，勾选态用每行 on 标记（v3.90 同款）
    const rows = this.data.serialAvailable.map((x) => ({ sn: x.sn, on: sel.indexOf(x.sn) >= 0 }));
    this.setData({ serialSelected: sel, serialAvailable: rows });
  },
  confirmSerials() {
    const i = this.data.serialLine;
    const need = Number(this.data.serialTarget && this.data.serialTarget.need) || 0;
    const sel = this.data.serialSelected.slice();
    if (need > 0 && sel.length !== need) { toast('需选满 ' + need + ' 件（与数量一致）'); return; }
    const lines = this.data.lines.slice();
    if (!lines[i]) { this.setData({ showSerials: false }); return; }
    lines[i].serials = sel;
    this.setData({ showSerials: false });
    this.recalc(lines);
  },

  noop() {},
}));
