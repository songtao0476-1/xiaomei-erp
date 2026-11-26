// v3.82 只读列表 + v3.88 移动端开单：库存调拨（多仓之间现场调货）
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

const STATUS = { draft: '草稿', confirmed: '已调出', cancelled: '已取消' };

Page(Object.assign({}, editor, {
  data: {
    mode: 'list', filter: '', list: [], loading: false, detail: null,
    count: 0,
    warehouses: [], whNames: ['请选择仓库'], fromIndex: -1, toIndex: -1,
    lines: [], code: '', note: '', total: 0, stockWarn: 0, trackedCnt: 0,
  },

  onShow() { if (ensureLogin()) { if (this.data.mode === 'list') this.load(); } },
  onPullDownRefresh() { this.load().then(() => wx.stopPullDownRefresh()); },

  async load() {
    this.setData({ loading: true });
    try {
      const [r, wh] = await Promise.all([
        api.get('/api/transfers?status=' + this.data.filter + '&page=1&pageSize=30'),
        api.get('/api/warehouses').catch(() => null),
      ]);
      const names = {};
      (((wh && wh.rows) || [])).forEach((x) => { names[x.id] = x.name || ''; });
      const rows = (r && r.rows) || [];
      const list = rows.map((x) => ({
        id: x.id, code: x.code || ('#' + x.id),
        from: names[x.from_wh] || ('仓库#' + x.from_wh),
        to: names[x.to_wh] || ('仓库#' + x.to_wh),
        qty: Number(x.items_qty || 0),
        status: x.status || '', statusLabel: STATUS[x.status] || x.status || '',
        time: fmtTime(x.created_at), note: x.note || '',
      }));
      this.setData({ list, count: rows.length });
    } catch (e) {
      toast(e.message || '调拨单加载失败');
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
    this.setData({ mode: 'create', fromIndex: -1, toIndex: -1, lines: [], code: '', note: '', total: 0, stockWarn: 0, trackedCnt: 0 });
    this.loadMeta();
  },
  exitCreate() { this.setData({ mode: 'list' }); this.load(); },

  async loadMeta() {
    try {
      const wh = await api.get('/api/warehouses');
      const warehouses = (wh && wh.rows) || [];
      this.setData({ warehouses, whNames: ['请选择仓库'].concat(warehouses.map((w) => w.name)) });
    } catch (e) { toast(e.message || '加载仓库失败'); }
  },
  onFromChange(e) { this.setData({ fromIndex: Number(e.detail.value) }); },
  onToChange(e) { this.setData({ toIndex: Number(e.detail.value) }); },
  currentWhId() { const w = this.data.warehouses[this.data.fromIndex]; return w ? w.id : null; },
  linePrice(p) { return 0; },

  async onSubmit() {
    if (this.data.mode !== 'create') return;
    if (this.data.fromIndex < 0 || this.data.toIndex < 0) { toast('请选择调出与调入仓库'); return; }
    if (this.data.fromIndex === this.data.toIndex) { toast('调出与调入仓库不能相同'); return; }
    if (!this.data.lines.length) { toast('请先添加商品'); return; }
    if (this.data.trackedCnt > 0) {
      wx.showModal({ title: '该单需在电脑或安卓端开', content: '明细含序列号追踪商品，需逐件登记序列号。请在网页端或安卓端完成调拨。', showCancel: false });
      return;
    }
    const from = this.data.warehouses[this.data.fromIndex];
    const to = this.data.warehouses[this.data.toIndex];
    const body = {
      from_wh: from.id, to_wh: to.id,
      items: this.data.lines.map((l) => ({ product_id: l.product_id, qty: l.qty })),
    };
    if (this.data.note.trim()) body.note = this.data.note.trim();
    try {
      const r = await this.submitPipeline(() => body, '/api/transfers', '/api/transfers/{id}/confirm', 'id');
      // v3.92 回执带序列号随货迁移结果与告警（缺口不阻断单据，但必须让用户看见）
      const ser = (r && r.confirm && r.confirm.serials) || null;
      const warn = (r && r.confirm && r.confirm.warnings) || [];
      let tip = '调拨单 #' + r.id + ' 已提交并出库';
      if (ser && Number(ser.moved) > 0) tip += '，序列号随货迁仓 ' + ser.moved + ' 件';
      if (warn.length) tip += '\n⚠ ' + warn.join('；');
      wx.showModal({ title: warn.length ? '调拨完成（有待核对）' : '调拨成功', content: tip, showCancel: false, success: () => this.exitCreate() });
    } catch (e) { toast(e.message || '提交失败'); }
  },

  noop() {},
}));
