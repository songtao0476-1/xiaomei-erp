#!/usr/bin/env node
/** 调试：商店首页渲染诊断 */
import fs from 'node:fs';
const BASE = process.argv[2] || 'http://127.0.0.1:9333';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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
  setTimeout(() => { if (pending.has(mid)) { pending.delete(mid); reject(new Error('timeout ' + method)); } }, 60000);
});
const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
const S = (m, p) => send(m, p, sessionId);
await S('Page.enable'); await S('Runtime.enable'); await S('Network.enable');
await S('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1600, deviceScaleFactor: 1, mobile: false });
await S('Page.navigate', { url: 'https://store.mbbm.asia/' });
await sleep(10000);
const r = (await S('Runtime.evaluate', {
  returnByValue: true, expression: `(()=>({
    title: document.title,
    url: location.href,
    bodyTextLen: (document.body.innerText||'').length,
    bodyHead: (document.body.innerText||'').slice(0,400),
    cards: document.querySelectorAll('.card').length,
    acards: document.querySelectorAll('.acard').length,
    dataName: document.querySelectorAll('[data-name]').length,
    allImgs: document.querySelectorAll('img').length,
    state: typeof STATE!=='undefined' ? String(STATE).slice(0,100) : 'no-STATE',
    appsLen: (typeof APPS!=='undefined' && APPS) ? APPS.length : 'no-APPS',
    storeApi: typeof STORE_API!=='undefined' ? STORE_API : 'n/a',
  }))()`,
})).result.value;
// 页面内自己拉 apps.json
const f = (await S('Runtime.evaluate', {
  returnByValue: true, awaitPromise: true,
  expression: `(async()=>{ try{ const r=await fetch('/apps.json?_='+Date.now()); const j=await r.json(); return {code:r.status, count:j.count, names:(j.apps||[]).map(a=>a.name).slice(0,5)}; }catch(e){ return {err:String(e)}; } })()`,
})).result.value;
const net = events.filter(e => e.method === 'Network.responseReceived')
  .map(e => ({ s: e.params.response.status, u: e.params.response.url }))
  .filter(x => /apps\.json|api|\.js|\.css/.test(x.u)).slice(-15);
const errs = events.filter(e => e.method === 'Runtime.exceptionThrown').map(e => e.params.exceptionDetails.text).slice(0, 8);
console.log(JSON.stringify({ page: r, fetchInPage: f, net, errs }, null, 2));
ws.close();
