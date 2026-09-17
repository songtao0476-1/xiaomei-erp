const api = require('../../utils/request.js');
const { ensureLogin, toast } = require('../../utils/util.js');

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
    try {
      const r = await api.get('/api/inventory?pageSize=1');
      const s = (r && r.summary) || {};
      this.setData({
        stats: {
          kinds: s.kinds != null ? s.kinds : '-',
          qty: s.qty != null ? s.qty : '-',
          lowCnt: s.low_cnt || 0,
        },
      });
    } catch (e) {
      // 概览失败不影响主流程
    }
  },

  goOrder() { wx.navigateTo({ url: '/pages/order/order' }); },
  goProducts() { wx.switchTab({ url: '/pages/products/products' }); },
  goInventory() { wx.switchTab({ url: '/pages/inventory/inventory' }); },
  goMine() { wx.switchTab({ url: '/pages/mine/mine' }); },
});
