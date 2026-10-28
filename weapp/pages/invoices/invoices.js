const api = require('../../utils/request.js');
const { ensureLogin, toast, withToday } = require('../../utils/util.js');

// 核销方式（与 Web 端下拉选项保持同一口径，便于两端流水对得上）
const METHODS = ['银行转账', '现金', '微信', '支付宝', '承兑汇票', '冲抵'];

// 流水时间（MM-DD HH:mm）
function fmtTime(ts) {
  const n = Number(ts) || 0;
  if (!n) return '';
  const d = new Date(n);
  const p = (x) => (x < 10 ? '0' + x : '' + x);
  return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

// 核销流水类型（后端 kind：receipt 收款核销 / payment 付款核销）
function kindLabel(k) {
  if (k === 'receipt') return '收款核销';
  if (k === 'payment') return '付款核销';
  return k || '';
}

Page({
  data: {
    summary: null,
    list: [], loading: false,
    // v3.58：列表被 limit 截断时给出口径提示，避免把「最近 500 张」误当全部
    // v3.59：remaining 供「加载更多」显示还有多少；eps 用后端下发的 INV_EPS（替换前端硬编码 0.005）
    truncated: false, hitTotal: 0, remaining: 0,
    eps: 1e-6,
    dir: '', settle: '', overdue: false,
    detail: null,
    sts: [],
    methods: METHODS, methodIdx: 0,
    amt: '', note: '',
  },

  onShow() { if (ensureLogin()) { this.loadSummary(); this.loadList(); } },

  async loadSummary() {
    try {
      // v3.62：带上手机本地「今天」，与 Web 端逾期口径一致（服务端仍会兜底站点时区）
      const r = await api.get(withToday('/api/invoices/summary'));
      this.setData({ summary: r || null });
    } catch (e) { /* 非阻断 */ }
  },

  async loadList(append) {
    this.setData({ loading: true });
    try {
      const q = [];
      if (this.data.dir) q.push('direction=' + this.data.dir);
      if (this.data.settle) q.push('settle=' + this.data.settle);
      // v3.60：逾期筛选同样下发到后端（与看板「逾期」同口径），可与其他筛选叠加
      if (this.data.overdue) q.push('overdue=1');
      // v3.59：offset 分页——「加载更多」按已加载条数续取被 limit 截断的更早数据
      const loaded = append ? (this.data.list || []).length : 0;
      q.push('limit=500', 'offset=' + loaded);
      const r = await api.get(withToday('/api/invoices?' + q.join('&')));
      const rows = (r && r.rows) || [];
      this.setData({
        list: append ? (this.data.list || []).concat(rows) : rows,
        truncated: !!(r && r.truncated),
        hitTotal: (r && r.hit_total) || 0,
        remaining: (r && r.remaining) || 0,
        eps: Number(r && r.inv_eps) || this.data.eps,
      });
    } catch (e) {
      toast(e.message || '加载失败');
      // 「加载更多」失败时保留已加载行，只提示；首屏失败才清空
      if (!append) this.setData({ list: [], truncated: false, hitTotal: 0, remaining: 0 });
    } finally {
      this.setData({ loading: false });
    }
  },

  onLoadMore() { this.loadList(true); },

  onFilterDir(e) {
    const dir = e.currentTarget.dataset.v;
    if (dir === this.data.dir) return;
    this.setData({ dir });
    this.loadList();
  },

  onFilterSettle(e) {
    const settle = e.currentTarget.dataset.v;
    if (settle === this.data.settle) return;
    this.setData({ settle });
    this.loadList();
  },

  // v3.60：逾期筛选开关（看板「逾期」卡片与筛选条 chip 共用）
  onFilterOverdue() {
    this.setData({ overdue: !this.data.overdue });
    this.loadList();
  },

  onTap(e) {
    const i = e.currentTarget.dataset.i;
    const row = this.data.list[i];
    if (!row) return;
    const remain = Number(row.remain) || 0;
    // 先用列表行数据即时渲染，再异步补全票面 + 核销流水（弱网下不空等）
    this.setData({
      detail: {
        id: row.id, code: row.code, customerName: row.customer_name,
        direction: row.direction, invoiceNo: row.invoice_no, invoiceType: row.invoice_type,
        amount: row.amount, settledAmt: row.settled_amt, remain: row.remain,
        settleStatus: row.settle_status, dueDate: row.due_date, note: row.note || '',
        overdueDays: Number(row.overdue_days) || 0,
        orderKind: row.order_kind || '', orderId: row.order_id || 0, orderCode: row.order_code || '',
      },
      sts: [],
      methodIdx: 0, note: '',
      amt: remain > 0 ? remain.toFixed(2) : '0.00',
    });
    this.loadDetail(row.id);
  },

  // 详情 + 核销流水（GET /api/invoices/:id 同时返回 invoice 与 settlements）
  async loadDetail(id) {
    try {
      const r = await api.get(withToday('/api/invoices/' + id));
      if (!r || r.error || !r.invoice) return;
      this.applyDetail(r);
    } catch (e) { toast(e.message || '详情加载失败'); }
  },

  applyDetail(r) {
    const v = r.invoice || {};
    const sts = (r.settlements || []).map((s) => ({
      id: s.id,
      time: fmtTime(s.created_at),
      amount: s.amount,
      method: s.method || '',
      kindLabel: kindLabel(s.kind),
      payRef: s.payment_id ? ('单据 #' + s.payment_id) : '',
      refCode: s.ref_code || '',
      opName: s.operator_name || '',
      note: s.note || '',
      voided: Number(s.voided) === 1,
    }));
    const remain = Number(v.remain) || 0;
    this.setData({
      detail: {
        id: v.id, code: v.code, customerName: v.customer_name,
        direction: v.direction, invoiceNo: v.invoice_no, invoiceType: v.invoice_type,
        amount: v.amount, settledAmt: v.settled_amt, remain: v.remain,
        settleStatus: v.settle_status, dueDate: v.due_date, note: v.note || '',
        overdueDays: Number(v.overdue_days) || 0,
        orderKind: v.order_kind || '', orderId: v.order_id || 0, orderCode: v.order_code || '',
      },
      sts,
      // 详情接口也回传 inv_eps，保证容差单一真源（列表未加载时也能拿到）
      eps: Number(r && r.inv_eps) || this.data.eps,
      amt: remain > 0 ? remain.toFixed(2) : '0.00',
    });
  },

  closeDetail() { this.setData({ detail: null, sts: [] }); },

  onAmtInput(e) { this.setData({ amt: e.detail.value }); },

  onAmtAll() {
    const remain = (this.data.detail && Number(this.data.detail.remain)) || 0;
    if (remain > 0) this.setData({ amt: remain.toFixed(2) });
  },

  onMethodChange(e) { this.setData({ methodIdx: Number(e.detail.value) || 0 }); },

  onNoteInput(e) { this.setData({ note: e.detail.value }); },

  // 核销（支持多次部分核销：金额可填任意 ≤ 待核余额的值）
  onSettle() {
    const d = this.data.detail;
    if (!d) return;
    if (d.settleStatus === 'void') { toast('该发票已作废'); return; }
    const remain = Number(d.remain) || 0;
    if (remain <= 0) { toast('该发票已结清'); return; }
    const amt = Math.round((Number(this.data.amt) || 0) * 100) / 100;
    if (!(amt > 0)) { toast('请输入大于 0 的核销金额'); return; }
    // v3.59：容差改用后端 INV_EPS（原硬编码 0.005 与 worker 不一致，边界上会出现「前端放行、后端拒」）
    const eps = Number(this.data.eps) || 1e-6;
    if (amt > remain + eps) { toast('不得超过待核金额 ' + remain.toFixed(2)); return; }
    const method = this.data.methods[this.data.methodIdx] || '银行转账';
    const partial = amt < remain - eps;
    wx.showModal({
      title: '确认核销',
      content: '发票 ' + d.code + '\n本次核销 ' + amt.toFixed(2) + ' 元（' + (partial ? '部分核销' : '全额结清') + ' · ' + method + '）',
      success: async (res) => {
        if (!res.confirm) return;
        wx.showLoading({ title: '核销中', mask: true });
        try {
          const r = await api.post('/api/invoices/' + d.id + '/settle', {
            amount: amt, method, note: this.data.note || '',
            ref_kind: d.orderKind || '', ref_id: d.orderId || null, ref_code: d.orderCode || '',
          });
          if (r && r.error) { toast(r.error); return; }
          const left = Number(r && r.remain) || 0;
          toast(left > 0 ? ('已核销 ' + amt.toFixed(2) + '，剩余 ' + left.toFixed(2)) : '已结清该发票');
          this.setData({ note: '' });
          this.loadSummary();
          this.loadList();
          await this.loadDetail(d.id);
        } catch (e) {
          toast(e.message || '核销失败');
        } finally {
          wx.hideLoading();
        }
      },
    });
  },

  // 反核销：仅置 voided 留痕（不物理删除），发票待核余额回滚
  onVoidSettle(e) {
    const s = this.data.sts[e.currentTarget.dataset.i];
    if (!s || s.voided) return;
    wx.showModal({
      title: '反核销',
      content: '反核销 ' + (Number(s.amount) || 0).toFixed(2) + ' 元这笔流水？\n记录会保留（标记「已反核销」），发票待核余额将回滚。',
      success: async (res) => {
        if (!res.confirm) return;
        wx.showLoading({ title: '处理中', mask: true });
        try {
          await api.post('/api/invoices/settlements/' + s.id + '/void', { reason: '移动端反核销' });
          toast('已反核销');
          const d = this.data.detail;
          this.loadSummary();
          this.loadList();
          if (d) await this.loadDetail(d.id);
        } catch (err) {
          toast(err.message || '反核销失败');
        } finally {
          wx.hideLoading();
        }
      },
    });
  },

  // 作废发票：已有有效核销时后端会拦（先反核销），前端先给出提示
  onVoidInvoice() {
    const d = this.data.detail;
    if (!d) return;
    if (Number(d.settledAmt) > (Number(this.data.eps) || 1e-6)) { toast('已有核销记录，请先反核销'); return; }
    wx.showModal({
      title: '作废发票',
      content: '确认作废发票 ' + d.code + '？\n若为单据开票，原单已开票额将同步回滚，且不可撤销。',
      success: async (res) => {
        if (!res.confirm) return;
        wx.showLoading({ title: '作废中', mask: true });
        try {
          await api.post('/api/invoices/' + d.id + '/void', { reason: '移动端作废' });
          toast('已作废');
          this.setData({ detail: null, sts: [] });
          this.loadSummary();
          this.loadList();
        } catch (e) {
          toast(e.message || '作废失败');
        } finally {
          wx.hideLoading();
        }
      },
    });
  },

  noop() {},
});
