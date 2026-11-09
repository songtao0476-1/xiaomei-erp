const api = require('../../utils/request.js');
const { ensureLogin, toast } = require('../../utils/util.js');

// v3.87 现场开单零失误：
//  ① 扫码带 warehouse_id，后端回 warehouse_qty（本仓可用量），提交前就能看到库存不足；
//  ② 序列号追踪件需逐件挂 SN，小程序没有该能力 ⇒ 明确拦截，不再等提交后才报 serial_required；
//  ③ 确认失败时草稿单已经落库，用 /api/drafts/delete 清掉，避免留下一堆看不见的脏草稿；
//  ④ 错误文案走后端 message（request.js 已统一），不再显示 insufficient 这类原始码。
function confirmBox(title, content) {
  return new Promise((resolve) => {
    wx.showModal({
      title, content,
      success: (r) => resolve(!!r.confirm),
      fail: () => resolve(false),
    });
  });
}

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
    stockWarn: 0,   // 本仓库存不足的明细行数
    trackedCnt: 0,  // 序列号追踪件行数（小程序不能开这类单）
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

  // 切仓后必须重算每行的本仓可用量：留着上一个仓的数字比不显示更危险
  onWhChange(e) {
    this.setData({ whIndex: Number(e.detail.value) });
    this.refreshWhQty();
  },
  onCustChange(e) { this.setData({ custIndex: Number(e.detail.value) }); },
  onCode(e) { this.setData({ code: e.detail.value }); },
  onNote(e) { this.setData({ note: e.detail.value }); },

  // 查询失败一律置 null（显示「—」），绝不假装 0 —— 0 会让用户以为真的没货
  async refreshWhQty() {
    const wh = this.data.warehouses[this.data.whIndex];
    const lines = this.data.lines.slice();
    if (!wh || !lines.length) { this.recalc(lines.map((l) => ({ ...l, wh_qty: null }))); return; }
    const ids = Array.from(new Set(lines.map((l) => l.product_id)));
    const map = {};
    await Promise.all(ids.map(async (pid) => {
      try {
        const r = await api.get('/api/products/' + pid + '/stock');
        const hit = ((r && r.rows) || []).find((x) => Number(x.warehouse_id) === Number(wh.id));
        map[pid] = hit ? Number(hit.qty || 0) : 0;
      } catch (e) {
        map[pid] = null;
      }
    }));
    this.recalc(lines.map((l) => ({ ...l, wh_qty: map[l.product_id] })));
  },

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
      const wh = this.data.warehouses[this.data.whIndex];
      const whQ = wh ? '&warehouse_id=' + encodeURIComponent(wh.id) : '';
      const r = await api.get('/api/products/by-code?code=' + encodeURIComponent(code) + whQ);
      if (!r || !r.product) { toast('未找到该商品（可能已停用或删除）'); return; }
      this.addLine(r.product);
      this.setData({ code: '' });
      toast('已添加 ' + (r.product.name || '商品'));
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
      const hasWh = p.warehouse_qty !== undefined && p.warehouse_qty !== null && p.warehouse_qty !== '';
      lines.push({
        product_id: p.id,
        name: p.name || '未命名商品',
        price: Number(p.sale_price || p.price || 0),
        qty: 1,
        unit: p.unit || '',
        stock: Number(p.total_qty || 0),
        material_code: p.material_code || '',
        sku: p.sku || '',
        wh_qty: hasWh ? Number(p.warehouse_qty) : null,
        tracked: Number(p.serial_tracked || 0) === 1,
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
    let total = 0, stockWarn = 0, trackedCnt = 0;
    lines.forEach((l) => {
      total += (Number(l.price) || 0) * (Number(l.qty) || 0);
      l.has_wh = l.wh_qty !== null && l.wh_qty !== undefined;
      l.short = l.has_wh && Number(l.qty) > Number(l.wh_qty);
      if (l.short) stockWarn += 1;
      if (l.tracked) trackedCnt += 1;
    });
    this.setData({ lines, total, stockWarn, trackedCnt });
  },

  async onSubmit() {
    if (this.data.whIndex < 0) { toast('请先选择出库仓库'); return; }
    if (!this.data.lines.length) { toast('请先添加商品'); return; }
    if (this.data.loading) return;
    if (this.data.trackedCnt > 0) {
      wx.showModal({
        title: '该单需在电脑或安卓端开',
        content: '明细含序列号追踪商品，需逐件登记序列号。请在网页端或安卓端完成开单。',
        showCancel: false,
      });
      return;
    }
    if (this.data.stockWarn > 0) {
      const ok = await confirmBox('库存不足', '有 ' + this.data.stockWarn + ' 项商品在所选仓可用量不足，确认后可能被拒绝。仍要提交吗？');
      if (!ok) return;
    }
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
      try {
        await api.post('/api/sales/' + sid + '/confirm', {});
      } catch (e2) {
        // 草稿已落库但未确认：立即清理，避免留下看不见的脏草稿（仅能删 draft，已确认单不受影响）
        try { await api.post('/api/drafts/delete', { ref_type: 'sale', ref_id: sid }); } catch (e3) { /* 清理失败不覆盖原始错误 */ }
        throw e2;
      }
      wx.showModal({
        title: '开单成功',
        content: '销售单 #' + sid + ' 已提交并出库',
        showCancel: false,
        success: () => {
          this.setData({ lines: [], note: '', total: 0, whIndex: -1, custIndex: 0, stockWarn: 0, trackedCnt: 0 });
          if (getCurrentPages().length > 1) wx.navigateBack();
          else wx.switchTab({ url: '/pages/home/home' });
        },
      });
    } catch (e) {
      toast(e.message || '提交失败');
    } finally {
      this.setData({ loading: false });
    }
  },
});
