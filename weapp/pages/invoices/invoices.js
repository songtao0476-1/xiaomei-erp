const api = require('../../utils/request.js');
const { ensureLogin, toast } = require('../../utils/util.js');

Page({
  data: {
    summary: null,
    list: [], loading: false,
    dir: '', settle: '',
    detail: null,
  },

  onShow() { if (ensureLogin()) { this.loadSummary(); this.loadList(); } },

  async loadSummary() {
    try {
      const r = await api.get('/api/invoices/summary');
      this.setData({ summary: r || null });
    } catch (e) { /* 非阻断 */ }
  },

  async loadList() {
    this.setData({ loading: true });
    try {
      const q = [];
      if (this.data.dir) q.push('direction=' + this.data.dir);
      if (this.data.settle) q.push('settle=' + this.data.settle);
      q.push('limit=500');
      const r = await api.get('/api/invoices?' + q.join('&'));
      this.setData({ list: (r && r.rows) || [] });
    } catch (e) {
      toast(e.message || '加载失败');
      this.setData({ list: [] });
    } finally {
      this.setData({ loading: false });
    }
  },

  onFilterDir(e) {
    const dir = e.currentTarget.dataset.v;
    if (dir === this.data.dir) return;
    this.setData({ dir });
    this.loadList();
  },

  onFilterSettle(e) {
    const settle = e.currentTarget.dataset.v;
    if (settle === this.data.settle) return;
    this.setData({ settle });
    this.loadList();
  },

  onTap(e) {
    const i = e.currentTarget.dataset.i;
    const row = this.data.list[i];
    if (!row) return;
    this.setData({
      detail: {
        id: row.id, code: row.code, customerName: row.customer_name,
        direction: row.direction, invoiceNo: row.invoice_no, invoiceType: row.invoice_type,
        amount: row.amount, settledAmt: row.settled_amt, remain: row.remain,
        settleStatus: row.settle_status, dueDate: row.due_date, note: row.note || '',
      },
    });
  },

  closeDetail() { this.setData({ detail: null }); },

  onSettle() {
    const d = this.data.detail;
    if (!d) return;
    if (d.settleStatus === 'settled' || d.settleStatus === 'void') { toast('该发票不可核销'); return; }
    const amt = Number(d.remain) || 0;
    if (amt <= 0) { toast('无待核销金额'); return; }
    wx.showModal({
      title: '确认核销',
      content: '发票 ' + d.code + '\n核销金额 ¥' + amt.toFixed(2) + '（全额）',
      success: async (res) => {
        if (!res.confirm) return;
        wx.showLoading({ title: '核销中', mask: true });
        try {
          const r = await api.post('/api/invoices/' + d.id + '/settle', { amount: amt, method: '银行转账' });
          if (r && r.error) { toast(r.error); return; }
          toast('核销成功');
          this.setData({ detail: null });
          this.loadSummary();
          this.loadList();
        } catch (e) {
          toast(e.message || '核销失败');
        } finally {
          wx.hideLoading();
        }
      },
    });
  },

  noop() {},
});
