// v3.101 小程序组装/拆卸单：把 v3.100 的整机件联动能力带到移动端。
// 与 Web asmSerialRows 完全同一套方向语义（同一列、方向相反，别按列名直觉写）：
//   组装 assemble    父件 = 产出的新件（手输新 SN） / 子件 = 被耗用的在库件（逐件勾选）
//   拆卸 disassemble 父件 = 被拆解的在库件（逐件勾选） / 子件 = 拆出的新件（手输新 SN）
// 一律不自动认领：BOM 只说明「用了几台」，不说明「用了哪几台」；界面强制选满，后端 API 直调则只告警。
const api = require('../../utils/request.js');
const { ensureLogin, toast, receiptWarn } = require('../../utils/util.js');

function fmtTime(ts) {
  const n = Number(ts);
  if (!n) return '';
  const d = new Date(n);
  const p = (x) => (x < 10 ? '0' + x : '' + x);
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

/** 方向：组装时父件产出、子件耗用；拆卸时反过来 */
function snMode(type, key) {
  const isParent = key === 'parent';
  if (type === 'assemble') return isParent ? 'produce' : 'consume';
  return isParent ? 'consume' : 'produce';
}

/** 与后端 normSerialList 同口径：大写、按逗号/分号/空白分隔、去重 */
function normSns(text) {
  const raw = String(text || '').toUpperCase().split(/[\s,，;；]+/).map((s) => s.trim()).filter(Boolean);
  const out = [];
  raw.forEach((s) => { if (out.indexOf(s) < 0) out.push(s); });
  return out;
}

const STATUS = { draft: '草稿', confirmed: '已确认', cancelled: '已取消' };

Page({
  data: {
    mode: 'list', filter: '', typeFilter: '', list: [], loading: false, detail: null,
    // 新建
    type: 'assemble', warehouses: [], whNames: ['请选择仓库'], whIndex: -1,
    products: [], prodNames: ['请选择商品'],
    parentIndex: 0, parentQty: '', parentSns: [], parentSerialText: '',
    parentTracked: false, parentShowSn: false, parentSerialCount: 0, parentSerialOk: true,
    note: '', lines: [], serialShort: 0, hasTracked: false, creating: false,
    // 整机件弹层
    snShow: false, snKey: 'parent', snMode: 'produce', snNeed: 0, snTitle: '',
    snText: '', snAvailable: [], snSelected: [], snLoading: false, snCount: 0,
    // 说明文案（方向语义写在界面上，避免用户按列名猜）
    snTip: '父件为新产出的整机，请录入新序列号；子件为被耗用的在库整机，请逐件勾选。',
  },

  onShow() { if (ensureLogin()) { if (this.data.mode === 'list') this.load(); } },
  onPullDownRefresh() { this.load().then(() => wx.stopPullDownRefresh()); },

  // ---- 列表 ----
  async load() {
    this.setData({ loading: true });
    try {
      const r = await api.get('/api/assemble-orders?status=' + this.data.filter + '&type=' + this.data.typeFilter + '&page=1&pageSize=30');
      const rows = (r && r.rows) || [];
      this.setData({
        list: rows.map((x) => ({
          id: x.id, code: x.code || ('#' + x.id),
          type: x.type, typeLabel: x.type === 'disassemble' ? '拆卸' : '组装',
          parent: x.parent_name || ('商品#' + x.parent_product_id),
          qty: Number(x.parent_qty || 0), unit: x.parent_unit || '',
          wh: x.warehouse_name || '', status: x.status || '',
          statusLabel: STATUS[x.status] || x.status || '',
          time: fmtTime(x.created_at), note: x.note || '',
        })),
      });
    } catch (e) {
      toast(e.message || '组装单加载失败');
      this.setData({ list: [] });
    } finally { this.setData({ loading: false }); }
  },
  onFilter(e) { this.setData({ filter: e.currentTarget.dataset.v || '' }); this.load(); },
  onTypeFilter(e) { this.setData({ typeFilter: e.currentTarget.dataset.v || '' }); this.load(); },

  // ---- 详情 / 确认 / 删除 ----
  async openDetailById(id) {
    try {
      const d = await api.get('/api/assemble-orders/' + id);
      const isA = d.type !== 'disassemble';
      const detail = {
        id: d.id, code: d.code || ('#' + d.id), typeLabel: isA ? '组装' : '拆卸',
        status: d.status, statusLabel: STATUS[d.status] || d.status || '',
        parent: d.parent_name || '', parentQty: Number(d.parent_qty || 0), unit: d.parent_unit || '',
        wh: d.warehouse_name || '', time: fmtTime(d.created_at), note: d.note || '',
        parentTracked: Number(d.parent_serial_tracked) === 1,
        parentSnText: (d.parent_serial_nos || []).join('、') || '未指定',
        parentSnLabel: isA ? '产出新件' : '耗用旧件',
        items: (d.items || []).map((it, i) => ({
          idx: i, name: it.name || ('商品#' + it.product_id), qty: Number(it.qty || 0), unit: it.unit || '',
          tracked: Number(it.serial_tracked) === 1,
          snText: (it.serial_nos || []).join('、') || '未指定',
          snLabel: isA ? '耗用旧件' : '产出新件',
        })),
      };
      this.setData({ detail });
    } catch (e) { toast(e.message || '单据详情加载失败'); }
  },
  onDetail(e) {
    const row = this.data.list[Number(e.currentTarget.dataset.i)];
    if (row) this.openDetailById(row.id);
  },
  closeDetail() { this.setData({ detail: null }); },
  noop() {},

  async confirmOrder() {
    const d = this.data.detail;
    if (!d || d.status !== 'draft') return;
    const ok = await new Promise((r) => wx.showModal({
      title: '确认过账', content: '确认后将按 BOM 调整库存并回写整机件状态，操作不可撤销。继续吗？',
      success: (x) => r(!!x.confirm), fail: () => r(false),
    }));
    if (!ok) return;
    wx.showLoading({ title: '过账中' });
    try {
      const r = await api.post('/api/assemble-orders/' + d.id + '/confirm', {});
      wx.hideLoading();
      // v3.99：确认回执里的 warnings / serials.warnings 必须露出来，别被「已确认」盖掉
      const warn = receiptWarn(r);
      wx.showModal({
        title: '过账完成',
        content: (d.typeLabel + '单 ' + d.code + ' 已确认，库存与整机件已同步。') + (warn ? '\n\n⚠ ' + warn : ''),
        showCancel: false,
      });
      this.setData({ detail: null });
      this.load();
    } catch (e) { wx.hideLoading(); toast(e.message || '过账失败'); }
  },

  async deleteOrder() {
    const d = this.data.detail;
    if (!d || d.status !== 'draft') return;
    const ok = await new Promise((r) => wx.showModal({
      title: '删除草稿', content: '确定删除 ' + d.code + ' 吗？此操作不可撤销。',
      success: (x) => r(!!x.confirm), fail: () => r(false),
    }));
    if (!ok) return;
    try {
      await api.del('/api/assemble-orders/' + d.id);
      toast('草稿已删除');
      this.setData({ detail: null });
      this.load();
    } catch (e) { toast(e.message || '删除失败'); }
  },

  // ---- 新建 ----
  enterCreate() {
    if (!ensureLogin()) return;
    this.setData({
      mode: 'create', type: 'assemble', whIndex: -1, parentIndex: 0, parentQty: '',
      parentSns: [], parentSerialText: '', parentTracked: false, parentShowSn: false, parentSerialCount: 0, parentSerialOk: true,
      note: '', lines: [{ k: 0, pi: 0, product_id: 0, name: '', qty: '', tracked: false, sns: [], serialCount: 0, serialOk: true, showSn: false }],
      serialShort: 0, hasTracked: false,
      snTip: '父件为新产出的整机，请录入新序列号；子件为被耗用的在库整机，请逐件勾选。',
    });
    this.recalc();
    this.loadMeta();
  },
  exitCreate() { this.setData({ mode: 'list' }); this.load(); },

  async loadMeta() {
    try {
      const [wh, pr] = await Promise.all([
        api.get('/api/warehouses'),
        api.get('/api/products?pageSize=200&enabled=active'),
      ]);
      const warehouses = (wh && wh.rows) || [];
      const products = ((pr && pr.rows) || []).map((p) => ({
        id: p.id, name: p.name || ('商品#' + p.id), unit: p.unit || '', tracked: Number(p.serial_tracked) === 1,
      }));
      this.setData({
        warehouses, whNames: ['请选择仓库'].concat(warehouses.map((x) => x.name)),
        products, prodNames: ['请选择商品'].concat(products.map((x) => x.name)),
      });
      this.recalc();
    } catch (e) { toast(e.message || '基础资料加载失败'); }
  },

  clearAllSns() {
    // 🔴 方向/仓库变了，旧选件必然作废：留着会拿「另一个方向」「另一个仓」的件去过账
    const lines = this.data.lines.map((l) => Object.assign({}, l, { sns: [], serialCount: 0, serialOk: true }));
    this.setData({ parentSns: [], parentSerialText: '', parentSerialCount: 0, parentSerialOk: true, lines });
    this.recalc();
  },
  onTypeChange(e) {
    const type = e.currentTarget.dataset.v === 'disassemble' ? 'disassemble' : 'assemble';
    if (type === this.data.type) return;
    this.setData({
      type,
      snTip: type === 'assemble'
        ? '父件为新产出的整机，请录入新序列号；子件为被耗用的在库整机，请逐件勾选。'
        : '父件为被拆解的在库整机，请逐件勾选；子件为拆出的整机，请录入新序列号。',
    });
    this.clearAllSns();
  },
  onWhChange(e) { this.setData({ whIndex: Number(e.detail.value) }); this.clearAllSns(); },
  onParentChange(e) {
    const pi = Number(e.detail.value);
    const p = this.data.products[pi - 1] || null;
    this.setData({ parentIndex: pi, parentTracked: !!(p && p.tracked), parentSns: [], parentSerialText: '' });
    this.recalc();
  },
  onParentQty(e) { this.setData({ parentQty: e.detail.value }); this.recalc(); },
  onNote(e) { this.setData({ note: e.detail.value }); },

  addLine() {
    const lines = this.data.lines.concat([{ k: this.data.lines.length, pi: 0, product_id: 0, name: '', qty: '', tracked: false, sns: [], serialCount: 0, serialOk: true, showSn: false }]);
    this.setData({ lines }); this.recalc();
  },
  delLine(e) {
    const i = Number(e.currentTarget.dataset.i);
    const lines = this.data.lines.slice(); lines.splice(i, 1);
    if (!lines.length) lines.push({ k: 0, pi: 0, product_id: 0, name: '', qty: '', tracked: false, sns: [], serialCount: 0, serialOk: true, showSn: false });
    this.setData({ lines });
    this.recalc();
  },
  onLineProd(e) {
    const i = Number(e.currentTarget.dataset.i), pi = Number(e.detail.value);
    const p = this.data.products[pi - 1] || null;
    const lines = this.data.lines.slice();
    lines[i] = Object.assign({}, lines[i], {
      pi, product_id: p ? p.id : 0, name: p ? p.name : '', tracked: !!(p && p.tracked),
      sns: [], serialCount: 0, serialOk: true,
    });
    this.setData({ lines });
    this.recalc();
  },
  onLineQty(e) {
    const i = Number(e.currentTarget.dataset.i);
    const lines = this.data.lines.slice();
    lines[i] = Object.assign({}, lines[i], { qty: e.detail.value });
    this.setData({ lines });
    this.recalc();
  },

  /** 预计算每行的件数/是否配平/是否显示（wxml 不做复杂表达式，也不用不可靠的 indexOf） */
  recalc() {
    const pq = Math.round(Number(this.data.parentQty || 0));
    const parentShowSn = !!(this.data.parentTracked && pq > 0);
    const pOk = !parentShowSn || this.data.parentSns.length === pq;
    let hasTracked = parentShowSn;
    const lines = this.data.lines.map((l, i) => {
      const need = Math.round(Number(l.qty || 0));
      const showSn = !!(l.tracked && l.product_id && need > 0);
      if (showSn) hasTracked = true;
      const ok = !showSn || (l.sns || []).length === need;
      return Object.assign({}, l, { k: i, showSn, serialCount: (l.sns || []).length, serialOk: ok });
    });
    let short = (this.data.parentTracked && pq > 0 && this.data.parentSns.length !== pq) ? 1 : 0;
    lines.forEach((l) => { if (l.showSn && !l.serialOk) short++; });
    this.setData({
      lines, serialShort: short, hasTracked, parentShowSn,
      parentSerialCount: this.data.parentSns.length, parentSerialOk: pOk,
    });
  },

  // ---- 整机件弹层 ----
  snsOf(key) {
    if (key === 'parent') return this.data.parentSns || [];
    const l = this.data.lines[Number(key)];
    return (l && l.sns) || [];
  },
  setSns(key, arr) {
    if (key === 'parent') this.setData({ parentSns: arr, parentSerialText: arr.join('\n') });
    else {
      const lines = this.data.lines.slice();
      lines[Number(key)] = Object.assign({}, lines[Number(key)], { sns: arr });
      this.setData({ lines });
    }
    this.recalc();
  },
  async openSn(e) {
    const key = e.currentTarget.dataset.key;
    const isParent = key === 'parent';
    const p = this.data.products[this.data.parentIndex - 1] || null;
    const line = this.data.lines[Number(key)];
    const pid = isParent ? (p && p.id) : (line && line.product_id);
    const qty = isParent ? Number(this.data.parentQty || 0) : Number((line && line.qty) || 0);
    const need = Math.round(qty);
    const wh = this.data.warehouses[this.data.whIndex];
    if (!pid || !(need > 0)) { toast('请先选择商品并填写数量'); return; }
    const mode = snMode(this.data.type, key);
    if (mode === 'consume' && !wh) { toast('请先选择仓库，才能筛选在库件'); return; }
    const sns = this.snsOf(key).slice();
    this.setData({
      snShow: true, snKey: key, snMode: mode, snNeed: need,
      snTitle: (isParent ? '父件' : ('子件行 ' + (Number(key) + 1))),
      snText: sns.join('\n'), snSelected: sns, snAvailable: [], snLoading: mode === 'consume',
      snCount: sns.length,
    });
    if (mode !== 'consume') return;
    try {
      // 耗用只能从本仓在库件里勾；产出绝不允许选在库件（必撞号）
      const r = await api.get('/api/serials/available?product_id=' + pid + '&warehouse_id=' + wh.id + '&status=instock&limit=200');
      const avail = ((r && r.rows) || []).map((x) => ({ sn: x.sn, info: x.warehouse_name || '', on: sns.indexOf(x.sn) >= 0 }));
      this.setData({ snAvailable: avail, snLoading: false });
    } catch (err) {
      this.setData({ snLoading: false, snAvailable: [] });
      toast(err.message || '在库件加载失败');
    }
  },
  closeSn() { this.setData({ snShow: false }); },
  toggleSn(e) {
    const sn = e.currentTarget.dataset.sn;
    const sel = this.data.snSelected.slice();
    const i = sel.indexOf(sn);
    if (i >= 0) sel.splice(i, 1);
    else if (sel.length >= this.data.snNeed) { toast('最多选 ' + this.data.snNeed + ' 件'); return; }
    else sel.push(sn);
    this.setData({
      snSelected: sel, snCount: sel.length,
      snAvailable: this.data.snAvailable.map((x) => Object.assign({}, x, { on: sel.indexOf(x.sn) >= 0 })),
    });
  },
  onSnText(e) { this.setData({ snText: e.detail.value, snCount: normSns(e.detail.value).length }); },
  scanSn() {
    wx.scanCode({
      onlyFromCamera: false,
      success: (res) => {
        const sn = String(res.result || '').trim().toUpperCase();
        if (!sn) return;
        if (this.data.snMode === 'consume') {
          const hit = this.data.snAvailable.find((x) => x.sn === sn);
          if (!hit) { toast('该件不在本仓在库清单里'); return; }
          if (!hit.on) this.toggleSn({ currentTarget: { dataset: { sn } } });
        } else {
          const cur = this.data.snText.trim();
          const text = cur ? (cur + '\n' + sn) : sn;
          this.setData({ snText: text, snCount: normSns(text).length });
        }
      },
      fail: () => {},
    });
  },
  confirmSn() {
    const need = this.data.snNeed;
    if (this.data.snMode === 'consume') {
      const sel = this.data.snSelected.slice();
      if (sel.length !== need) { wx.showModal({ title: '整机件未配平', content: '需选 ' + need + ' 件，当前 ' + sel.length + ' 件', showCancel: false }); return; }
      this.setSns(this.data.snKey, sel);
    } else {
      const raw = String(this.data.snText || '').toUpperCase().split(/[\s,，;；]+/).map((s) => s.trim()).filter(Boolean);
      const arr = normSns(this.data.snText);
      if (arr.length !== need) {
        wx.showModal({ title: '整机件未配平', content: '需录入 ' + need + ' 件，当前 ' + arr.length + ' 件（重复或格式不对会自动去重）', showCancel: false });
        return;
      }
      if (raw.length !== arr.length) { toast('有重复的序列号，已自动去重'); }
      this.setSns(this.data.snKey, arr);
    }
    this.closeSn();
  },

  // ---- 提交（只建草稿；过账在详情里单独确认，与 Web 一致） ----
  async onSubmit() {
    if (this.data.creating) return;
    const wh = this.data.warehouses[this.data.whIndex];
    const parent = this.data.products[this.data.parentIndex - 1];
    const pq = Number(this.data.parentQty || 0);
    if (!wh) return toast('请选择仓库');
    if (!parent) return toast('请选择父件商品');
    if (!(pq > 0)) return toast('父件数量必须大于 0');
    const lines = this.data.lines.filter((l) => l.product_id && Number(l.qty) > 0);
    if (!lines.length) return toast('请至少添加一条子件明细');
    if (this.data.serialShort > 0) {
      wx.showModal({ title: '整机件未配平', content: '有 ' + this.data.serialShort + ' 项追踪件的整机件数与数量不一致，请逐项点「整机件」补齐后再提交。', showCancel: false });
      return;
    }
    const seen = {};
    for (let i = 0; i < lines.length; i++) {
      const id = String(lines[i].product_id);
      if (id === String(parent.id)) return toast('父件不能同时作为子件');
      if (seen[id]) return toast('子件商品不能重复');
      seen[id] = 1;
    }
    const body = {
      type: this.data.type, warehouse_id: wh.id,
      parent_product_id: parent.id, parent_qty: pq, note: String(this.data.note || '').trim(),
      items: lines.map((l) => {
        const it = { product_id: l.product_id, qty: Number(l.qty) };
        if (l.tracked) it.serial_nos = l.sns || [];
        return it;
      }),
    };
    if (this.data.parentTracked) body.parent_serial_nos = this.data.parentSns || [];
    this.setData({ creating: true });
    try {
      const r = await api.post('/api/assemble-orders', body);
      wx.showModal({
        title: '草稿已保存', content: (r && r.code ? r.code : '组装单') + ' 已保存。整机件要等「确认过账」后才会真正回写状态。',
        showCancel: false,
        success: () => {
          this.setData({ mode: 'list' });
          this.load().then(() => { if (r && r.id) this.openDetailById(r.id); });
        },
      });
    } catch (e) { toast(e.message || '保存失败'); }
    finally { this.setData({ creating: false }); }
  },
});
