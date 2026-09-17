const api = require('../../utils/request.js');
const { ensureLogin, toast, money, num } = require('../../utils/util.js');

Page({
  data: { q: '', list: [], loading: false, detail: null },

  onShow() { ensureLogin(); },

  onInput(e) { this.setData({ q: e.detail.value }); },

  async onSearch() {
    if (!ensureLogin()) return;
    const q = this.data.q.trim();
    this.setData({ loading: true });
    try {
      const r = await api.get('/api/products?q=' + encodeURIComponent(q) + '&pageSize=60');
      this.setData({ list: (r && r.rows) || [] });
    } catch (e) {
      toast(e.message || '查询失败');
      this.setData({ list: [] });
    } finally {
      this.setData({ loading: false });
    }
  },

  onScan() {
    if (!ensureLogin()) return;
    wx.scanCode({
      onlyFromCamera: false,
      success: async (res) => {
        const code = (res.result || '').trim();
        if (!code) return;
        try {
          const r = await api.get('/api/products/by-code?code=' + encodeURIComponent(code));
          if (r && r.product) {
            const list = this.data.list.slice();
            list.unshift(r.product);
            this.setData({ list, q: code });
            toast('已查到：' + (r.product.name || code));
          } else {
            toast('未找到该商品');
          }
        } catch (e) {
          toast(e.message || '查询失败');
        }
      },
      fail: () => {},
    });
  },

  onTap(e) {
    const i = e.currentTarget.dataset.i;
    this.setData({ detail: this.data.list[i] });
  },
  closeDetail() { this.setData({ detail: null }); },
  noop() {},
});
