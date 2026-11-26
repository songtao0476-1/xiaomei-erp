// v3.88 移动端全链路开单：采购入库 / 调拨 / 退货 的共用明细行编辑器。
// 页面需在 data 提供 lines/code/note/total/loading/stockWarn/trackedCnt，并实现：
//   currentWhId()  返回用于查「本仓可用量」的仓库 id（无则 null）
//   linePrice(p)   返回某商品在本文单据的默认单价
//   submitDraft()  构造 body 并调用 submitPipeline
const api = require('./request.js');
const { toast, ensureLogin } = require('./util.js');

const editor = {
  onCode(e) { this.setData({ code: e.detail.value }); },
  onNote(e) { this.setData({ note: e.detail.value }); },

  onScan() {
    if (!ensureLogin()) return;
    wx.scanCode({
      success: async (res) => {
        const c = (res.result || '').trim();
        if (c) { this.setData({ code: c }); this.addByCode(c); }
      },
      fail: () => {},
    });
  },

  async onAddCode() {
    const code = this.data.code.trim();
    if (!code) { toast('请输入商品编码'); return; }
    this.addByCode(code);
  },

  // 扫码/编码查商品：带当前仓 → 后端回 warehouse_qty，提交前就能看到本仓可用量
  async addByCode(code) {
    try {
      const wh = this.currentWhId();
      const whQ = wh ? '&warehouse_id=' + encodeURIComponent(wh) : '';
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
      const tracked = Number(p.serial_tracked || 0) === 1;
      lines.push({
        product_id: p.id,
        name: p.name || '未命名商品',
        price: Number(this.linePrice(p)) || 0,
        qty: 1,
        unit: p.unit || '',
        stock: Number(p.total_qty || 0),
        material_code: p.material_code || '',
        sku: p.sku || '',
        wh_qty: hasWh ? Number(p.warehouse_qty) : null,
        tracked,
        // v3.91 采购入库：追踪件逐件登记（新件无档案，所以是「录入」而非「选件」）
        serials: [],
        serialText: '',
      });
    }
    this.recalc(lines);
  },

  onInc(e) { const i = e.currentTarget.dataset.i; const l = this.data.lines.slice(); l[i].qty += 1; this.recalc(l); },
  onDec(e) { const i = e.currentTarget.dataset.i; const l = this.data.lines.slice(); if (l[i].qty > 1) l[i].qty -= 1; this.recalc(l); },
  onQty(e) { const i = e.currentTarget.dataset.i; const l = this.data.lines.slice(); l[i].qty = Math.max(1, Number(e.detail.value) || 1); this.recalc(l); },
  onPrice(e) { const i = e.currentTarget.dataset.i; const l = this.data.lines.slice(); l[i].price = Number(e.detail.value) || 0; this.recalc(l); },
  onDel(e) { const i = e.currentTarget.dataset.i; const l = this.data.lines.slice(); l.splice(i, 1); this.recalc(l); },

  // ---- 序列号（v3.91 采购入库逐件登记）----
  // 手输/粘贴：逗号、分号、空白（含换行）都可分隔，批量录入整批新机的 SN
  onSerial(e) {
    const i = Number(e.currentTarget.dataset.i);
    const l = this.data.lines.slice();
    if (!l[i]) return;
    const text = String(e.detail.value || '');
    l[i].serialText = text;
    l[i].serials = text.split(/[,，;；\s]+/).map((s) => s.trim()).filter(Boolean);
    this.recalc(l);
  },
  // 扫码追加：新机贴标后逐台扫，重复扫码直接提示不重复计
  scanSerial(e) {
    if (!ensureLogin()) return;
    const i = Number(e.currentTarget.dataset.i);
    wx.scanCode({
      success: (res) => {
        const sn = String(res.result || '').trim();
        if (!sn) return;
        const l = this.data.lines.slice();
        if (!l[i]) return;
        const list = (l[i].serials || []).slice();
        if (list.indexOf(sn) >= 0) { toast('该序列号已在清单里'); return; }
        list.push(sn);
        l[i].serials = list;
        l[i].serialText = list.join('\n');
        this.recalc(l);
        toast('已添加 ' + sn);
      },
      fail: () => {},
    });
  },

  // 小计 + 本仓库存不足 / 序列号追踪件计数 / 件数与数量是否配平
  recalc(lines) {
    let total = 0, stockWarn = 0, trackedCnt = 0, serialShort = 0;
    lines.forEach((l) => {
      total += (Number(l.price) || 0) * (Number(l.qty) || 0);
      l.has_wh = l.wh_qty !== null && l.wh_qty !== undefined;
      l.short = l.has_wh && Number(l.qty) > Number(l.wh_qty);
      if (l.short) stockWarn += 1;
      const cnt = (l.serials || []).length;
      l.serialCnt = cnt;
      if (l.tracked) {
        trackedCnt += 1;
        // 登记件数必须与数量一致：多了会注册出无货件，少了确认后库存与件数长期不齐
        l.serialOk = cnt === (Number(l.qty) || 0);
        if (!l.serialOk) serialShort += 1;
      } else {
        l.serialOk = true;
      }
    });
    this.setData({ lines, total, stockWarn, trackedCnt, serialShort });
  },

  // 创建草稿 → 确认 的统一管道。confirmPath 用 {id} 占位。
  // 确认失败时 best-effort 调用对应 cancel 接口清掉脏草稿；失败则保留，由用户在列表取消。
  // 返回 { id, confirm }：confirm 是确认接口回执（采购要读 serials.registered 报登记件数）。
  async submitPipeline(buildBody, createPath, confirmPath, idKey) {
    if (this.data.loading) return;
    this.setData({ loading: true });
    try {
      const body = buildBody();
      const c = await api.post(createPath, body);
      const id = c && c[idKey];
      if (!id) throw new Error('提交失败，请重试');
      let confirm = null;
      try {
        confirm = await api.post(confirmPath.replace('{id}', id), {});
      } catch (e2) {
        try { await api.post(confirmPath.replace('{id}', id).replace('/confirm', '/cancel'), {}); } catch (_) { /* 留草稿 */ }
        throw e2;
      }
      return { id, confirm };
    } finally {
      this.setData({ loading: false });
    }
  },
};

module.exports = { editor };
