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

module.exports = { money, num, toast, ensureLogin };
