const api = require('../../utils/request.js');
const { ensureLogin, toast, receiptWarn } = require('../../utils/util.js');

// v3.87 现场开单零失误：
//  ① 扫码带 warehouse_id，后端回 warehouse_qty（本仓可用量），提交前就能看到库存不足；
//  ② 确认失败时草稿单已经落库，用 /api/drafts/delete 清掉，避免留下一堆看不见的脏草稿；
//  ③ 错误文案走后端 message（request.js 已统一），不再显示 insufficient 这类原始码。
// v3.90 序列号选件：序列号追踪件不再一律拦到 Web/安卓 —— 行内「选序列号」按本仓可售件
//   勾选、数量与件数必须一致，随单提交 serial_nos；confirm 端 checkSaleSerials 逐件校验。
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
    // v3.111 客户价目自动带价：map 的 key=product_id，来源＝客户档案档价 + 专属价覆盖
    // （与 Web onPartyChange 同一口径）。seq 用于丢弃「客户已再次切换」的过期异步回包。
    priceMap: {},
    priceSeq: 0,
    priceHint: '',
    code: '',
    lines: [],
    note: '',
    total: 0,
    stockWarn: 0,   // 本仓库存不足的明细行数
    trackedCnt: 0,  // 序列号追踪件行数
    serialPending: 0, // 序列号件未选满的行数
    loading: false,
    // 选件抽屉
    showSerials: false,
    serialLine: -1,
    serialTarget: null,     // { name, need }
    serialAvailable: [],
    serialSelected: [],
    serialLoading: false,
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
  // v3.111 客户价目自动带价：后端 createSale 不会自己套客户价，端上不带价就会按默认售价
  // 开出错价单。与 Web onPartyChange 同源：客户档案档价 → 客户专属价覆盖 → 仅回填「自动
  // 带出价」的行（手动改价一律保留）。切回散客/换客户时先恢复默认价，绝不把上个客户的价
  // 带进下一单。任一请求失败静默回落默认售价，不阻断开单。
  async onCustChange(e) {
    const idx = Number(e.detail.value);
    const seq = this.data.priceSeq + 1;
    const cid = idx > 0 ? Number((this.data.customers[idx - 1] || {}).id || 0) : 0;
    const reset = this.data.lines.map((l) => (
      l.auto_price === false ? l : { ...l, price: Number(l.def_price || 0), price_applied: false }
    ));
    this.setData({ custIndex: idx, priceMap: {}, priceSeq: seq, priceHint: '' });
    this.recalc(reset);
    if (!cid) return;
    const map = {};
    try {
      const c = await api.get('/api/customers/' + cid);
      const pm = c && c.prices && c.prices.map;
      if (pm) Object.keys(pm).forEach((k) => { map[Number(k)] = Number(pm[k]); });
    } catch (err) { /* 档价失败不阻断专属价 */ }
    // 专属价优先于档价：后写覆盖先写（后端 getCustomerPriceMap 同口径）
    try {
      const cp = await api.get('/api/customer-prices/by-customer?customer_id=' + cid);
      ((cp && cp.rows) || []).forEach((x) => { map[Number(x.product_id)] = Number(x.price); });
    } catch (err) { /* 专属价失败保留档价；两者皆失败则回落默认售价 */ }
    if (this.data.priceSeq !== seq) return; // 客户已再次切换，丢弃过期回包
    let hit = 0;
    const lines = this.data.lines.map((l) => {
      if (l.auto_price === false) return l;
      const p = map[Number(l.product_id)];
      if (p === undefined || p === null || !(Number(p) > 0)) return l;
      hit += 1;
      return { ...l, price: Number(p), price_applied: true };
    });
    this.setData({
      priceMap: map,
      priceHint: Object.keys(map).length ? ('已按客户价目带出 ' + hit + ' 项价格') : '',
    });
    this.recalc(lines);
  },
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
      // v3.111：默认售价留档，当前客户有价目则按价目带出；auto_price 标记这行仍是「自动价」，
      // 之后换客户才允许被重新回填（用户手改过就再也不动）。
      const defPrice = Number(p.sale_price || p.price || 0);
      const cp = this.data.priceMap[Number(p.id)];
      const hasCp = cp !== undefined && cp !== null && Number(cp) > 0;
      lines.push({
        product_id: p.id,
        name: p.name || '未命名商品',
        price: hasCp ? Number(cp) : defPrice,
        def_price: defPrice,
        auto_price: true,
        price_applied: hasCp,
        qty: 1,
        unit: p.unit || '',
        stock: Number(p.total_qty || 0),
        material_code: p.material_code || '',
        sku: p.sku || '',
        wh_qty: hasWh ? Number(p.warehouse_qty) : null,
        tracked: Number(p.serial_tracked || 0) === 1,
        serials: [],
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
    // 手动改价后不再被「换客户自动回填」覆盖（与 Web「仅替换默认售价行」同义）
    lines[i].auto_price = false;
    lines[i].price_applied = false;
    this.recalc(lines);
  },
  onDel(e) {
    const i = e.currentTarget.dataset.i;
    const lines = this.data.lines.slice();
    lines.splice(i, 1);
    this.recalc(lines);
  },

  recalc(lines) {
    let total = 0, stockWarn = 0, trackedCnt = 0, serialPending = 0;
    lines.forEach((l) => {
      total += (Number(l.price) || 0) * (Number(l.qty) || 0);
      l.has_wh = l.wh_qty !== null && l.wh_qty !== undefined;
      l.short = l.has_wh && Number(l.qty) > Number(l.wh_qty);
      if (l.short) stockWarn += 1;
      l.serials = l.serials || [];
      l.serial_count = l.serials.length;
      // 序列号件：件数必须与数量一致（多选=卖错件，少选=confirm 必报 serial_qty_mismatch）
      l.serial_short = !!l.tracked && l.serial_count !== Number(l.qty);
      if (l.tracked) trackedCnt += 1;
      if (l.serial_short) serialPending += 1;
    });
    this.setData({ lines, total, stockWarn, trackedCnt, serialPending });
  },

  noop() {},

  // ===================== 序列号选件 =====================
  async openSerials(e) {
    const i = e.currentTarget.dataset.i;
    const line = this.data.lines[i];
    if (!line) return;
    const wh = this.data.warehouses[this.data.whIndex];
    const prev = (line.serials || []).slice();
    this.setData({
      showSerials: true,
      serialLine: i,
      serialTarget: { name: line.name, need: Number(line.qty) || 0 },
      serialAvailable: [],
      serialSelected: prev.slice(),
      serialLoading: true,
    });
    try {
      const whQ = wh ? '&warehouse_id=' + encodeURIComponent(wh.id) : '';
      const r = await api.get('/api/serials/available?product_id=' + encodeURIComponent(line.product_id) + whQ + '&limit=200');
      const rows = ((r && r.rows) || []).map((x) => ({ sn: x.sn, warehouse_name: x.warehouse_name || '', on: prev.indexOf(x.sn) >= 0 }));
      this.setData({ serialAvailable: rows, serialLoading: false });
    } catch (err) {
      this.setData({ serialLoading: false });
      toast(err.message || '加载可售序列号失败');
    }
  },
  closeSerials() { this.setData({ showSerials: false }); },
  toggleSerial(e) {
    const sn = e.currentTarget.dataset.sn;
    const need = Number(this.data.serialTarget && this.data.serialTarget.need) || 0;
    const avail = this.data.serialAvailable.slice();
    const hit = avail.find((x) => x.sn === sn);
    if (!hit) return;
    const sel = this.data.serialSelected.slice();
    const at = sel.indexOf(sn);
    if (at >= 0) { sel.splice(at, 1); hit.on = false; }
    else {
      if (need > 0 && sel.length >= need) { toast('只需选 ' + need + ' 件（与数量一致）'); return; }
      sel.push(sn); hit.on = true;
    }
    this.setData({ serialAvailable: avail, serialSelected: sel });
  },
  confirmSerials() {
    const i = this.data.serialLine;
    const need = Number(this.data.serialTarget && this.data.serialTarget.need) || 0;
    const sel = this.data.serialAvailable.filter((x) => x.on).map((x) => x.sn);
    if (need > 0 && sel.length !== need) { toast('需选满 ' + need + ' 件序列号'); return; }
    const lines = this.data.lines.slice();
    if (!lines[i]) { this.setData({ showSerials: false }); return; }
    lines[i].serials = sel;
    this.setData({ showSerials: false });
    this.recalc(lines);
  },

  async onSubmit() {
    if (this.data.whIndex < 0) { toast('请先选择出库仓库'); return; }
    if (!this.data.lines.length) { toast('请先添加商品'); return; }
    if (this.data.loading) return;
    if (this.data.serialPending > 0) {
      wx.showModal({
        title: '序列号件未选满',
        content: '有 ' + this.data.serialPending + ' 项序列号追踪件未选满（件数需与数量一致）。点明细里的「选序列号」补齐后再提交。',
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
        items: this.data.lines.map((l) => {
          const it = { product_id: l.product_id, qty: l.qty, price: l.price };
          if (l.tracked && (l.serials || []).length) it.serial_nos = l.serials.join(',');
          return it;
        }),
      };
      if (this.data.custIndex > 0) {
        body.customer_id = this.data.customers[this.data.custIndex - 1].id;
      }
      if (this.data.note.trim()) body.note = this.data.note.trim();

      const r = await api.post('/api/sales', body);
      const sid = r.id;
      if (!sid) throw new Error('开单失败，请重试');
      let cf = null;
      try {
        cf = await api.post('/api/sales/' + sid + '/confirm', {});
      } catch (e2) {
        // 草稿已落库但未确认：立即清理，避免留下看不见的脏草稿（仅能删 draft，已确认单不受影响）
        try { await api.post('/api/drafts/delete', { ref_type: 'sale', ref_id: sid }); } catch (e3) { /* 清理失败不覆盖原始错误 */ }
        throw e2;
      }
      // v3.99：出库回执里的件告警不能丢（件未回写 ⇒ 那台机器还能被再卖一次）
      const warn = receiptWarn(cf);
      wx.showModal({
        title: '开单成功',
        content: '销售单 #' + sid + ' 已提交并出库' + (warn ? '\n\n⚠ ' + warn : ''),
        showCancel: false,
        success: () => {
          this.setData({ lines: [], note: '', total: 0, whIndex: -1, custIndex: 0,
            priceMap: {}, priceSeq: this.data.priceSeq + 1, priceHint: '',
            stockWarn: 0, trackedCnt: 0, serialPending: 0 });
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
