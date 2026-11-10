const api = require('../../utils/request.js');
const { ensureLogin, toast, withToday } = require('../../utils/util.js');

function greeting() {
  const h = new Date().getHours();
  if (h < 6) return '夜深了';
  if (h < 12) return '早上好';
  if (h < 14) return '中午好';
  if (h < 18) return '下午好';
  return '晚上好';
}

Page({
  data: {
    greeting: '',
    wsName: '',
    roleText: '',
    avatarText: '莓',
    stats: { kinds: '-', qty: '-', lowCnt: 0 },
    // v3.58 发票待核销直达（数据源 /api/invoices/summary，与网页端发票核销页同口径）
    inv: { show: false, pending: 0, outRemain: 0, overdue: 0, overdueAmt: 0 },
  },

  onShow() {
    if (!ensureLogin()) return;
    const ws = api.getWorkspace() || {};
    const roleMap = { owner: '老板（超管）', manager: '管理员', operator: '操作员', viewer: '只读' };
    this.setData({
      greeting: greeting(),
      wsName: ws.name || '我的账套',
      roleText: roleMap[ws.role] || '成员',
      avatarText: (ws.name || '莓').slice(0, 1),
    });
    this.loadStats();
  },

  onPullDownRefresh() {
    this.loadStats().then(() => wx.stopPullDownRefresh());
  },

  async loadStats() {
    // v3.58：库存概览与发票待核销并行拉取（两者互不依赖，避免串行多一次往返）；
    // 任一失败只降级自己，不影响另一块展示。
    const [invRes, sumRes] = await Promise.all([
      api.get('/api/inventory?pageSize=1').catch(() => null),
      api.get(withToday('/api/invoices/summary')).catch(() => null),
    ]);
    const r = invRes;
    if (r != null) {
      const s = (r && r.summary) || {};
      this.setData({
        stats: {
          kinds: s.kinds != null ? s.kinds : '-',
          qty: s.qty != null ? s.qty : '-',
          lowCnt: s.low_cnt || 0,
        },
      });
    }
    // 发票待核销直达卡片：接口不可用（未开通财务模块/无权限/网络异常）时静默隐藏，不阻断主页
    const okSum = !!(sumRes && !sumRes.error);
    const ov = (okSum && sumRes.overdue) || {};
    this.setData({
      inv: {
        show: okSum,
        pending: okSum ? (Number(sumRes.unsettled || 0) + Number(sumRes.partial || 0)) : 0,
        outRemain: okSum && sumRes.out ? Number(sumRes.out.remain || 0) : 0,
        overdue: Number(ov.count || 0),
        overdueAmt: Number(ov.amount || 0),
      },
    });
  },

  goOrder() { wx.navigateTo({ url: '/pages/order/order' }); },
  goProducts() { wx.switchTab({ url: '/pages/products/products' }); },
  goInventory() { wx.switchTab({ url: '/pages/inventory/inventory' }); },
  goMine() { wx.switchTab({ url: '/pages/mine/mine' }); },
  // 发票核销页非 tabBar 页，须用 navigateTo
  goInvoices() { wx.navigateTo({ url: '/pages/invoices/invoices' }); },
  // v3.81 协同办公三页：审批 / 消息 / 待办预警，均为非 tabBar 页
  goApprovals() { wx.navigateTo({ url: '/pages/approvals/approvals' }); },
  goMessages() { wx.navigateTo({ url: '/pages/messages/messages' }); },
  goTodos() { wx.navigateTo({ url: '/pages/todos/todos' }); },
  // v3.82 业务单据基本盘四页，均为非 tabBar 页
  goPurchase() { wx.navigateTo({ url: '/pages/purchase/purchase' }); },
  goReturns() { wx.navigateTo({ url: '/pages/returns/returns' }); },
  goTransfers() { wx.navigateTo({ url: '/pages/transfers/transfers' }); },
  goServices() { wx.navigateTo({ url: '/pages/services/services' }); },
  // v3.101 组装/拆卸单（含整机件逐件选件），非 tabBar 页
  goAssemble() { wx.navigateTo({ url: '/pages/assemble/assemble' }); },
});
