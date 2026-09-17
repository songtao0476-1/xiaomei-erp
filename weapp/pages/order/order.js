const api = require('../../utils/request.js');
const { ensureLogin, toast } = require('../../utils/util.js');

Page({
  data: {
    warehouses: [],
    customers: [],
    whNames: ['请选择出库仓库'],
    custNames: ['散客（不记名）'],
    whIndex: -1,
    custIndex: 0,
    code: '',
    lines: [],
    note: '',
    total: 0,
    loading: false,
  },

  onLoad() {
    if (!ensureLogin()) return;
    this.loadMeta();
  },

  async loadMeta() {
    try {
      const [wh, cu] = await Promise.all([
        api.get('/api/warehouses'),
        api.get('/api/customers?pageSize=200'),
      ]);
      const warehouses = (wh && wh.rows) || [];
      const customers = (cu && cu.rows) || [];
      this.setData({
        warehouses,
        customers,
        whNames: ['请选择出库仓库'].concat(warehouses.map((w) => w.name)),
        custNames: ['散客（不记名）'].concat(customers.map((c) => c.name)),
      });
    } catch (e) {
      toast(e.message || '加载基础数据失败');
    }
  },

  onWhChange(e) { this.setData({ whIndex: Number(e.detail.value) }); },
  onCustChange(e) { this.setData({ custIndex: Number(e.detail.value) }); },
  onCode(e) { this.setData({ code: e.detail.value }); },
  onNote(e) { this.setData({ note: e.detail.value }); },

  onScan() {
    if (!ensureLogin()) return;
    wx.scanCode({
      success: async (res) => {
        const code = (res.result || '').trim();
        if (code) {
          this.setData({ code });
          this.addByCode(code);
        }
      },
      fail: () => {},
    });
  },

  async onAddCode() {
    const code = this.data.code.trim();
    if (!code) { toast('请输入商品编码'); return; }
    this.addByCode(code);
  },

  async addByCode(code) {
    try {
      const r = await api.get('/api/products/by-code?code=' + encodeURIComponent(code));
      if (!r || !r.product) { toast('未找到该商品'); return; }
      this.addLine(r.product);
      this.setData({ code: '' });
    } catch (e) {
      toast(e.message || '查询失败');
    }
  },

  addLine(p) {
    const lines = this.data.lines.slice();
    const idx = lines.findIndex((l) => l.product_id === p.id);
    if (idx >= 0) {
      lines[idx].qty += 1;
    } else {
      lines.push({
        product_id: p.id,
        name: p.name || '未命名商品',
        price: Number(p.sale_price || p.price || 0),
        qty: 1,
        unit: p.unit || '',
        stock: Number(p.total_qty || 0),
        material_code: p.material_code || '',
        sku: p.sku || '',
      });
    }
    this.recalc(lines);
  },

  onInc(e) {
    const i = e.currentTarget.dataset.i;
    const lines = this.data.lines.slice();
    lines[i].qty += 1;
    this.recalc(lines);
  },
  onDec(e) {
    const i = e.currentTarget.dataset.i;
    const lines = this.data.lines.slice();
    if (lines[i].qty > 1) lines[i].qty -= 1;
    this.recalc(lines);
  },
  onPrice(e) {
    const i = e.currentTarget.dataset.i;
    const lines = this.data.lines.slice();
    lines[i].price = Number(e.detail.value) || 0;
    this.recalc(lines);
  },
  onDel(e) {
    const i = e.currentTarget.dataset.i;
    const lines = this.data.lines.slice();
    lines.splice(i, 1);
    this.recalc(lines);
  },

  recalc(lines) {
    let total = 0;
    lines.forEach((l) => { total += (Number(l.price) || 0) * (Number(l.qty) || 0); });
    this.setData({ lines, total });
  },

  async onSubmit() {
    if (this.data.whIndex < 0) { toast('请先选择出库仓库'); return; }
    if (!this.data.lines.length) { toast('请先添加商品'); return; }
    this.setData({ loading: true });
    try {
      const wh = this.data.warehouses[this.data.whIndex];
      const body = {
        warehouse_id: wh.id,
        items: this.data.lines.map((l) => ({
          product_id: l.product_id, qty: l.qty, price: l.price,
        })),
      };
      if (this.data.custIndex > 0) {
        body.customer_id = this.data.customers[this.data.custIndex - 1].id;
      }
      if (this.data.note.trim()) body.note = this.data.note.trim();

      const r = await api.post('/api/sales', body);
      const sid = r.id;
      if (!sid) throw new Error('开单失败，请重试');
      await api.post('/api/sales/' + sid + '/confirm', {});
      wx.showModal({
        title: '开单成功',
        content: '销售单 #' + sid + ' 已提交并出库',
        showCancel: false,
        success: () => {
          this.setData({ lines: [], note: '', total: 0, whIndex: -1, custIndex: 0 });
          wx.navigateBack();
        },
      });
    } catch (e) {
      toast(e.message || '提交失败');
    } finally {
      this.setData({ loading: false });
    }
  },
});
