const api = require('../../utils/request.js');
const { ensureLogin, toast } = require('../../utils/util.js');

// 状态跃迁镜像后端 SERIAL_FLOWS（serialTransit 先校验再写，界面只列后端必接受的目标，消灭"点了才 400"）
const SERIAL_STATUS = { instock: '在库', lent: '借出', sold: '已售', installed: '已装机', service: '售后中', returned: '已退回', lost: '盘亏', consumed: '已耗用', scrap: '已报废' };
const SERIAL_FLOWS = {
  '': ['instock'],
  instock: ['sold','installed','service','scrap','returned','lent','lost','consumed'],
  sold: ['instock','returned','installed','service','scrap'],
  installed: ['service','scrap'],
  service: ['instock','installed','scrap'],
  lent: ['instock','returned','scrap'],
  returned: ['instock','scrap'],
  lost: ['instock','scrap'],
  consumed: ['instock','scrap'],
  scrap: [],
};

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
    // 登记
    showReg: false, products: [], prodNames: ['请选择商品'], prodIndex: -1,
    warehouses: [], whNames: ['请选择仓库'], whIndex: -1,
    regWarranty: '', regUseRange: false, regSnText: '',
    regPrefix: '', regStart: '', regEnd: '', regPad: '0',
    regResult: null, regSubmitting: false,
    // 变更状态
    showTransit: false, trSn: '', trTrace: null, trTargets: [], trTo: '', trRef: '', trNote: '',
    trResult: null, trSubmitting: false,
  },

  onShow() { if (ensureLogin()) { this.loadStats(); this.loadList(); } },

  onInput(e) { this.setData({ q: e.detail.value }); },

  async onSearch() {
    if (!ensureLogin()) return;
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

  // ===================== 登记 =====================
  openReg() {
    if (!ensureLogin()) return;
    this.loadProducts();
    this.loadWh();
    this.setData({ showReg: true, regResult: null });
  },
  closeReg() { this.setData({ showReg: false }); },

  async loadProducts() {
    try {
      const r = await api.get('/api/products?q=&pageSize=200');
      const products = (r && r.rows) || [];
      this.setData({
        products,
        prodNames: ['请选择商品'].concat(products.map((p) => p.name + '（' + (p.material_code || p.sku || '') + '）')),
        prodIndex: -1,
      });
    } catch (e) { /* 非阻断 */ }
  },
  async loadWh() {
    try {
      const r = await api.get('/api/warehouses');
      const warehouses = (r && r.rows) || [];
      this.setData({
        warehouses,
        whNames: ['请选择仓库'].concat(warehouses.map((w) => w.name)),
        whIndex: -1,
      });
    } catch (e) { /* 非阻断 */ }
  },
  onProdChange(e) { this.setData({ prodIndex: Number(e.detail.value) }); },
  onWhChange(e) { this.setData({ whIndex: Number(e.detail.value) }); },
  onRegSwitch(e) { this.setData({ regUseRange: !!e.detail.value }); },
  onRegField(e) { const f = e.currentTarget.dataset.f; this.setData({ [f]: e.detail.value }); },
  async regScan() {
    wx.scanCode({
      onlyFromCamera: false,
      success: async (res) => {
        const code = (res.result || '').trim();
        if (!code) return;
        this.setData({ regSnText: (this.data.regSnText ? this.data.regSnText + '\n' : '') + code });
      },
      fail: () => {},
    });
  },
  async submitReg() {
    const p = this.data.products[this.data.prodIndex];
    if (!p) { toast('请选择商品'); return; }
    const w = this.data.warehouses[this.data.whIndex];
    const payload = {
      product_id: p.id,
      warehouse_id: w ? w.id : null,
      warranty_months: Number(this.data.regWarranty) || 0,
    };
    if (this.data.regUseRange) {
      const s = Number(this.data.regStart), en = Number(this.data.regEnd);
      if (!this.data.regStart || !this.data.regEnd || !Number.isFinite(s) || !Number.isFinite(en) || en < s) { toast('区间不合法'); return; }
      if (en - s + 1 > 2000) { toast('单次最多登记 2000 件'); return; }
      payload.range = { prefix: this.data.regPrefix || '', start: s, end: en, pad: Number(this.data.regPad) || 0 };
    } else {
      const sns = (this.data.regSnText || '').split(/[\s,，;；]+/).map((x) => x.trim()).filter(Boolean);
      if (!sns.length) { toast('请输入或扫码序列号'); return; }
      payload.snList = sns;
    }
    this.setData({ regSubmitting: true });
    try {
      const r = await api.post('/api/serials', payload);
      if (r && r.error) { toast(r.error); return; }
      this.setData({ regResult: r || null });
      this.loadStats(); this.loadList();
    } catch (e) {
      toast(e.message || '登记失败');
    } finally {
      this.setData({ regSubmitting: false });
    }
  },

  // ===================== 变更状态 =====================
  openTransit() {
    if (!ensureLogin()) return;
    this.setData({ showTransit: true, trSn: '', trTrace: null, trTargets: [], trTo: '', trRef: '', trNote: '', trResult: null });
  },
  openTransitFromDetail() {
    const sn = this.data.detail && this.data.detail.sn;
    if (!sn) return;
    this.setData({ detail: null, showTransit: true, trSn: sn, trTrace: null, trTargets: [], trTo: '', trRef: '', trNote: '', trResult: null });
    this.trLookup();
  },
  closeTransit() { this.setData({ showTransit: false }); },
  onTrField(e) { const f = e.currentTarget.dataset.f; this.setData({ [f]: e.detail.value }); },
  async trScan() {
    wx.scanCode({
      onlyFromCamera: false,
      success: async (res) => {
        const code = (res.result || '').trim();
        if (!code) return;
        this.setData({ trSn: code });
        await this.trLookup();
      },
      fail: () => {},
    });
  },
  async trLookup() {
    const sn = (this.data.trSn || '').trim();
    if (!sn) { toast('请输入序列号'); return; }
    wx.showLoading({ title: '查询中', mask: true });
    try {
      const r = await api.get('/api/serials/trace?sn=' + encodeURIComponent(sn));
      if (r && r.error) { toast(r.error); this.setData({ trTrace: null, trTargets: [], trTo: '' }); return; }
      const status = (r.serial && r.serial.status) || '';
      const targets = (SERIAL_FLOWS[status] || []).map((k) => ({ key: k, label: SERIAL_STATUS[k] || k }));
      this.setData({
        trTrace: { sn: r.serial.sn, product: r.serial.product_name, status, statusLabel: r.statusLabel || SERIAL_STATUS[status] || status },
        trTargets: targets, trTo: '',
      });
    } catch (e) {
      toast(e.message || '查询失败');
    } finally {
      wx.hideLoading();
    }
  },
  onTrTarget(e) { this.setData({ trTo: e.currentTarget.dataset.k }); },
  async submitTransit() {
    const sn = (this.data.trSn || '').trim();
    if (!sn) { toast('请输入序列号'); return; }
    if (!this.data.trTo) { toast('请选择目标状态'); return; }
    this.setData({ trSubmitting: true });
    try {
      const r = await api.post('/api/serials/transit', { sn, to: this.data.trTo, ref: this.data.trRef || '', note: this.data.trNote || '' });
      if (r && r.error) { toast(r.error); return; }
      this.setData({ trResult: r || null, trTrace: null, trTargets: [], trTo: '' });
      this.loadStats(); this.loadList();
    } catch (e) {
      toast(e.message || '变更失败');
    } finally {
      this.setData({ regSubmitting: false, trSubmitting: false });
    }
  },
});
