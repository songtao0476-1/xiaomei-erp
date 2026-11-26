// v3.37 标签版式效果图生成器：
// 用 jsdom 加载真实 web/index.html，调用页面真实的 labelSVG()（矢量 mm 精确版式），
// 把输出 SVG 落盘，再由 rsvg-convert 栅格化为 PNG。
//
// 关键点：页面里的 qrDataURL / renderBarcodeDataURL 依赖 <canvas>.toDataURL，
// jsdom 无 canvas（本机无 canvas 原生模块），故在脚本内用「纯 JS 位图 + node zlib」
// 重新实现这两个函数（算法来自页面自带的 code128Modules 与 web/qrcode.js），
// 保证效果图里的二维码/条码是**真码**而不是占位方块。
//
// 用法：NODE_PATH=<ws>/node_modules node tools/gen_v337_shots.mjs
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { JSDOM, VirtualConsole } = require('jsdom');

/* 注意：import.meta.url 里的非 ASCII 是百分号编码的，必须 fileURLToPath 解码，
   否则中文路径会被当成字面量 %E6%9D%BE... 而 ENOENT */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HTML = path.join(ROOT, 'web/index.html');
const OUT = path.join(ROOT, 'store-shots/v337');
fs.mkdirSync(OUT, { recursive: true });

/* ---------------- 极简 PNG 编码器（8bit 灰度，filter=0） ---------------- */
const CRC = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c; }
  return b => { let c = ~0; for (let i = 0; i < b.length; i++) c = t[(c ^ b[i]) & 255] ^ (c >>> 8); return ~c >>> 0; };
})();
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4); crc.writeUInt32BE(CRC(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}
function pngFrom(isDark, w, h) {
  const raw = Buffer.alloc((w + 1) * h, 0xff);
  for (let y = 0; y < h; y++) {
    raw[y * (w + 1)] = 0;
    for (let x = 0; x < w; x++) raw[y * (w + 1) + 1 + x] = isDark(x, y) ? 0 : 255;
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 0; // 灰度
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}
const du = b => 'data:image/png;base64,' + b.toString('base64');

/* ---------------- 装载页面 ---------------- */
const html = fs.readFileSync(HTML, 'utf-8');
const jserrs = [];
const vc = new VirtualConsole();
vc.on('jsdomError', e => jserrs.push(String(e.message || e).slice(0, 200)));

const dom = new JSDOM(html, {
  runScripts: 'dangerously', url: 'https://erp.mbbm.asia/', pretendToBeVisual: true, virtualConsole: vc,
  beforeParse(w) {
    w.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
    w.scrollTo = () => {};
    w.TextEncoder = TextEncoder;
    w.TextDecoder = TextDecoder;
    w.Response = class { constructor(b, i = {}) { this._b = b; this.status = i.status || 200; this.ok = this.status < 400; this.headers = { get: () => 'application/json' }; } async json() { return JSON.parse(this._b); } async text() { return String(this._b); } };
    w.fetch = async () => new w.Response(JSON.stringify({ value: null, rows: [] }));
    w.localStorage.setItem('erp_token', 'stub-token');
  },
});
const W = dom.window;
await new Promise(r => setTimeout(r, 400));

/* qrcode.js 在页面里是外链 <script src="/qrcode.js">；无服务端，手工注入 */
W.eval(fs.readFileSync(path.join(ROOT, 'web/qrcode.js'), 'utf-8'));

/* ---------------- 真码：替换 canvas 版编码器 ---------------- */
/* ⚠ 单位陷阱：mods 里存的是**模块数**，而 px 是像素 —— 必须 `px += m * mw`。
   漏乘 mw 会把整条码压缩到最左侧 1/total 宽度（本脚本曾踩到，
   表现为「条码明明生成了，渲染出来只占左边一小截」）。 */
W.renderBarcodeDataURL = function (text, opt) {
  const mods = W.code128Modules(text);
  if (!mods) return '';
  opt = opt || {};
  const mw = Math.max(1, opt.modulePx || 3), quiet = opt.quiet != null ? opt.quiet : 10, H = opt.height || 60;
  const total = mods.reduce((a, b) => a + b, 0);
  const w = (total + quiet * 2) * mw;
  return du(pngFrom((x) => {
    if (x < quiet * mw || x >= (quiet + total) * mw) return false;
    let px = quiet * mw, on = true;
    for (const m of mods) { if (x < px + m * mw) return on; px += m * mw; on = !on; }
    return false;
  }, w, H));
};
W.qrDataURL = function (text, opt) {
  if (!text) return '';
  opt = opt || {};
  try {
    const qr = W.qrcode(0, 'M');
    qr.addData(String(text));
    qr.make();
    const n = qr.getModuleCount();
    const cell = opt.cellSize || 3, margin = opt.margin == null ? 4 : opt.margin;
    const size = n * cell + margin * 2;
    return du(pngFrom((x, y) => {
      const cx = Math.floor(x / cell) - margin, cy = Math.floor(y / cell) - margin;
      if (cx < 0 || cy < 0 || cx >= n || cy >= n) return false;
      return qr.isDark(cy, cx);
    }, size, size));
  } catch (e) { jserrs.push('qr: ' + e.message); return ''; }
};
/* 自检：真码必须能编出来 */
console.log('[selfcheck] barcode=', W.renderBarcodeDataURL('6971234567890', { modulePx: 2, height: 40 }).length);
console.log('[selfcheck] qr=', W.qrDataURL('WX-2024-0187', { cellSize: 4, margin: 2 }).length);

/* 自检：条码**内容**必须铺满位图宽度（上面那个单位 bug 只能靠像素级自检抓到） */
(function selfcheckBarcodeSpan() {
  const txt = 'WX-2024-0187';
  const mw = 3, quiet = 10, H = 57;
  const mods = W.code128Modules(txt);
  const total = mods.reduce((a, b) => a + b, 0);
  const buf = Buffer.from(W.renderBarcodeDataURL(txt, { height: H, modulePx: mw, quiet }).split(',')[1], 'base64');
  const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20);
  const parts = [];
  for (let i = 8; i < buf.length;) {
    const ln = buf.readUInt32BE(i);
    if (buf.toString('ascii', i + 4, i + 8) === 'IDAT') parts.push(buf.subarray(i + 8, i + 8 + ln));
    i += 12 + ln;
  }
  const raw = zlib.inflateSync(Buffer.concat(parts));
  const row = raw.subarray(Math.floor(h / 2) * (w + 1) + 1, Math.floor(h / 2) * (w + 1) + 1 + w);
  let a = -1, b2 = -1;
  for (let x = 0; x < w; x++) if (row[x] < 128) { if (a < 0) a = x; b2 = x; }
  const wantA = quiet * mw, wantB = (quiet + total) * mw - 1;
  console.log(`[selfcheck] 条码位图 ${w}×${h}  内容 x=${a}..${b2}  期望≈${wantA}..${wantB}`);
  if (Math.abs(a - wantA) > mw * 2 || Math.abs(b2 - wantB) > mw * 4) {
    throw new Error(`条码内容未铺满位图宽度（模块→像素换算有误）：实测 ${a}..${b2}`);
  }
})();

/* ---------------- 注入 Logo（真机走 /api/image/<key>；此处直接喂 dataURL） ---------------- */
const logoBuf = fs.readFileSync(path.join(ROOT, 'tools/assets/logo_demo.png'));
const logoDU = du(logoBuf);
/* 宽高比直接从 PNG 的 IHDR 读（偏移 16=宽 / 20=高），换素材不用改常量 */
const AR = logoBuf.readUInt32BE(16) / logoBuf.readUInt32BE(20);
console.log(`[logo] ${logoBuf.readUInt32BE(16)}x${logoBuf.readUInt32BE(20)}  AR=${AR.toFixed(3)}`);
W.eval(`OUT_CFG.brand_text="宏远机械配件";OUT_CFG.brand_slogan="工程机械配件 · 一站式供应";OUT_CFG.logo_on=1;OUT_CFG.logo_key="demo";OUT_CFG.logo_mono=0;OUT_CFG.head_rule=1;`);
W.eval(`_logoDU=${JSON.stringify(logoDU)};_logoAR=${AR};`);

/* ---------------- 出图任务 ---------------- */
const PROD_FIELDS = { code: 1, name: 1, model: 1, sku: 1, barcode: 1, qr: 1, price: 1, unit: 1, qty: 1 };
const RACK_FIELDS = { code: 1, alias: 1, name: 1, sku: 1, qty: 1, barcode: 1, qr: 1, wh: 1 };

const JOBS = [
  { tag: 'A-大尺寸-150x100', kind: 'product', size: '150x100', orient: 'p', px: 10, note: '热敏主力大档 · 海报式版式' },
  { tag: 'B-大尺寸-120x80', kind: 'product', size: '120x80', orient: 'p', px: 12, note: '大面单 · Logo 抬头舒展' },
  { tag: 'C-大尺寸-90x60', kind: 'product', size: '90x60', orient: 'p', px: 14, note: '货位牌 / 面单常用档' },
  { tag: 'D-方版-100x100', kind: 'product', size: '100x100', orient: 'p', px: 12, note: '二维码 + 条码 + 价格全上' },
  { tag: 'E-中标签-60x40', kind: 'product', size: '60x40', orient: 'p', px: 18, note: '对照：中档双列 · 抬头收窄' },
  { tag: 'F-小标签-40x30', kind: 'product', size: '40x30', orient: 'p', px: 22, note: '对照：极简档 · 无抬头' },
  { tag: 'G-货位标签-100x80', kind: 'rack', size: '100x80', orient: 'p', px: 12, note: '货位牌 · 仓储远距可读' },
  { tag: 'H-货位标签-90x60', kind: 'rack', size: '90x60', orient: 'p', px: 14, note: '货位牌 · 标准档' },
];

const manifest = [];
for (const j of JOBS) {
  const fields = j.kind === 'rack' ? RACK_FIELDS : PROD_FIELDS;
  W.localStorage.setItem('erpLabelOpt_' + j.kind,
    JSON.stringify({ size: j.size, orient: j.orient, cw: 0, ch: 0, auto: 1, fields }));
  const o = W.labelOpt(j.kind);
  const dim = W.labelDims(o);
  const row = W.outSampleRow(j.kind);
  const svg = W.labelSVG(j.kind, row, o, j.px);
  const file = path.join(OUT, j.tag + '.svg');
  fs.writeFileSync(file, svg, 'utf-8');
  const stripped = svg.replace(/data:image\/png;base64,[A-Za-z0-9+/=]+/g, 'data:image/png;base64,<..>');
  const nImg = (svg.match(/<image/g) || []).length;
  const nText = (svg.match(/<text/g) || []).length;
  manifest.push({ ...j, mm: dim.w + 'x' + dim.h, pxw: Math.round(dim.w * j.px), pxh: Math.round(dim.h * j.px), nImg, nText });
  console.log(`  ${j.tag}  ${dim.w}×${dim.h}mm  ->  ${Math.round(dim.w * j.px)}×${Math.round(dim.h * j.px)}px  image=${nImg} text=${nText}  ${(stripped.length / 1024).toFixed(1)}KB`);
}

fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify({ jobs: manifest, jserrs }, null, 2));
console.log('JS ERRORS:', jserrs.length ? jserrs.slice(0, 5) : '(none)');
try { W.close(); } catch (e) {}
process.exit(0);
