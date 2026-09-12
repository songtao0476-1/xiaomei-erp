// 物料卡（v3.36）渲染验收：jsdom 真跑 web/index.html，mock 接口，断言 DOM 产出。
// 用法：NODE_PATH=<ws>/node_modules node mc_test.mjs <index.html>
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { JSDOM, VirtualConsole } = require('jsdom');

const HTML = process.argv[2] || 'web/index.html';
const html = fs.readFileSync(HTML, 'utf-8');

// ---- 假数据：A=正常库存（44 件 ≥ 安全 20）；B=低于安全库存（5 件 < 20） ----
const P = (o) => Object.assign({
  id: 7, name: '液压泵总成', material_code: 'WX-2024-0187', sku: 'WX-2024-0187',
  model: 'PC200-8', spec: 'HP-220 · 铸铁', unit: '件', big_unit: '箱', big_ratio: 12,
  cost_price: 860, sale_price: 1280, safety_stock: 20, barcode: '6971234567890',
  category_id: 3, track_batch: 1, shelf_life_days: 730, expire_warn_days: 60,
  note: '用于 PC200-8 / PC210 行走马达液压回路', machine_model_id: 0, image_key: '',
  stock: [
    { warehouse_id: 1, warehouse_name: '渭南主仓', qty: 36 },
    { warehouse_id: 2, warehouse_name: '西安中转仓', qty: 8 },
    { warehouse_id: 3, warehouse_name: '渭南备件库', qty: 0 },
  ],
}, o);
const PRODS = {
  7: P({}),
  8: P({ id: 8, name: '行走马达修理包', material_code: 'WX-2024-0201',
         stock: [{ warehouse_id: 1, warehouse_name: '渭南主仓', qty: 5 }] }),
};
const INTER = {
  item: { unit: '件' }, models: [{ name: 'PC200-8' }, { name: 'PC210' }],
  alternates: [
    { id: 9, name: '液压泵总成（副厂）', material_code: 'WX-2024-0188', sku: 'WX-2024-0188',
      total_qty: 12, sale_price: 980, cost_price: 640, shared_models: [{ name: 'PC200-8' }] },
    { id: 10, name: '液压泵修理包', material_code: 'WX-2024-0190', total_qty: 0,
      sale_price: 160, cost_price: 90, shared_models: [] },
  ],
};

const jserrs = [];
const vc = new VirtualConsole();
vc.on('jsdomError', e => jserrs.push(String(e.message || e).slice(0, 200)));
vc.on('error', (...a) => jserrs.push('console.error: ' + a.join(' ').slice(0, 200)));

const dom = new JSDOM(html, {
  runScripts: 'dangerously', url: 'https://erp.mbbm.asia/', pretendToBeVisual: true,
  virtualConsole: vc,
  beforeParse(w) {
    w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
    w.scrollTo = () => {};
    w.Response = class { constructor(b, i = {}) { this._b = b; this.status = i.status || 200; this.ok = this.status < 400; this.headers = { get: () => 'application/json' }; } async json() { return JSON.parse(this._b); } async text() { return String(this._b); } };
    w.fetch = async (url) => {
      const u = String(url);
      const m = u.match(/\/api\/products\/(\d+)/);
      let data = {};
      if (u.includes('interchangeables')) data = INTER;
      else if (m) data = PRODS[+m[1]] || { error: 'not found' };
      else data = { rows: [] };
      return new w.Response(JSON.stringify(data));
    };
  },
});

const W = dom.window;
await new Promise(r => setTimeout(r, 300));   // 让页面自举脚本跑完

const R = [];
const ok = (name, cond, extra = '') => R.push({ name, pass: !!cond, extra });

ok('页面自举后 openMaterialCard 已定义', typeof W.openMaterialCard === 'function');
ok('printMaterialCard 已定义', typeof W.printMaterialCard === 'function');
ok('物料卡 CSS 类已注入 <style>', /\.mc-kpis\{/.test(W.document.documentElement.innerHTML));
ok('响应式媒体查询已注入', /@media\(max-width:640px\)[\s\S]{0,600}\.mc-kv\{grid-template-columns:1fr 1fr\}/.test(html));

// —— 场景 A：库存充足 ——
try { W.state && (W.state.cache = W.state.cache || {}); } catch (e) {}
try { W.eval("state.token='t';state.wsName='宏远机械配件';state.cache.categories=[{id:3,name:'液压件'}];state.cache.warehouses=[{id:1,name:'渭南主仓'}];state.cache.products=[{id:7,name:'液压泵总成'},{id:8,name:'行走马达修理包'}];"); } catch (e) { ok('注入 state 上下文', false, String(e).slice(0, 120)); }

await W.openMaterialCard(7);
await new Promise(r => setTimeout(r, 260));
const A = W.document.querySelector('#modalBox').innerHTML;

ok('A · 在库合计渲染为 44', /class="v ok">44/.test(A), (A.match(/在库合计[\s\S]{0,120}/) || [''])[0].slice(0, 120));
ok('A · 分仓名称全部渲染', ['渭南主仓', '西安中转仓', '渭南备件库'].every(n => A.includes(n)));
ok('A · 零库存仓库置灰', /<div class="w zero"[^>]*>\s*<span class="n">渭南备件库<\/span>/.test(A));
ok('A · KPI 宫格 4 块', (A.match(/class="mc-kpi"/g) || []).length === 4);
ok('A · 毛利率按毛利率算出 32.8%', A.includes('32.8%'));
ok('A · 多单位换算正确', A.includes('1 箱 = 12 件'));
ok('A · 批次 / 保质期渲染', A.includes('批次管理') && A.includes('730 天') && A.includes('提前 60 天预警'));
ok('A · 库存充足时不出警示条', !A.includes('mc-alert'));
ok('A · 单号/信息网格 12 格', (A.match(/<div class="k">/g) || []).length >= 16);
ok('A · 互换替代件区渲染', A.includes('可互换替代件') && A.includes('液压泵总成（副厂）') && A.includes('在库 12 件'));
ok('A · 缺货替代件标记', /class="q bad">缺货/.test(A));

// —— 主题纯净度：不得再出现旧的硬编码蓝 ——
const OLDBLUE = ['#2f7cf6', '#eaf2ff', '#cfe0ff', '#1d5fd0', '#6aa6ff', '#f0f6ff'];
const hit = OLDBLUE.filter(c => A.toLowerCase().includes(c));
ok('A · 无旧硬编码蓝色（主题自适应）', hit.length === 0, hit.join(','));
ok('A · 无 undefined / NaN / [object Object]', !/undefined|NaN|\[object Object\]/.test(A),
   (A.match(/.{0,40}(undefined|NaN|\[object Object\]).{0,40}/) || [''])[0]);
// 物料卡 CSS 规则区：应全部使用语义变量，除 #fff（描边/文字反白）外不得出现任何硬编码颜色
const cssStart = html.indexOf('.mc-bar{');
const cssEnd = html.indexOf('\n}', html.indexOf('@media(max-width:640px)', cssStart)) + 2;
const mcCss = html.slice(cssStart, cssEnd);
const hexes = [...new Set((mcCss.match(/#[0-9a-fA-F]{3,8}/g) || []).map(x => x.toLowerCase()))].filter(x => x !== '#fff');
const varsUsed = new Set((mcCss.match(/var\(--[a-z0-9-]+\)/g) || []));
ok('A · 物料卡 CSS 全走语义变量（无硬编码色）', hexes.length === 0 && varsUsed.size >= 8,
   'hex=' + hexes.join(',') + ' vars=' + varsUsed.size);
ok('A · 覆盖 8 套主题所需的语义变量', ['var(--red)', 'var(--red-soft)', 'var(--red-line)', 'var(--panel2)', 'var(--line)', 'var(--txt)', 'var(--txt2)', 'var(--txt3)', 'var(--inset)', 'var(--warn)', 'var(--danger)', 'var(--ok)'].every(v => varsUsed.has(v)),
   [...varsUsed].join(' '));
ok('A · 物料卡 HTML 无内联颜色', !/style="[^"]*color:\s*#|style="[^"]*background:\s*#/.test(A));

// —— 场景 B：低于安全库存 ——
await W.openMaterialCard(8);
await new Promise(r => setTimeout(r, 260));
const B = W.document.querySelector('#modalBox').innerHTML;
ok('B · 触发低库存警示条', B.includes('mc-alert') && /低于安全库存/.test(B));
ok('B · 安全库存 KPI 转危险色', /class="v bad">20/.test(B));
ok('B · 在库 5 件', /class="v ok">5<|class="v bad">5</.test(B));

// —— 打印卡 ——
let doc = '';
try { W.eval("buildPrintFrame=function(d){window.__doc=d};barcodeImgHTML=function(){return '<img data-stub=bc>';};qrDataURL=function(){return 'data:image/png;base64,STUB';};"); } catch (e) { ok('打印卡桩注入', false, String(e).slice(0, 140)); }
await W.printMaterialCard(7);
await new Promise(r => setTimeout(r, 260));
try { doc = W.eval('window.__doc') || ''; } catch (e) {}
ok('打印 · 生成 A4 文档', doc.includes('<!doctype html>') && doc.includes('@page{size:A4'));
ok('打印 · 含库存分布表与分仓行', doc.includes('库存分布') && doc.includes('渭南主仓') && doc.includes('占合计'));
ok('打印 · 含可互换替代件表', doc.includes('可互换替代件') && doc.includes('WX-2024-0188'));
ok('打印 · 含签字栏', doc.includes('仓管员') && doc.includes('领用人') && doc.includes('制单'));
ok('打印 · 含统计条与毛利', doc.includes('stats') && doc.includes('毛利率') && doc.includes('32.8%'));
ok('打印 · 保持浅色纸面（不吃主题深色）', /background:#F8FBFF|#EFF6FF/.test(doc) && doc.includes('@media print'));

// —— 输出 ——
let bad = 0;
for (const r of R) { if (!r.pass) bad++; console.log(`${r.pass ? '✅' : '❌'} ${r.name}${r.extra !== '' && !r.pass ? '  → ' + r.extra : ''}`); }
console.log(`\n通过 ${R.length - bad}/${R.length}`);
const noise = jserrs.filter(e => !/Could not parse CSS|not implemented|css/i.test(e));
if (noise.length) console.log('\n页面运行期异常（非 CSS）:\n - ' + noise.slice(0, 6).join('\n - '));
process.exit(bad ? 1 : 0);
