const api = require('../../utils/request.js');
const { ensureLogin, toast } = require('../../utils/util.js');

const ROLE = { owner: '老板（超管）', manager: '管理员', operator: '操作员', viewer: '只读' };

Page({
  data: { wsName: '', roleText: '', avatarText: '莓', currentId: 0, workspaces: [] },

  onShow() {
    if (!ensureLogin()) return;
    const ws = api.getWorkspace() || {};
    this.setData({
      wsName: ws.name || '我的账套',
      roleText: ROLE[ws.role] || '成员',
      avatarText: (ws.name || '莓').slice(0, 1),
      currentId: ws.id || 0,
    });
    this.loadWorkspaces();
  },

  async loadWorkspaces() {
    try {
      const r = await api.get('/api/workspaces');
      this.setData({ workspaces: (r && r.rows) || [] });
    } catch (e) {
      // 失败不影响当前账套使用
    }
  },

  async onSwitch(e) {
    const id = Number(e.currentTarget.dataset.id);
    if (id === this.data.currentId) return;
    wx.showLoading({ title: '切换中', mask: true });
    try {
      const r = await api.post('/api/workspaces/switch', { workspace_id: id });
      const ws = api.getWorkspace() || {};
      api.setWorkspace({
        id: r.active_workspace_id || id,
        name: (this.data.workspaces.find((w) => w.id === id) || {}).name || ws.name,
        role: r.role || ws.role,
      });
      toast('已切换到新账套');
      wx.reLaunch({ url: '/pages/home/home' });
    } catch (e) {
      toast(e.message || '切换失败');
    } finally {
      wx.hideLoading();
    }
  },

  goSerials() { wx.navigateTo({ url: '/pages/serials/serials' }); },
  goInvoices() { wx.navigateTo({ url: '/pages/invoices/invoices' }); },
  goReports() { wx.navigateTo({ url: '/pages/reports/reports' }); },

  onLogout() {
    wx.showModal({
      title: '退出登录',
      content: '确定要退出当前账号吗？',
      success: async (res) => {
        if (!res.confirm) return;
        try { await api.logout(); } catch (e) {}
        api.clearToken();
        api.clearWorkspace();
        wx.reLaunch({ url: '/pages/login/login' });
      },
    });
  },
});
