// 通用工具
function money(n) {
  const v = Number(n) || 0;
  return '¥' + v.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function num(n, d) {
  const v = Number(n) || 0;
  return v.toFixed(d === undefined ? 0 : d);
}

// 简单 toast
function toast(title, icon) {
  wx.showToast({ title: String(title), icon: icon || 'none', duration: 1800 });
}

function ensureLogin() {
  const api = require('./request.js');
  if (!api.getToken()) {
    wx.reLaunch({ url: '/pages/login/login' });
    return false;
  }
  return true;
}

// v3.62：「今天」口径 —— 逾期判定基准日随请求下发（与 Web 端 FX.today 同思路）。
// 用手机本地日期（用户感知一致），服务端按该日期判逾期；不传则服务端回落站点时区。
function todayQS() {
  const d = new Date();
  const p = (x) => (x < 10 ? '0' + x : '' + x);
  return 'today=' + d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

// 给 URL 追加 today 参数（自动判定 ? 还是 &）
function withToday(url) {
  return url + (url.indexOf('?') >= 0 ? '&' : '?') + todayQS();
}

module.exports = { money, num, toast, ensureLogin, todayQS, withToday };
