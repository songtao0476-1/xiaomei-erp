#!/usr/bin/env node
/**
 * CDP 商店详情页验收（调用站点自带 openDetail 打开目标应用）
 * 用法: node cdp_detail_shot.mjs <cdpBase> <outDir> <appName>
 */
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.argv[2] || 'http://127.0.0.1:9333';
const OUT = process.argv[3] || '/tmp/cft/store';
const APP = process.argv[4] || '小莓ERP系统';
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
await S('Page.enable'); await S('Runtime.enable'); await S('Network.enable');
await S('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1400, deviceScaleFactor: 2, mobile: false });
await S('Page.navigate', { url: 'https://store.mbbm.asia/' });
await sleep(16000);

// 诊断：等页面数据就绪
const diag = await S('Runtime.evaluate', {
  returnByValue: true,
  expression: `(() => ({
    ready: document.readyState,
    groups: (typeof APP_GROUPS !== 'undefined' && APP_GROUPS) ? APP_GROUPS.length : -1,
    grid: document.querySelectorAll('#grid').length,
    gridCard: document.querySelectorAll('#grid .card').length,
    anyCard: document.querySelectorAll('.card').length,
    txt: (document.body.innerText||'').slice(0,120),
  }))()`,
});
console.log('DIAG', JSON.stringify(diag.result.value));

const open = await S('Runtime.evaluate', {
  returnByValue: true,
  expression: `(() => {
    const NAME = ${JSON.stringify(APP)};
    const names = (typeof APP_GROUPS !== 'undefined' && APP_GROUPS) ? APP_GROUPS.map(g => g.name) : null;
    // 走真实用户路径：点列表卡片
    const cards = [...document.querySelectorAll('#grid .card')];
    const hit = cards.filter(c => (c.innerText||'').includes(NAME));
    if (!hit.length) return JSON.stringify({ step:'no-card', cardCount: cards.length, names: names ? names.filter(n=>/ERP|erp/.test(n)) : null });
    hit[0].click();
    return JSON.stringify({ step:'card-click', cards: hit.length, names: names ? names.filter(n=>/ERP|erp/.test(n)) : null });
  })()`,
});
await sleep(4000);

const probe = `(() => {
  const mask = document.getElementById('detailmask');
  const body = document.getElementById('detailBody');
  const shots = [...document.querySelectorAll('.shot-gallery img.shot')];
  return {
    maskShown: !!(mask && mask.classList.contains('show')),
    galleryDiv: !!document.querySelector('.shot-gallery'),
    shotCount: shots.length,
    shotsLoaded: shots.filter(i => i.naturalWidth > 0).length,
    shots: shots.map(i => ({ src: (i.currentSrc||i.src||'').slice(0,110), nw: i.naturalWidth, nh: i.naturalHeight, w: i.offsetWidth, h: i.offsetHeight })),
    bodyText: body ? (body.innerText||'').slice(0, 700) : '',
    hasZoom: typeof bindShotZoom === 'function',
    docH: document.documentElement.scrollHeight,
  };
})()`;

// 滚动弹窗让所有 lazy 图加载
await S('Runtime.evaluate', { expression: `(function(){var b=document.getElementById('detailBody'); if(b) b.scrollTop = b.scrollHeight; return 1})()`, returnByValue: true });
await sleep(2500);
await S('Runtime.evaluate', { expression: `(function(){var b=document.getElementById('detailBody'); if(b) b.scrollTop = 0; return 1})()`, returnByValue: true });
await sleep(1500);

const r = await S('Runtime.evaluate', { expression: probe, returnByValue: true });
const data = r.result.value;

// 单独截弹窗区域
const shot = await S('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
fs.writeFileSync(path.join(OUT, 'STORE_详情页.png'), Buffer.from(shot.data, 'base64'));

const bad = events.filter(e => e.method === 'Network.responseReceived')
  .map(e => e.params.response).filter(x => x.status >= 400)
  .map(x => x.status + ' ' + decodeURIComponent(x.url).slice(0, 100)).slice(0, 10);
const errs = events.filter(e => e.method === 'Runtime.exceptionThrown')
  .map(e => e.params.exceptionDetails.text).slice(0, 5);

console.log(JSON.stringify({ open: open.result.value, ...data, badResources: bad, jsErrors: errs }, null, 2));
ws.close();
