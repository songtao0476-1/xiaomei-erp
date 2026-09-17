const api = require('../../utils/request.js');
const { ensureLogin, toast } = require('../../utils/util.js');

function fmtTime(ts) {
  if (!ts) return '';
  const n = Number(ts);
  if (!n) return '';
  const d = new Date(n);
  const p = (x) => (x < 10 ? '0' + x : '' + x);
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

Page({
  data: {
    q: '', list: [], total: 0, loading: false,
    stats: null,
    detail: null,
    warrantyRows: [], showWarranty: false,
  },

  onShow() { if (ensureLogin()) { this.loadStats(); this.loadList(); } },

  onInput(e) { this.setData({ q: e.detail.value }); },

  async onSearch() {
    if (!ensureLogin()) return;
    this.setData({ page: 1 });
    await this.loadList();
  },

  onScan() {
    if (!ensureLogin()) return;
    wx.scanCode({
      onlyFromCamera: false,
      success: async (res) => {
        const code = (res.result || '').trim();
        if (!code) return;
        this.setData({ q: code });
        await this.loadList();
      },
      fail: () => {},
    });
  },

  async loadStats() {
    try {
      const r = await api.get('/api/serials/stats');
      this.setData({ stats: r || null });
    } catch (e) { /* 非阻断 */ }
  },

  async loadList() {
    this.setData({ loading: true });
    try {
      const q = this.data.q.trim();
      const r = await api.get('/api/serials?q=' + encodeURIComponent(q) + '&page=1&page_size=60');
      this.setData({ list: (r && r.rows) || [], total: (r && r.total) || 0 });
    } catch (e) {
      toast(e.message || '查询失败');
      this.setData({ list: [], total: 0 });
    } finally {
      this.setData({ loading: false });
    }
  },

  async onTrace(e) {
    const i = e.currentTarget.dataset.i;
    const row = this.data.list[i];
    if (!row) return;
    wx.showLoading({ title: '追溯中', mask: true });
    try {
      const r = await api.get('/api/serials/trace?sn=' + encodeURIComponent(row.sn));
      if (r && r.error) { toast(r.error); return; }
      const s = r.serial || {};
      const events = (r.events || []).map((ev) => ({
        etype: ev.etype || '',
        ref: ev.ref || '',
        from: ev.from || '',
        to: ev.to || '',
        actor: ev.actor || '',
        time: fmtTime(ev.created_at),
        note: ev.note || '',
      }));
      this.setData({
        detail: {
          sn: s.sn, productName: s.product_name, code: s.material_code, spec: s.spec, unit: s.unit,
          status: s.status, warehouseName: s.warehouse_name, partyName: s.party_name,
          machineNo: s.machine_no, warrantyUntil: s.warranty_until || '',
          inRef: s.in_ref || '', outRef: s.out_ref || '',
          statusLabel: r.statusLabel || '', warranty: r.warranty,
          events, siblings: r.siblings || [],
        },
      });
    } catch (e) {
      toast(e.message || '追溯失败');
    } finally {
      wx.hideLoading();
    }
  },

  closeDetail() { this.setData({ detail: null }); },

  async toggleWarranty() {
    if (this.data.showWarranty) { this.setData({ showWarranty: false }); return; }
    wx.showLoading({ title: '加载中', mask: true });
    try {
      const r = await api.get('/api/serials/warranty?days=30');
      this.setData({ warrantyRows: (r && r.rows) || [], showWarranty: true });
    } catch (e) {
      toast(e.message || '加载失败');
    } finally {
      wx.hideLoading();
    }
  },

  noop() {},
});
