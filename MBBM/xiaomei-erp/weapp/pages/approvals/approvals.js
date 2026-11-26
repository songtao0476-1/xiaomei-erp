// v3.81 小程序审批中心（对齐 Web 端 /api/approvals 系列）
const api = require('../../utils/request.js');
const { ensureLogin, toast, money } = require('../../utils/util.js');

function fmtTime(ts) {
  const n = Number(ts);
  if (!n) return '';
  const d = new Date(n);
  const p = (x) => (x < 10 ? '0' + x : '' + x);
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

const STATUS = { pending: '待审批', approved: '已通过', rejected: '已驳回' };
const REF = { sale: '销售单', purchase: '采购单', transfer: '调拨单', stocktake: '盘点单' };

Page({
  data: {
    filter: 'pending', list: [], total: 0, pending: 0, loading: false,
    detail: null, logs: [],
  },

  onShow() { if (ensureLogin()) this.load(); },

  onPullDownRefresh() { this.load().then(() => wx.stopPullDownRefresh()); },

  async load() {
    this.setData({ loading: true });
    try {
      const [r, c] = await Promise.all([
        api.get('/api/approvals?status=' + this.data.filter + '&page=1&pageSize=30'),
        api.get('/api/approvals/count').catch(() => null),
      ]);
      const list = ((r && r.rows) || []).map((x) => ({
        id: x.id,
        ref_type: x.ref_type || '',
        ref_id: x.ref_id || 0,
        typeLabel: REF[x.ref_type] || x.ref_type || '单据',
        code: (x.doc && x.doc.code) || ('#' + x.ref_id),
        party: (x.doc && x.doc.party_name) || '',
        amount: money((x.doc && x.doc.total) || 0),
        status: x.status || '',
        statusLabel: STATUS[x.status] || x.status || '',
        submitter: x.submitter_name || '',
        time: fmtTime(x.submitted_at || x.created_at),
      }));
      this.setData({ list, total: (r && r.total) || 0, pending: (c && c.n) || 0 });
    } catch (e) {
      toast(e.message || '审批列表加载失败');
      this.setData({ list: [], total: 0 });
    } finally {
      this.setData({ loading: false });
    }
  },

  onFilter(e) {
    this.setData({ filter: e.currentTarget.dataset.v || 'pending' }, () => this.load());
  },

  async onDetail(e) {
    const row = this.data.list[Number(e.currentTarget.dataset.i)];
    if (!row) return;
    this.setData({ detail: row, logs: [] });
    try {
      const r = await api.get('/api/approvals/logs?ref_type=' + encodeURIComponent(row.ref_type) + '&ref_id=' + row.ref_id);
      const label = { submit: '提交审批', approve: '审批通过', reject: '审批驳回' };
      this.setData({
        logs: ((r && r.rows) || []).map((x) => ({
          action: label[x.action] || x.action || '',
          who: x.operator_name || '',
          note: x.note || '',
          time: fmtTime(x.created_at),
        })),
      });
    } catch (err) { /* 日志属增强信息，失败不阻断详情 */ }
  },

  closeDetail() { this.setData({ detail: null, logs: [] }); },

  onReview(e) {
    const row = this.data.detail;
    if (!row) return;
    const approve = e.currentTarget.dataset.act === 'approve';
    wx.showModal({
      title: approve ? '通过审批' : '驳回审批',
      content: '确认对「' + row.code + '」执行' + (approve ? '通过' : '驳回') + '？',
      success: async (res) => {
        if (!res.confirm) return;
        wx.showLoading({ title: '提交中', mask: true });
        try {
          const r = await api.post('/api/approvals/review', { id: row.id, approve, note: '' });
          if (r && r.error) { toast(r.error); return; }
          toast(approve ? '已通过' : '已驳回');
          this.setData({ detail: null, logs: [] });
          await this.load();
        } catch (err) {
          toast(err.message || '操作失败');
        } finally {
          wx.hideLoading();
        }
      },
    });
  },

  noop() {},
});
