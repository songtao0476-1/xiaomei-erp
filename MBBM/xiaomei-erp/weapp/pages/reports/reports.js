const api = require('../../utils/request.js');
const { ensureLogin, toast } = require('../../utils/util.js');

Page({
  data: {
    overview: null,
    tab: 'overview',
    sales: [], top: [], low: [], compare: null,
  },

  onShow() { if (ensureLogin()) this.loadOverview(); },

  async loadOverview() {
    try {
      const r = await api.get('/api/reports/overview');
      this.setData({ overview: r || null });
    } catch (e) { toast(e.message || '加载失败'); }
  },

  switchTab(e) {
    const tab = e.currentTarget.dataset.v;
    if (tab === this.data.tab) return;
    this.setData({ tab });
    if (tab === 'sales' && !this.data.sales.length) this.loadSales();
    else if (tab === 'top' && !this.data.top.length) this.loadTop();
    else if (tab === 'low' && !this.data.low.length) this.loadLow();
    else if (tab === 'compare' && !this.data.compare) this.loadCompare();
  },

  async loadSales() {
    try {
      const r = await api.get('/api/reports/sales?days=14');
      const rows = (r || []).map((x) => ({ day: x.day, total: Number(x.total) || 0, cnt: x.cnt }));
      const max = rows.reduce((m, x) => Math.max(m, x.total), 0) || 1;
      const out = rows.map((x) => ({ ...x, pct: Math.max(4, Math.round(x.total / max * 100)) }));
      this.setData({ sales: out });
    } catch (e) { toast(e.message || '加载失败'); }
  },

  async loadTop() {
    try {
      const r = await api.get('/api/reports/top?limit=10');
      this.setData({ top: (r || []).map((x) => ({
        name: x.name, unit: x.unit, qty: Number(x.qty) || 0,
        revenue: Number(x.revenue) || 0, profit: Number(x.profit) || 0,
      })) });
    } catch (e) { toast(e.message || '加载失败'); }
  },

  async loadLow() {
    try {
      const r = await api.get('/api/reports/low?limit=50');
      this.setData({ low: (r || []).map((x) => ({
        name: x.name, sku: x.sku, safety: Number(x.safety_stock) || 0, qty: Number(x.total_qty) || 0,
      })) });
    } catch (e) { toast(e.message || '加载失败'); }
  },

  async loadCompare() {
    try {
      const r = await api.get('/api/reports/compare?days=30');
      this.setData({ compare: r || null });
    } catch (e) { toast(e.message || '加载失败'); }
  },
});
