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

// 后端顶层错误码 → 中文文案。
// 业务错误码（over_settle / has_settlement 等）由后端 svcErrMsg 已转成中文，这里只兜底路由/权限/系统类，
// 保证用户在弱提示场景下不会再看到 no_permission 这类原始码；未收录的码原样透出，避免掩盖真实错误。
const ERR_TEXT = {
  unauthorized: '登录已过期，请重新登录',
  forbidden: '无权限访问该功能',
  no_permission: '当前角色无此操作权限',
  not_member: '你不是该账套的成员',
  workspace_not_opened: '账套未开通，请先在网页端完成开通',
  workspace_access_denied: '无权访问该账套',
  params_required: '缺少必要参数',
  invalid_value: '参数不合法',
  not_found: '目标不存在或已被删除',
  product_not_found: '商品不存在或已被删除',
  warehouse_not_found: '仓库不存在或已被删除',
  in_use: '该记录已被引用，无法操作',
  too_large: '文件过大，请压缩后重试',
  method_not_allowed: '该操作方式不被支持',
  warehouse_required: '请选择维修仓库',
  approval_disabled: '审批总开关已关闭，请先在系统设置中开启',
  bad_dir: '方向参数不合法',
  error: '服务异常，请稍后重试',
};
function errText(code) {
  const k = String(code || '');
  return ERR_TEXT[k] || k || '请求失败';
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
          // v3.87：后端业务失败优先给 message 中文；error 仍是码（Web 按码做二次确认）。
          // 没有 message 时把 error 码翻中文（errText），未收录的码原样透出，避免掩盖真实错误。
          const raw = (body && body.message) ? body.message : ((body && body.error) ? body.error : '');
          reject(new Error(raw ? errText(raw) : ('请求失败(' + code + ')')));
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
