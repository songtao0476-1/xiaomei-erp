// v3.82 小程序业务单据基本盘：库存调拨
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
    filter: '', list: [], loading: false, detail: null,
    count: 0, qtyText: '0',
  },

  onShow() { if (ensureLogin()) this.load(); },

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
        id: x.id,
        code: x.code || ('#' + x.id),
        from: names[x.from_wh] || ('仓库#' + x.from_wh),
        to: names[x.to_wh] || ('仓库#' + x.to_wh),
        qty: Number(x.items_qty || 0),
        status: x.status || '',
        statusLabel: STATUS[x.status] || x.status || '',
        time: fmtTime(x.created_at),
        note: x.note || '',
      }));
      this.setData({
        list, count: rows.length,
        qtyText: String(list.reduce((n, x) => n + x.qty, 0)),
      });
    } catch (e) {
      toast(e.message || '调拨单加载失败');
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
