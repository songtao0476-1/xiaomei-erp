// v3.81 小程序待办与预警中心（对齐 Web 工作台 /api/reports/todos + /api/alert-center）
const api = require('../../utils/request.js');
const { ensureLogin, toast, money, todayQS } = require('../../utils/util.js');

// 只映射小程序确实存在的页面，其余待办给出处理提示，避免死链
const NAV = {
  approvals: '/pages/approvals/approvals',
  messages: '/pages/messages/messages',
  invoices: '/pages/invoices/invoices',
  sale: '/pages/order/order',
  products: '/pages/products/products',
  inventory: '/pages/inventory/inventory',
};
const TAB = new Set(['/pages/products/products', '/pages/inventory/inventory']);

const ALERTS = [
  { key: 'low_stock', label: '低库存' },
  { key: 'high_stock', label: '高库存' },
  { key: 'slow', label: '呆滞库存' },
  { key: 'ar_overdue', label: '应收逾期' },
  { key: 'ap_overdue', label: '应付逾期' },
  { key: 'ar_due_soon', label: '应收临期' },
  { key: 'ap_due_soon', label: '应付临期' },
  { key: 'credit', label: '信用超限' },
  { key: 'member_sleep', label: '会员沉睡' },
  { key: 'promo_end', label: '促销临期' },
];

Page({
  data: {
    day: '', total: 0, amountText: '¥0.00', urgent: 0,
    items: [], alerts: [], loading: false,
  },

  onShow() { if (ensureLogin()) this.load(); },

  onPullDownRefresh() { this.load().then(() => wx.stopPullDownRefresh()); },

  async load() {
    this.setData({ loading: true });
    try {
      const [r, a] = await Promise.all([
        api.get('/api/reports/todos?' + todayQS()),
        api.get('/api/alert-center').catch(() => null),
      ]);
      const items = ((r && r.items) || []).map((x) => ({
        key: x.key || '',
        label: x.label || '',
        count: Number(x.count) || 0,
        amount: money(x.amount || 0),
        level: x.level || '',
        page: x.page || '',
        hint: x.hint || '',
      }));
      const counts = (a && a.counts) || {};
      const alerts = ALERTS.map((x) => ({ key: x.key, label: x.label, n: Number(counts[x.key]) || 0 }))
        .filter((x) => x.n > 0);
      this.setData({
        day: (r && r.day) || '',
        total: (r && r.total) || 0,
        amountText: (r && r.amount_text) || money((r && r.amount) || 0),
        urgent: (r && r.urgent) || 0,
        items, alerts,
      });
    } catch (e) {
      toast(e.message || '待办加载失败');
      this.setData({ items: [], alerts: [] });
    } finally {
      this.setData({ loading: false });
    }
  },

  onItem(e) {
    const row = this.data.items[Number(e.currentTarget.dataset.i)];
    if (!row) return;
    const url = NAV[row.page];
    if (url) {
      if (TAB.has(url)) wx.switchTab({ url });
      else wx.navigateTo({ url });
      return;
    }
    wx.showModal({
      title: row.label + ' · ' + row.count,
      content: row.hint || '该项需在网页端处理，小程序暂只提供查看。',
      showCancel: false,
    });
  },

  goApprovals() { wx.navigateTo({ url: '/pages/approvals/approvals' }); },
  goMessages() { wx.navigateTo({ url: '/pages/messages/messages' }); },
});
