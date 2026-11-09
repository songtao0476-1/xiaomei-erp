// v3.82 只读列表 + v3.88 移动端开单：销售退货 / 采购退货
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
    lines: [], code: '', note: '', total: 0, stockWarn: 0, trackedCnt: 0,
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
    this.setData({ mode: 'create', whIndex: -1, partyIndex: 0, lines: [], code: '', note: '', total: 0, stockWarn: 0, trackedCnt: 0 });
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
    if (this.data.partyIndex < 0) { toast(this.data.kind === 'purchase' ? '请选择供应商' : '请选择客户'); return; }
    if (!this.data.lines.length) { toast('请先添加商品'); return; }
    if (this.data.trackedCnt > 0) {
      wx.showModal({ title: '该单需在电脑或安卓端开', content: '明细含序列号追踪商品，需逐件登记序列号。请在网页端或安卓端完成退货。', showCancel: false });
      return;
    }
    const wh = this.data.warehouses[this.data.whIndex];
    const base = {
      warehouse_id: wh.id,
      items: this.data.lines.map((l) => ({ product_id: l.product_id, qty: l.qty, price: l.price })),
    };
    if (this.data.partyIndex > 0) {
      const id = this.data.parties[this.data.partyIndex - 1].id;
      if (this.data.kind === 'purchase') base.supplier_id = id; else base.customer_id = id;
    }
    if (this.data.note.trim()) base.note = this.data.note.trim();

    const sale = this.data.kind !== 'purchase';
    const createPath = sale ? '/api/returns' : '/api/purchase-returns';
    const confirmPath = sale ? '/api/returns/{id}/confirm' : '/api/purchase-returns/{id}/confirm';
    const label = sale ? '销售退货' : '采购退货';
    try {
      const r = await this.submitPipeline(() => base, createPath, confirmPath, 'id');
      wx.showModal({ title: '退货成功', content: label + '单 #' + r.id + ' 已提交', showCancel: false, success: () => this.exitCreate() });
    } catch (e) { toast(e.message || '提交失败'); }
  },

  noop() {},
}));
