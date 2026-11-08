// v3.82 小程序业务单据基本盘：销售退货 / 采购退货
// 只读定位：移动端查单据状态/明细，开单与审核仍在 Web / 安卓端完成。
const api = require('../../utils/request.js');
const { ensureLogin, toast, money } = require('../../utils/util.js');

function fmtTime(ts) {
  const n = Number(ts);
  if (!n) return '';
  const d = new Date(n);
  const p = (x) => (x < 10 ? '0' + x : '' + x);
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

const STATUS = { draft: '草稿', confirmed: '已确认', cancelled: '已取消' };

Page({
  data: {
    kind: 'sale', filter: '', list: [], loading: false, detail: null,
    count: 0, totalText: '¥0.00',
  },

  onShow() { if (ensureLogin()) this.load(); },

  onPullDownRefresh() { this.load().then(() => wx.stopPullDownRefresh()); },

  onKind(e) {
    this.setData({ kind: e.currentTarget.dataset.v || 'sale', filter: '' }, () => this.load());
  },

  async load() {
    this.setData({ loading: true });
    const path = this.data.kind === 'purchase' ? '/api/purchase-returns' : '/api/returns';
    try {
      const r = await api.get(path + '?status=' + this.data.filter + '&page=1&pageSize=30');
      const rows = (r && r.rows) || [];
      const purchase = this.data.kind === 'purchase';
      const list = rows.map((x) => ({
        id: x.id,
        code: x.code || ('#' + x.id),
        party: (purchase ? x.supplier_name : x.customer_name) || '未指定往来单位',
        wh: x.warehouse_name || '',
        source: x.source_code || '',
        amount: money(x.total || 0),
        status: x.status || '',
        statusLabel: STATUS[x.status] || x.status || '',
        time: fmtTime(x.created_at),
        reason: x.reason || x.note || '',
      }));
      this.setData({
        list, count: rows.length,
        totalText: money(rows.reduce((n, x) => n + Number(x.total || 0), 0)),
      });
    } catch (e) {
      toast(e.message || '退货单加载失败');
      this.setData({ list: [], count: 0 });
    } finally {
      this.setData({ loading: false });
    }
  },

  onFilter(e) {
    this.setData({ filter: e.currentTarget.dataset.v || '' }, () => this.load());
  },

  onDetail(e) {
    const row = this.data.list[Number(e.currentTarget.dataset.i)];
    if (row) this.setData({ detail: row });
  },

  closeDetail() { this.setData({ detail: null }); },

  noop() {},
});
