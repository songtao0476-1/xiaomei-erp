#!/usr/bin/env node
/**
 * CDP 商店页验收器（零依赖，Node 22 自带 WebSocket/fetch）
 * 用法: node cdp_store_check.mjs <cdpBase> <outDir> [keyword] [width] [height]
 *
 * 断言要点（不只是"页面打开成功"）：
 *   - 目标应用的卡片是否真的渲染（文本匹配）
 *   - 卡片内 <img> 的 naturalWidth > 0（截图真的加载出来了，而不是坏图标）
 *   - 无控制台报错 / 无 4xx-5xx 资源
 */
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.argv[2] || 'http://127.0.0.1:9333';
const OUT = process.argv[3] || '/tmp/cft/shots';
const KW = process.argv[4] || 'ERP';
const W = parseInt(process.argv[5] || '1440', 10);
const H = parseInt(process.argv[6] || '1000', 10);
const TARGET = process.argv[7] || 'https://store.mbbm.asia/';

fs.mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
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
    } else if (m.method) {
      events.push(m);
    }
  });
  await new Promise((r) => ws.addEventListener('open', r));

  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const mid = ++id;
      pending.set(mid, { resolve, reject });
      ws.send(JSON.stringify({ id: mid, method, params, ...(sessionId ? { sessionId } : {}) }));
      setTimeout(() => {
        if (pending.has(mid)) { pending.delete(mid); reject(new Error('timeout ' + method)); }
      }, 60000);
    });

  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const S = (m, p) => send(m, p, sessionId);

  await S('Page.enable');
  await S('Runtime.enable');
  await S('Network.enable');
  await S('Emulation.setDeviceMetricsOverride', {
    width: W, height: H, deviceScaleFactor: 2, mobile: false,
  });

  await S('Page.navigate', { url: TARGET });
  await sleep(9000);

  // --- 让目标卡片进入视口，触发懒加载 ---
  const scroll = async (y) => {
    await S('Runtime.evaluate', { expression: `window.scrollTo(0, ${y}); 1`, returnByValue: true });
    await sleep(1500);
  };

  const probe = `(() => {
    const kw = ${JSON.stringify(KW)};
    const txt = document.body.innerText || '';
    const all = [...document.querySelectorAll('*')].filter(e => {
      const t = (e.innerText || '');
      return t.includes(kw) && t.length < 600 && e.children.length <= 8;
    });
    const card = all[all.length - 1] || null;
    const imgs = [...document.querySelectorAll('img')].map(i => ({
      src: i.currentSrc || i.src,
      nw: i.naturalWidth, nh: i.naturalHeight,
      visible: !!(i.offsetWidth || i.offsetHeight),
      alt: i.alt || '',
    }));
    return {
      title: document.title,
      hasKw: txt.includes(kw),
      kwContext: (() => { const i = txt.indexOf(kw); return i < 0 ? '' : txt.slice(Math.max(0, i - 60), i + 160); })(),
      cardText: card ? (card.innerText || '').slice(0, 400) : '',
      imgTotal: imgs.length,
      imgLoaded: imgs.filter(i => i.nw > 0).length,
      imgBroken: imgs.filter(i => i.nw === 0).slice(0, 8),
      shotImgs: imgs.filter(i => /shot|\.jpg|\.png/i.test(i.src)).slice(0, 14),
      docH: document.documentElement.scrollHeight,
    };
  })()`;

  let data = null;
  for (const y of [0, 600, 1200, 2000, 3000, 4200]) {
    await scroll(y);
    const r = await S('Runtime.evaluate', { expression: probe, returnByValue: true });
    data = r.result.value;
    if (data.hasKw && data.shotImgs.some((i) => i.nw > 0)) break;
  }

  const shot = await S('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  const f = path.join(OUT, 'STORE_商店页.png');
  fs.writeFileSync(f, Buffer.from(shot.data, 'base64'));

  // 失败资源
  const bad = events
    .filter((e) => e.method === 'Network.responseReceived')
    .map((e) => e.params.response)
    .filter((r) => r.status >= 400)
    .map((r) => r.status + ' ' + r.url)
    .slice(0, 10);

  const errs = events
    .filter((e) => e.method === 'Runtime.exceptionThrown')
    .map((e) => e.params.exceptionDetails.text)
    .slice(0, 5);

  console.log(JSON.stringify({ ...data, badResources: bad, jsErrors: errs, screenshot: f }, null, 2));
  ws.close();
}

main().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
