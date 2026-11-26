// 小莓ERP 微信小程序 —— 全局入口
const api = require('./utils/request.js');

App({
  globalData: {
    api,
  },
  onLaunch() {
    // 启动即校验登录态，未登录由各页面守卫跳转到 login
    if (!api.getToken()) {
      wx.reLaunch({ url: '/pages/login/login' });
    }
  },
});
