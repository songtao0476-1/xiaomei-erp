const api = require('../../utils/request.js');
const { ensureLogin, toast } = require('../../utils/util.js');

Page({
  data: {
    warehouses: [],
    whNames: ['全部仓库'],
    whIndex: 0,
    q: '',
    list: [],
    summary: null,
    loading: false,
  },

  onShow() {
    if (!ensureLogin()) return;
    if (!this.data.warehouses.length) this.loadWh();
    else this.load();
  },

  onPullDownRefresh() {
    this.load().then(() => wx.stopPullDownRefresh());
  },

  async loadWh() {
    try {
      const r = await api.get('/api/warehouses');
      const warehouses = (r && r.rows) || [];
      this.setData({
        warehouses,
        whNames: ['全部仓库'].concat(warehouses.map((w) => w.name)),
      });
      this.load();
    } catch (e) {
      toast(e.message || '加载仓库失败');
    }
  },

  onWhChange(e) { this.setData({ whIndex: Number(e.detail.value) }, () => this.load()); },
  onInput(e) { this.setData({ q: e.detail.value }); },
  onSearch() { this.load(); },

  async load() {
    if (!ensureLogin()) return;
    this.setData({ loading: true });
    try {
      let path = '/api/inventory?pageSize=100';
      if (this.data.whIndex > 0) {
        path += '&warehouseId=' + this.data.warehouses[this.data.whIndex - 1].id;
      }
      if (this.data.q.trim()) path += '&q=' + encodeURIComponent(this.data.q.trim());
      const r = await api.get(path);
      this.setData({ list: (r && r.rows) || [], summary: (r && r.summary) || null });
    } catch (e) {
      toast(e.message || '加载失败');
      this.setData({ list: [], summary: null });
    } finally {
      this.setData({ loading: false });
    }
  },
});
