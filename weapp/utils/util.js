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

// v3.99 确认类接口的「回执体检」：后端把「件未回写 / 未随货迁仓 / 库存缺口」这类
// 不阻断单据但必须让人知道的情况放在 warnings[] 或 serials.warnings[] 里。
// 小程序过去只取 serials.registered 之类的字段、把 warnings 整块丢掉 —— 用户以为都处理好了，
// 实际整机件还挂在「在库」、能被再卖一次。返回可直接 toast 的一句话；无告警返回 null。
function receiptWarn(r) {
  if (!r) return null;
  const out = [];
  const push = (arr) => {
    if (!Array.isArray(arr)) return;
    arr.forEach((w) => {
      if (typeof w === 'string') { if (w) out.push(w); return; }
      if (!w || !w.code) return;
      const n = Number(w.count || 0);
      const map = {
        serial_auto_picked: '已按下单顺序代选 ' + n + ' 件，请核对实物',
        serial_shortage: '有 ' + n + ' 件未登记序列号',
        serial_exists: '有 ' + n + ' 件序列号已存在，已跳过',
        serial_unverified: '有 ' + n + ' 件状态未能核对',
      };
      out.push(map[w.code] || (w.code + (n > 0 ? '（' + n + ' 件）' : '')));
    });
  };
  push(r.warnings);
  const ser = r.serials;
  if (ser) {
    push(ser.warnings);
    if (Number(ser.shortage) > 0) out.push('有 ' + Number(ser.shortage) + ' 件未登记序列号（未随货 / 未回写）');
    if (Number(ser.unverified) > 0) out.push('有 ' + Number(ser.unverified) + ' 件状态未能核对');
  }
  if (!out.length) return null;
  return out.slice(0, 2).join('；') + (out.length > 2 ? ' 等 ' + out.length + ' 项提示' : '');
}

module.exports = { money, num, toast, ensureLogin, todayQS, withToday, receiptWarn };
