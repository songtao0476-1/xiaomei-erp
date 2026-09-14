// 小莓ERP系统 —— 通用工具：加密 / JWT / CORS / 响应
// 全用 Web Crypto，零 node:crypto 依赖（Workers 原生）

export function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'content-type, authorization',
      'access-control-allow-methods': 'GET,POST,PUT,DELETE,OPTIONS',
      ...extra,
    },
  });
}

export function corsPreflight() {
  return new Response(null, {
    status: 204,
    headers: {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'content-type, authorization',
      'access-control-allow-methods': 'GET,POST,PUT,DELETE,OPTIONS',
    },
  });
}

export function fail(msg, status = 400, extra = {}) {
  return json({ ok: false, error: msg, ...extra }, status);
}

// ---- 字节 / 十六进制 / base64url ----
export function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}
export function bytesToHex(bytes) {
  let s = '';
  for (const b of bytes) s += b.toString(16).padStart(2, '0');
  return s;
}

// ---- 会话令牌（纯随机，免每请求 HMAC；验证走 D1 查询，I/O 不占 CPU）----
export function genToken() {
  return bytesToHex(crypto.getRandomValues(new Uint8Array(24)));
}
function b64urlFromBytes(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function bytesFromB64url(s) {
  const b = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b + '==='.slice((b.length + 3) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// ---- 密码哈希（单轮 SHA-256 + 随机盐）----
// 选 SHA-256 而非 PBKDF2 的原因：Cloudflare 免费计划单请求 CPU 上限 10ms，
// 而 workerd 生产运行时的 crypto.subtle 远慢于 node，PBKDF2-1000 实测会逼近/超出 10ms 触发 1101。
// SHA-256 digest 单次调用在任何运行时都稳居亚毫秒级，彻底规避超时；每用户独立随机盐防彩虹表。
// 升级 Workers Paid（50ms 预算）后可在本文件换回 PBKDF2 拉伸以提升离线抗暴力强度。
export async function hashPassword(password) {
  const salt = bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
  const enc = new TextEncoder();
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(`${salt}:${password}`));
  return `sha256:${salt}:${bytesToHex(new Uint8Array(digest))}`;
}

export async function verifyPassword(password, stored) {
  const [scheme, salt, hash] = (stored || '').split(':');
  if (scheme !== 'sha256' || !salt || !hash) return false;
  const enc = new TextEncoder();
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(`${salt}:${password}`));
  return bytesToHex(new Uint8Array(digest)) === hash;
}

// ---- JWT (HS256, WebCrypto HMAC) ----
export async function signJWT(payload, secret) {
  const enc = new TextEncoder();
  const header = b64urlFromBytes(enc.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const body = b64urlFromBytes(enc.encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey(
    'raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(`${header}.${body}`));
  return `${header}.${body}.${b64urlFromBytes(new Uint8Array(sig))}`;
}

export async function verifyJWT(token, secret) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [h, p, s] = parts;
  try {
    // workderd 的 crypto.subtle.verify 对 Uint8Array 签名接受异常，改用「重算签名比对」更稳
    const key = await crypto.subtle.importKey(
      'raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
    );
    const expected = b64urlFromBytes(
      new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(`${h}.${p}`)))
    );
    if (expected !== s) return null;
    return JSON.parse(new TextDecoder().decode(bytesFromB64url(p)));
  } catch {
    return null;
  }
}

export function bearer(req) {
  const a = req.headers.get('authorization') || '';
  if (a.startsWith('Bearer ')) return a.slice(7);
  // EventSource 无法设 Authorization 头 → 允许 ?token= 兜底（仅作 SSE/低敏降级，header 优先）
  try {
    const q = new URL(req.url).searchParams.get('token');
    if (q) return q;
  } catch (e) {}
  return null;
}

// 生成单号 PR/SA/TR-YYYYMMDD-NNN
export function makeCode(prefix, seq) {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `${prefix}-${ymd}-${String(seq).padStart(3, '0')}`;
}

export function now() {
  return Date.now();
}
