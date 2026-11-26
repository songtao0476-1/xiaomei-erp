// 用 CDP 直连无头浏览器验收网页端：注入 localStorage 令牌免密登录后截图。
// 依赖 Node 22 原生 fetch + WebSocket，无需安装任何 npm 包。
// 用法：ERP_TOKEN=xxx node cdp_shot.mjs <cdpBase> <outDir>
import { writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const CDP = process.argv[2] || 'http://127.0.0.1:9333';
const OUT = process.argv[3] || '/tmp/cft/shots';
const TOKEN = process.env.ERP_TOKEN || '';
const URL_APP = 'https://erp.mbbm.asia/';

const ver = await (await fetch(CDP + '/json/version')).json();
console.log('浏览器:', ver.Browser);

const ws = new WebSocket(ver.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

let seq = 0;
const pending = new Map();
ws.onmessage = ev => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    const { res, rej } = pending.get(m.id);
    pending.delete(m.id);
    m.error ? rej(new Error('CDP ' + JSON.stringify(m.error))) : res(m.result);
  }
};
function send(method, params = {}, sessionId) {
  const id = ++seq;
  return new Promise((res, rej) => {
    pending.set(id, { res, rej });
    ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error('timeout ' + method)); } }, 60000);
  });
}

const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
const S = (m, p) => send(m, p, sessionId);
await S('Page.enable');
await S('Runtime.enable');

async function gotoSettle(url, waitMs) {
  await S('Page.navigate', { url });
  await sleep(waitMs);
}
async function evalJs(expr) {
  const r = await S('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error('JS: ' + JSON.stringify(r.exceptionDetails).slice(0, 300));
  return r.result?.value;
}
async function shot(name, w, h) {
  await S('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: w < 700 });
  await sleep(2500);
  const { data } = await S('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  writeFileSync(`${OUT}/${name}.png`, Buffer.from(data, 'base64'));
  console.log('  📸', name, `${w}x${h}`);
}

// 1) 先落到目标 origin，才能写 localStorage
await gotoSettle(URL_APP, 9000);
console.log('初始标题:', await evalJs('document.title'));

// 2) 注入令牌 → 免密进入
await evalJs(`localStorage.setItem('erp_token', ${JSON.stringify(TOKEN)});`);
console.log('令牌已注入，长度:', TOKEN.length);

// 3) 重新加载 → 应用带登录态启动
await gotoSettle(URL_APP, 18000);
console.log('登录后标题:', await evalJs('document.title'));
console.log('是否已进入应用:', await evalJs(`!!document.querySelector('#content,.main,.app')`));

// 4) 关键：确认待办卡真的渲染出来（不是只看有没有 JS 字符串）
const diag = await evalJs(`(() => {
  const card = document.querySelector('.todo-card');
  const rows = document.querySelectorAll('.todo-row');
  return JSON.stringify({
    hasTodoCard: !!card,
    cardText: card ? card.innerText.replace(/\\s+/g,' ').slice(0,220) : null,
    todoRowCount: rows.length,
    todoBadge: (window.state && state.todoBadge) || null,
    todoKinds: (window.state && state.todoData && state.todoData.kinds) || null,
    bodyLen: document.body.innerText.length
  });
})()`);
console.log('待办卡诊断:', diag);

await shot('W2_网页端_工作台_桌面', 1440, 1500);

// 5) 打开待办抽屉
await evalJs(`typeof showTodos==='function' && showTodos();`);
await sleep(2500);
await shot('W3_网页端_待办抽屉', 1440, 1200);

// 6) 移动端视图
await shot('W4_网页端_工作台_移动', 414, 1400);

ws.close();
console.log('完成');
process.exit(0);
