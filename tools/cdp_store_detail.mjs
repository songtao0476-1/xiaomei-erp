#!/usr/bin/env node
/**
 * CDP 商店详情页验收器（零依赖）
 * 用法: node cdp_store_detail.mjs <cdpBase> <outDir> <keyword>
 * 断言：进入目标应用详情页 → 截图画廊 <img> 的 naturalWidth>0（真图，不是坏图标）
 */
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.argv[2] || 'http://127.0.0.1:9333';
const OUT = process.argv[3] || '/tmp/cft/store';
const KW = process.argv[4] || 'ERP';
const URL0 = process.argv[5] || 'https://store.mbbm.asia/';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

const ver = await (await fetch(`${BASE}/json/version`)).json();
const ws = new WebSocket(ver.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
const events = [];
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    const { resolve, reject } = pending.get(m.id);
    pending.delete(m.id);
    m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
  } else if (m.method) events.push(m);
});
await new Promise((r) => ws.addEventListener('open', r));

const send = (method, params = {}, sessionId) =>
  new Promise((resolve, reject) => {
    const mid = ++id;
    pending.set(mid, { resolve, reject });
    ws.send(JSON.stringify({ id: mid, method, params, ...(sessionId ? { sessionId } : {}) }));
    setTimeout(() => { if (pending.has(mid)) { pending.delete(mid); reject(new Error('timeout ' + method)); } }, 60000);
  });

const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
const S = (m, p) => send(m, p, sessionId);
await S('Page.enable');
await S('Runtime.enable');
await S('Network.enable');
await S('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1400, deviceScaleFactor: 2, mobile: false });
await S('Page.navigate', { url: URL0 });
await sleep(8000);

// 1) 找到目标卡片并点击
const clickRes = await S('Runtime.evaluate', {
  returnByValue: true,
  expression: `(() => {
    const kw = ${JSON.stringify(KW)};
    // 优先点带"查看详情"的按钮，退化为含关键字的可点击卡片
    const btns = [...document.querySelectorAll('button,a,[role=button],div')]
      .filter(e => /查看详情|详情/.test(e.innerText||'') && (e.innerText||'').length < 40 && e.offsetWidth);
    const cards = [...document.querySelectorAll('*')].filter(e => {
      const t = e.innerText||''; return t.includes(kw) && t.length < 500 && e.children.length <= 8;
    });
    // 从卡片向上找可点击祖先
    let target = null;
    const card = cards[cards.length-1];
    if (card) { let p = card; for (let i=0;i<6 && p;i++){ if (p.onclick || p.getAttribute('onclick')) { target = p; break; } p = p.parentElement; } }
    if (target) { target.click(); return 'card-click'; }
    if (btns.length) { btns[0].click(); return 'btn-click'; }
    return 'none';
  })()`,
});
await sleep(4000);

// 若是"今日推荐"按钮，需再定位目标卡片
const probe = `(() => {
  const kw = ${JSON.stringify(KW)};
  const txt = document.body.innerText || '';
  const imgs = [...document.querySelectorAll('img')].map(i => ({
    src: (i.currentSrc||i.src||'').slice(0,120), nw: i.naturalWidth, nh: i.naturalHeight,
    w: i.offsetWidth, h: i.offsetHeight, alt: i.alt||''
  }));
  const gallery = imgs.filter(i => i.nw > 0 && i.w > 80 && i.h > 80 && !/^data:/.test(i.src));
  return {
    hasKw: txt.includes(kw),
    kwIdx: txt.indexOf(kw),
    nearKw: (()=>{const i=txt.indexOf(kw); return i<0?'':txt.slice(Math.max(0,i-40), i+400);})(),
    bigImgs: gallery.length,
    imgs: gallery.slice(0, 12),
    allLoaded: imgs.filter(i=>i.nw>0).length,
    allTotal: imgs.length,
    broken: imgs.filter(i=>i.nw===0 && i.src).slice(0,8),
    hasChangelog: /更新日志|新增待办中心/.test(txt),
    changelogSnippet: (()=>{const i=txt.indexOf('新增待办中心'); return i<0?'':txt.slice(i, i+200);})(),
    docH: document.documentElement.scrollHeight,
  };
})()`;

let data = null;
for (const y of [0, 700, 1400, 2200, 3000]) {
  await S('Runtime.evaluate', { expression: `window.scrollTo(0,${y});1`, returnByValue: true });
  await sleep(1600);
  const r = await S('Runtime.evaluate', { expression: probe, returnByValue: true });
  data = r.result.value;
  if (data.allLoaded > (data.broken?.length || 0)) break;
}

const shot = await S('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
const f = path.join(OUT, 'STORE_详情页.png');
fs.writeFileSync(f, Buffer.from(shot.data, 'base64'));

const bad = events.filter(e => e.method === 'Network.responseReceived')
  .map(e => e.params.response).filter(r => r.status >= 400)
  .map(r => r.status + ' ' + r.url.slice(0, 90)).slice(0, 10);
const errs = events.filter(e => e.method === 'Runtime.exceptionThrown')
  .map(e => e.params.exceptionDetails.text).slice(0, 5);

console.log(JSON.stringify({ click: clickRes.result.value, ...data, badResources: bad, jsErrors: errs, screenshot: f }, null, 2));
ws.close();
