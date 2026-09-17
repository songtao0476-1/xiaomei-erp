// 小莓ERP 云端 API 客户端（微信小程序版）
// 对接 erp.mbbm.asia，Bearer 鉴权；契约与安卓端 Api.java 完全对齐。
const BASE = 'https://erp.mbbm.asia';
const TOKEN_KEY = 'xm_token';
const WS_KEY = 'xm_workspace';

function getToken() { return wx.getStorageSync(TOKEN_KEY) || ''; }
function setToken(t) { wx.setStorageSync(TOKEN_KEY, t); }
function clearToken() { wx.removeStorageSync(TOKEN_KEY); }

function setWorkspace(w) { wx.setStorageSync(WS_KEY, w); }
function getWorkspace() { return wx.getStorageSync(WS_KEY) || null; }
function clearWorkspace() { wx.removeStorageSync(WS_KEY); }

// 把 JSON 里的 null 归一为空串（镜像安卓 Api.denull，避免界面出现字面量 null）
function denull(o) {
  if (o === null || o === undefined) return o;
  if (Array.isArray(o)) { for (let i = 0; i < o.length; i++) denull(o[i]); return o; }
  if (typeof o === 'object') {
    Object.keys(o).forEach((k) => {
      if (o[k] === null) o[k] = '';
      else denull(o[k]);
    });
    return o;
  }
  return o;
}

function request(method, path, data) {
  return new Promise((resolve, reject) => {
    const header = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };
    const tk = getToken();
    if (tk) header.Authorization = 'Bearer ' + tk;
    wx.request({
      url: BASE + path,
      method,
      data: data || {},
      header,
      success(res) {
        const code = res.statusCode;
        let body = res.data;
        if (typeof body === 'string') {
          try { body = JSON.parse(body); } catch (e) { body = {}; }
        }
        if (code === 401) {
          clearToken();
          clearWorkspace();
          reject(new Error('登录已过期，请重新登录'));
          return;
        }
        if (code >= 400) {
          const msg = (body && body.error) ? body.error : ('请求失败(' + code + ')');
          reject(new Error(msg));
          return;
        }
        denull(body);
        resolve(body);
      },
      fail(err) {
        reject(new Error((err && err.errMsg) ? err.errMsg : '网络异常，请检查网络'));
      },
    });
  });
}

const api = {
  BASE,
  getToken, setToken, clearToken, setWorkspace, getWorkspace, clearWorkspace,
  get: (path) => request('GET', path),
  post: (path, data) => request('POST', path, data),
  put: (path, data) => request('PUT', path, data),
  del: (path) => request('DELETE', path),
  login: (username, password) => request('POST', '/api/auth/login', { username, password }),
  logout: () => request('POST', '/api/auth/logout', {}),
};

module.exports = api;
