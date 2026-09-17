const api = require('../../utils/request.js');
const { toast } = require('../../utils/util.js');

Page({
  data: { username: '', password: '', loading: false, err: '' },

  onUser(e) { this.setData({ username: e.detail.value }); },
  onPw(e) { this.setData({ password: e.detail.value }); },

  async onLogin() {
    const username = this.data.username.trim();
    const password = this.data.password;
    if (!username || !password) {
      this.setData({ err: '请输入用户名和密码' });
      return;
    }
    this.setData({ loading: true, err: '' });
    try {
      const r = await api.login(username, password);
      api.setToken(r.token);
      api.setWorkspace({
        id: r.active_workspace_id,
        name: (r.workspace && r.workspace.name) || '',
        role: r.role || 'operator',
      });
      toast('登录成功');
      wx.reLaunch({ url: '/pages/home/home' });
    } catch (e) {
      this.setData({ err: e.message || '登录失败' });
    } finally {
      this.setData({ loading: false });
    }
  },
});
