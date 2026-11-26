/**
 * MBBM 聊天 本地联调 Mock 服务（零依赖，仅用 Node 内置模块）。
 * 实现：设备-PIN 自动绑定 + 单 PIN 5 台硬上限、设备清单、解绑、引导、历史、发送、SSE。
 * 模拟器访问宿主机请填 http://10.0.2.2:8910（或 adb reverse tcp:8910 tcp:8910 后填 http://127.0.0.1:8910）。
 *
 * 消息同步联调用例：
 *   - POST /api/send           落库 + 广播 message 事件（实时推送）+ 返回 {message:{...}}
 *   - GET  /api/history?peer=  /api/group/history?gid=   返回真实存储的历史
 *   - POST /api/read           广播 receipt(type=read) 已读回执
 *   - 发送文本 __fail__        模拟发送失败（服务端 500），用于验证客户端失败清理
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.MOCK_PORT || 8910;
const DB_FILE = path.join(__dirname, 'mock_db.json');
const MAX_DEVICES = 5;

// ---- 数据持久化：devices（设备表）+ messages（消息表）----
let db = { devices: {}, messages: [] };
let msgSeq = 0;
function load() {
  try { if (fs.existsSync(DB_FILE)) db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); } catch (e) {}
  if (!db.devices) db.devices = {};
  if (!db.messages) db.messages = [];
}
function save() {
  try { fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2)); } catch (e) {}
}
load();

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', c => (data += c));
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch (e) { resolve({}); } });
  });
}
function getPin(req) {
  const auth = req.headers['authorization'] || '';
  if (auth.startsWith('Bearer ')) {
    const t = auth.slice(7);
    if (t.startsWith('tok_')) return t.slice(4).toUpperCase();
  }
  const u = new URL(req.url, 'http://x');
  const tq = u.searchParams.get('token');
  if (tq && tq.startsWith('tok_')) return tq.slice(4).toUpperCase();
  const p = u.searchParams.get('pin');
  return p ? p.toUpperCase() : null;
}
function strip(d) {
  return { id: d.id, name: d.name, model: d.model, current: d.current, lastSeen: d.lastSeen };
}

// ---- SSE 客户端注册表与广播 ----
const sseClients = [];

/** 向所有 SSE 连接推送事件，返回成功推送数。 */
function broadcast(event, data, exceptPin) {
  let n = 0;
  for (const c of sseClients.slice()) {
    if (exceptPin && c.pin === exceptPin) continue; // 跳过指定 PIN 的连接（如发送方自己），避免 UI 自回声
    try {
      c.res.write('event: ' + event + '\n');
      c.res.write('data: ' + JSON.stringify(data) + '\n\n');
      n++;
    } catch (e) {
      const i = sseClients.indexOf(c);
      if (i >= 0) sseClients.splice(i, 1);
    }
  }
  return n;
}

process.on('uncaughtException', e => console.error('[UNCAUGHT]', e));
process.on('unhandledRejection', e => console.error('[UNHANDLED]', e));
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const pathname = url.pathname;
  console.log('[REQ]', req.method, pathname);
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

  try {
    if (pathname === '/api/health') return sendJson(res, 200, { ok: true, time: Date.now() });

    // 登录 + 设备自动绑定 + 5 台硬上限
    if (pathname === '/api/login' && req.method === 'POST') {
      const b = await readBody(req);
      const pin = (b.pin || '').toUpperCase();
      const pw = b.password || '';
      const deviceId = b.deviceId || '';
      if (!pin || !pw) return sendJson(res, 401, { error: 'bad_credentials' });
      const list = db.devices[pin] || [];
      let dev = list.find(d => d.id === deviceId);
      if (dev) {
        dev.current = true; dev.lastSeen = Date.now();
        list.forEach(d => { if (d !== dev) d.current = false; });
      } else {
        if (list.length >= MAX_DEVICES) {
          // 第 6 台：硬拒绝，回传已绑设备清单
          return sendJson(res, 403, { error: 'device_limit', max: MAX_DEVICES, devices: list.map(strip) });
        }
        dev = {
          id: deviceId, name: b.deviceName || deviceId, model: b.deviceModel || '',
          os: b.deviceOs || '', current: true, lastSeen: Date.now()
        };
        list.forEach(d => (d.current = false));
        list.push(dev);
        db.devices[pin] = list;
        save();
      }
      return sendJson(res, 200, {
        token: 'tok_' + pin, pin, name: '用户' + pin, color: '#E53935', devices: list.map(strip)
      });
    }

    if (pathname === '/api/devices' && req.method === 'GET') {
      const pin = getPin(req);
      const list = db.devices[pin] || [];
      return sendJson(res, 200, { devices: list.map(strip) });
    }

    if (pathname === '/api/device/unbind' && req.method === 'POST') {
      const b = await readBody(req);
      const pin = (b.pin || getPin(req) || '').toUpperCase();
      const deviceId = b.deviceId || '';
      const list = db.devices[pin] || [];
      const idx = list.findIndex(d => d.id === deviceId);
      if (idx >= 0) list.splice(idx, 1);
      db.devices[pin] = list;
      save();
      return sendJson(res, 200, { ok: true, devices: list.map(strip) });
    }

    if (pathname === '/api/bootstrap' && req.method === 'GET') {
      return sendJson(res, 200, {
        me: { pin: getPin(req), name: '我', color: '#E53935', status: 'available' },
        contacts: [{ pin: '1001', name: '张三', color: '#3949AB', status: 'available', online: true }],
        groups: [{ id: 'g1', name: '测试群', owner: '1001', ekeys: {} }]
      });
    }

    // ---------------- 历史消息（返回真实存储） ----------------
    if (pathname.startsWith('/api/history') && req.method === 'GET') {
      const pin = getPin(req) || '';
      const peer = (url.searchParams.get('peer') || '').toUpperCase();
      const list = db.messages
        .filter(m => (m.from === pin && m.to === peer) || (m.from === peer && m.to === pin))
        .sort((a, b) => a.ts - b.ts);
      return sendJson(res, 200, { messages: list });
    }
    if (pathname.startsWith('/api/group/history') && req.method === 'GET') {
      const gid = url.searchParams.get('gid') || '';
      const list = db.messages
        .filter(m => m.groupId === gid)
        .sort((a, b) => a.ts - b.ts);
      return sendJson(res, 200, { messages: list });
    }

    // ---------------- 发送消息（落库 + 广播 + 失败钩子） ----------------
    if ((pathname === '/api/send' || pathname === '/api/group/send') && req.method === 'POST') {
      const b = await readBody(req);
      const from = getPin(req) || '';
      const text = b.text || '';
      // 测试钩子：发送文本 __fail__ 模拟服务端失败，驱动客户端发送失败清理路径
      if (text === '__fail__') {
        console.log('[SEND] simulated failure for', from);
        return sendJson(res, 500, { error: 'simulated_failure' });
      }
      const id = 'm' + Date.now() + '_' + (msgSeq++);
      const msg = {
        id,
        from,
        to: (b.to || '').toUpperCase(),
        groupId: b.groupId || '',
        text,
        ts: Date.now(),
        enc: !!b.enc,
        ttl: Number(b.ttl) || 0,
        kind: 'text'
      };
      db.messages.push(msg);
      save();
      const n = broadcast('message', msg, from); // 跳过发送方自身的 SSE 客户端，避免 UI 重复气泡
      console.log('[SEND] from=' + from + ' to=' + msg.to + ' id=' + id + ' -> pushed to ' + n + ' client(s)');
      return sendJson(res, 200, { message: msg });
    }

    // ---------------- 已读回执（广播 receipt 给对端） ----------------
    if (pathname === '/api/read' && req.method === 'POST') {
      const b = await readBody(req);
      const payload = {
        type: 'read',
        messageId: b.messageId || '',
        to: (b.to || '').toUpperCase(),
        groupId: b.groupId || ''
      };
      const n = broadcast('receipt', payload);
      console.log('[READ] messageId=' + payload.messageId + ' to=' + payload.to + ' groupId=' + payload.groupId + ' -> pushed to ' + n + ' client(s)');
      return sendJson(res, 200, { ok: true, notified: n });
    }

    if (pathname === '/api/stream' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' });
      res.write('retry: 5000\n\n');
      res.write(': connected\n\n');
      const client = { res, pin: getPin(req) || 'unknown' };
      sseClients.push(client);
      console.log('[SSE] client connected, total =', sseClients.length);
      const t = setInterval(() => { try { res.write(': ping\n\n'); } catch (e) {} }, 15000);
      req.on('close', () => {
        clearInterval(t);
        const i = sseClients.indexOf(client);
        if (i >= 0) sseClients.splice(i, 1);
        console.log('[SSE] client closed, total =', sseClients.length);
      });
      return;
    }

    // 截屏告警：本机截屏 -> 推送 screenshot_alert 给会话对端（mock 广播全部连接便于自测）
    if (pathname === '/api/screenshot/notify' && req.method === 'POST') {
      const b = await readBody(req);
      const from = getPin(req) || b.pin || 'UNKNOWN';
      const payload = {
        from: from,
        conv: b.conv || '',
        isGroup: !!b.isGroup,
        ts: b.ts || Date.now()
      };
      const n = broadcast('screenshot_alert', payload);
      console.log('[SCREENSHOT] from=' + from + ' conv=' + payload.conv + ' -> pushed to ' + n + ' client(s)');
      return sendJson(res, 200, { ok: true, notified: n });
    }

    return sendJson(res, 404, { error: 'not_found', path: pathname });
  } catch (e) {
    return sendJson(res, 500, { error: String(e) });
  }
});

server.listen(PORT, '0.0.0.0', () => console.log('MBBM mock server on http://0.0.0.0:' + PORT));
