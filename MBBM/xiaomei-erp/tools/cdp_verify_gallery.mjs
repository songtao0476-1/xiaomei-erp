#!/usr/bin/env node
/**
 * MBBM 商店详情页「📸 应用截图」画廊端到端验收器（零依赖 CDP）
 * 用法: node cdp_verify_gallery.mjs [cdpBase] [outDir] [appName] [expect]
 *
 * 通道 A（首选，真端到端）：等页面自行 fetch apps.json 并 renderAll()
 *   → 点开详情 → 数画廊 <img src*=/shot/> 的 naturalWidth 与 HTTP 码
 * 通道 B（兜底，确定性）：Node 侧取 apps.json 注入页面后再走同上断言
 *   （网络 stall 时仍能证明「渲染逻辑+画廊消费 g.screenshots」正确）
 *
 * 判定：loadedCount >= expect 且 http200Count >= expect → PASS
 */
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.argv[2] || 'http://127.0.0.1:9333';
const OUT = process.argv[3] || '/tmp/cft/store';
const APP = process.argv[4] || '小莓ERP系统';
const EXPECT = Number(process.argv[5] || 7);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

/* ---------- CDP 连接 ---------- */
const ver = await (await fetch(`${BASE}/json/version`)).json();
const ws = new WebSocket(ver.webSocketDebuggerUrl);
let id = 0; const pending = new Map(); const events = [];
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); }
  else if (m.method) events.push(m);
});
await new Promise((r) => ws.addEventListener('open', r));
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const mid = ++id; pending.set(mid, { resolve, reject });
  ws.send(JSON.stringify({ id: mid, method, params, ...(sessionId ? { sessionId } : {}) }));
  setTimeout(() => { if (pending.has(mid)) { pending.delete(mid); reject(new Error('timeout ' + method)); } }, 90000);
});
const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
const S = (m, p) => send(m, p, sessionId);
const ev = async (expr, awaitPromise = false) =>
  (await S('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise })).result.value;

await S('Page.enable'); await S('Runtime.enable'); await S('Network.enable');
await S('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1600, deviceScaleFactor: 2, mobile: false });
const t0 = Date.now();
await S('Page.navigate', { url: 'https://store.mbbm.asia/?_=' + Date.now() });

/* ---------- 通道 A：等真实渲染 ---------- */
let channel = 'A', waited = 0, cardCount = 0;
for (let i = 0; i < 24; i++) {           // 最多 24×3s = 72s
  await sleep(3000); waited = Date.now() - t0;
  cardCount = await ev(`document.querySelectorAll('[data-name]').length`);
  if (cardCount > 0) break;
}
if (cardCount === 0) {
  /* ---------- 通道 B：注入数据（Node 侧取数，绕开页面 fetch 卡顿） ---------- */
  channel = 'B';
  const raw = await (await fetch('https://dl.mbbm.asia/apps.json?_=' + Date.now())).json();
  const apps = raw.apps || [];
  console.log(`[通道A失败] ${waited}ms 内未渲染，改用注入通道（apps.json 取到 ${apps.length} 项）`);
  await ev(`window.__INJ = ${JSON.stringify(apps)}; 1`);
  const inj = await ev(`(()=>{ try{
      ALL_APPS = dedupeLatestByName(window.__INJ).concat([WEB_APP]);
      APP_GROUPS = groupApps(ALL_APPS);
      renderAll();
      return 'ok:'+APP_GROUPS.length;
    }catch(e){ return 'ERR:'+e.message+' | '+String(e.stack).split('\\n')[1]; } })()`);
  console.log('  注入结果:', inj);
  await sleep(2500);
  cardCount = await ev(`document.querySelectorAll('[data-name]').length`);
}

const listInfo = await ev(`(()=>{const t=document.body.innerText||'';
  return {hasApp:t.includes(${JSON.stringify(APP)}), cards:document.querySelectorAll('[data-name]').length,
          scanline:(document.getElementById('scanline')||{}).textContent||''};})()`);

/* ---------- 进入详情 ---------- */
const openRes = await ev(`(()=>{ try{ if(typeof openDetail!=='function') return 'no-openDetail';
   openDetail(${JSON.stringify(APP)}); return 'called'; }catch(e){ return 'ERR:'+e.message; } })()`);
await sleep(4500);

/* ---------- 画廊断言 ---------- */
const probe = `(async ()=>{
  const app = ${JSON.stringify(APP)};
  const txt = document.body.innerText||'';
  const shotImgs = [...document.querySelectorAll('img')].filter(i=>/\\/shot\\//.test(i.currentSrc||i.src||''));
  const out = [];
  for(const i of shotImgs){
    const u = i.currentSrc||i.src||''; let code=0;
    try{ const r = await fetch(u); code=r.status; }catch(e){ code=-1; }
    out.push({f:u.split('/').pop().slice(0,48), nw:i.naturalWidth, nh:i.naturalHeight, w:i.offsetWidth, h:i.offsetHeight, code});
  }
  const vis = e => !!(e && e.offsetParent !== null);
  const t = [...document.querySelectorAll('*')].filter(e=>!e.children.length && /^📸?\\s*应用截图$|应用截图/.test((e.textContent||'').trim()) && e.textContent.trim().length<12);
  return { detailOpen: txt.includes(app) || !!document.querySelector('#detail'),
    galleryTitleVisible: t.some(vis), galleryTitleText: t.length? t[0].textContent.trim():'',
    shotImgCount: shotImgs.length, loadedCount: out.filter(d=>d.nw>0).length,
    http200Count: out.filter(d=>d.code===200).length, imgs: out };
})()`;
const data = await ev(probe, true);

/* ---------- 截图（滚到画廊位置） ---------- */
await ev(`(()=>{const i=[...document.querySelectorAll('img')].find(x=>/\\/shot\\//.test(x.currentSrc||x.src||''));
  if(i) i.scrollIntoView({block:'center'}); else window.scrollTo(0,600); return 1;})()`);
await sleep(3000);
const shot = await S('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
const sf = path.join(OUT, `GALLERY_${APP}.png`);
fs.writeFileSync(sf, Buffer.from(shot.data, 'base64'));

const bad = events.filter(e => e.method === 'Network.responseReceived').map(e => e.params.response)
  .filter(r => r.status >= 400).map(r => r.status + ' ' + r.url.slice(0, 100)).slice(0, 10);
const errs = events.filter(e => e.method === 'Runtime.exceptionThrown').map(e => e.params.exceptionDetails.text).slice(0, 5);
const pass = data.loadedCount >= EXPECT && data.http200Count >= EXPECT;
console.log(JSON.stringify({
  VERDICT: pass ? 'PASS' : 'FAIL', channel, waitedMs: waited, expect: EXPECT,
  listPage: listInfo, openDetail: openRes, ...data,
  badResources: bad, jsErrors: errs, screenshot: sf,
}, null, 2));
ws.close();
