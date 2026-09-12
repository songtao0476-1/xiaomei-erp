// 进销存管理模块「逐子菜单」验收器
// 原理：把 web/index.html 的全部内联脚本 bundle 进 vm 沙箱（DOM stub），
//       fetch 直连本地 worker.fetch（mock D1 内存库），实现前端渲染 + 真实后端接口的离线联调，
//       从而对进销存 15 个子菜单逐个跑「进入页面 → 渲染 → 接口取数」全链路。
// 用法：node tools/isc_menu_acceptance.mjs [bundlePath] [--shot outDir]
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import vm from 'node:vm';

const ROOT = new URL('../', import.meta.url);
// 直接从 web/index.html 提取全部内联脚本作为可执行 bundle（与线上同源，避免额外中间文件）
const rawHtml = readFileSync(new URL('web/index.html', ROOT), 'utf8');
const code = [...rawHtml.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n;\n');

const { makeD1, applySql } = await import(new URL('test/node/d1.mjs', ROOT));
const S = await import(new URL('worker/src/store.js', ROOT));
const worker = (await import(new URL('worker/src/index.js', ROOT))).default;

/* ---------------- 后端环境（mock D1） ---------------- */
const db = makeD1();
applySql(db, readFileSync(new URL('worker/schema.sql', ROOT), 'utf8'));
const migDir = new URL('worker/schema_migrations/', ROOT);
for (const f of readdirSync(migDir).filter((f) => /^\d\d\d_.*\.sql$/.test(f)).sort()) {
  applySql(db, readFileSync(new URL(f, migDir), 'utf8'));
}
const ENV = { DB: db, ASSETS: { fetch: async () => new Response('nf', { status: 404 }) }, AI: null, AI_MODEL: '', AI_FALLBACK: '' };
const O = 78;
let TOKEN = '';

/* ---------------- DOM stub ---------------- */
const captured = new Map();          // selector/id -> 最后写入的 HTML
const htmlLog = [];                  // 渲染过程中写入的所有 HTML（便于取最长正文）
function makeEl(tag = 'div') {
  const el = {
    tagName: tag, _html: '', value: '', textContent: '', title: '', checked: false, disabled: false,
    multiple: false, selectedIndex: 0, scrollTop: 0, scrollHeight: 0, offsetWidth: 300, offsetHeight: 200,
    style: new Proxy({}, { get: () => '', set: () => true }),
    dataset: {}, options: [], files: [], children: [], firstChild: null, parentNode: null, nextSibling: null,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false, replace() {} },
    addEventListener() {}, removeEventListener() {}, appendChild() {}, removeChild() {}, insertBefore() {},
    setAttribute() {}, getAttribute: () => null, removeAttribute() {}, hasAttribute: () => false,
    remove() {}, focus() {}, blur() {}, select() {}, click() {}, scrollIntoView() {},
    querySelector() { return makeEl('div'); }, querySelectorAll() { return []; },
    closest() { return null; }, contains: () => false, insertAdjacentHTML() {}, insertRow() { return makeEl('tr'); },
    get innerHTML() { return this._html; },
    set innerHTML(v) { this._html = String(v); htmlLog.push(this._html); },
    get outerHTML() { return this._html; },
    get rows() { return []; }, get cells() { return []; },
  };
  return el;
}
const elById = new Map();
const document = {
  getElementById(id) { if (!elById.has(id)) elById.set(id, makeEl('div')); return elById.get(id); },
  querySelector(sel) {
    if (!elById.has(sel)) { const e = makeEl('div'); e._sel = sel; elById.set(sel, e); }
    const e = elById.get(sel);
    Object.defineProperty(e, 'innerHTML', {
      get() { return e._html; },
      set(v) { e._html = String(v); captured.set(sel, e._html); htmlLog.push(e._html); },
    });
    return e;
  },
  querySelectorAll() { return []; },
  createElement(t) { return makeEl(t); },
  createDocumentFragment() { return makeEl('#fragment'); },
  createTextNode(t) { return { textContent: t }; },
  addEventListener() {}, removeEventListener() {},
  body: makeEl('body'), head: makeEl('head'), documentElement: makeEl('html'),
  title: '', cookie: '', readyState: 'complete', hidden: false,
};
const mkStorage = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), clear: () => m.clear(), key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } }; };

/* ---------------- 沙箱 ---------------- */
const reqLog = [];           // 记录每个页面发出的接口请求
const apiErrors = [];        // 接口 4xx/5xx
const sandbox = {
  console, setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask,
  JSON, Math, Date, Number, String, Boolean, Array, Object, RegExp, Error, TypeError, Map, Set, WeakMap, Symbol, Intl, BigInt,
  parseFloat, parseInt, isNaN, isFinite, encodeURIComponent, decodeURIComponent, encodeURI, decodeURI,
  URL, URLSearchParams, TextEncoder, TextDecoder, AbortController, Blob, FormData, structuredClone, crypto, performance,
  fetch: async (input, init) => {
    const raw = typeof input === 'string' ? input : (input && input.url) || String(input);
    const url = raw.startsWith('http') ? raw : 'https://erp.mbbm.asia' + (raw.startsWith('/') ? raw : '/' + raw);
    const method = (init && init.method) || 'GET';
    const short = url.replace('https://erp.mbbm.asia', '');
    reqLog.push(`${method} ${short}`);
    const res = await worker.fetch(new Request(url, init), ENV);
    if (res.status >= 400) {
      let txt = '';
      try { txt = await res.clone().text(); } catch (e) { /* ignore */ }
      apiErrors.push(`${method} ${short} → ${res.status} ${txt.slice(0, 140)}`);
    }
    return res;
  },
  document, navigator: { userAgent: 'node-acceptance', clipboard: { writeText: async () => {} }, language: 'zh-CN' },
  location: { href: 'https://erp.mbbm.asia/', pathname: '/', search: '', hash: '', origin: 'https://erp.mbbm.asia', reload() {} },
  history: { pushState() {}, replaceState() {}, back() {}, forward() {} },
  localStorage: mkStorage(), sessionStorage: mkStorage(),
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
  requestAnimationFrame: (cb) => setTimeout(cb, 0), cancelAnimationFrame: clearTimeout,
  alert() {}, confirm: () => true, prompt: () => null, print() {}, open: () => null, close() {}, focus() {},
  QRCode: function QRCode() { return { addData() {}, make() {}, getModuleCount: () => 21, isDark: () => false, createImgTag: () => '', createSvgTag: () => '', createASCII: () => '' }; },
  screen: { width: 1440, height: 900 }, innerWidth: 1440, innerHeight: 900, devicePixelRatio: 2,
  getComputedStyle: () => ({ getPropertyValue: () => '', width: '300px', height: '200px' }),
  scrollTo() {}, scrollBy() {}, Image: function Image() {}, FileReader: function FileReader() { this.readAsDataURL = () => {}; }, File: function File() {},
};
sandbox.window = sandbox;
sandbox.self = sandbox;
sandbox.globalThis = sandbox;
sandbox.top = sandbox;
sandbox.parent = sandbox;
const ctx = vm.createContext(sandbox);

const EPILOGUE = `
;globalThis.__APP__ = { PAGES, state, DOMAINS };
`;
let bootErr = null;
try {
  vm.runInContext(code + EPILOGUE, ctx, { filename: 'index.inline.js' });
} catch (e) {
  bootErr = e;
  console.log('!! bundle 执行异常:', e && e.message);
}
const APP = sandbox.__APP__ || { PAGES: {}, state: {} };

/* ---------------- 前端渲染器 ---------------- */
const ISC = Object.entries(APP.PAGES).filter(([, p]) => p.domain === 'isc').sort((a, b) => a[1].order - b[1].order);
let pass = 0, fail = 0; const failures = [];
const t = (name, ok, extra = '') => { if (ok) { pass++; console.log(`  OK   ${name}`); } else { fail++; failures.push(`${name} ${extra}`); console.log(`  FAIL ${name} ${extra}`); } };
const errLog = [];
sandbox.console = { ...console, error: (...a) => { errLog.push(a.map(String).join(' ')); }, warn: () => {} };

async function renderPage(pageKey) {
  const p = APP.PAGES[pageKey];
  const fn = sandbox[p.render];
  if (typeof fn !== 'function') return { ok: false, why: `render 函数 ${p.render} 不存在` };
  APP.state.page = pageKey;
  htmlLog.length = 0; captured.clear(); reqLog.length = 0; apiErrors.length = 0; errLog.length = 0;
  const errors = [];
  const origError = console.error;
  try {
    await fn();
  } catch (e) {
    errors.push(e && (e.stack || e.message));
  }
  // 页面内容可能落在多个容器（#content / #crmPanel / 模态框），全部拼起来断言
  const parts = [...captured.entries()].filter(([s]) => s && s !== 'body' && s !== 'html').map(([, v]) => v || '');
  if (!parts.filter(Boolean).length) parts.push(htmlLog.filter(Boolean).sort((a, b) => b.length - a.length)[0] || '');
  const html = parts.filter(Boolean).join('\n<!-- container -->\n');
  const mainHtml = captured.get('#content') || '';
  return { ok: errors.length === 0, errors, html, reqs: [...reqLog], apiErrors: [...apiErrors] };
}

/* ---------------- 种子数据（全部走 HTTP 接口，顺带验证写入链路） ---------------- */
const seedLog = [];
async function call(method, path, payload) {
  const headers = { 'content-type': 'application/json' };
  if (TOKEN) headers.authorization = 'Bearer ' + TOKEN;
  const res = await worker.fetch(new Request('https://erp.mbbm.asia' + path, {
    method, headers, body: payload ? JSON.stringify(payload) : undefined,
  }), ENV);
  let data = null; try { data = await res.clone().json(); } catch (e) { /* 非 JSON */ }
  if (res.status >= 400) seedLog.push(`${method} ${path} → ${res.status} ${JSON.stringify(data).slice(0, 160)}`);
  return { status: res.status, data };
}

async function seed() {
  const ids = { sale: null, purchase: null, transfer: null, stocktake: null, p1: null, p3: null };
  const uid = await S.createUser(db, { email: 'boss@mbbm.asia', name: '松涛', biz_name: '松涛机械', pass_hash: 'x' });
  db.prepare(`INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,created_at) VALUES(?,?,?,?,?,?,?)`)
    .bind(O, '松涛机械', 'company', uid, 'opened', Date.now(), Date.now()).run();
  db.prepare(`INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(?,?,?,?)`).bind(O, uid, 'owner', Date.now()).run();
  TOKEN = await S.createSession(db, uid, O);

  // 仓库 / 分类 / 商品
  await call('POST', '/api/warehouses', { name: '中心库', location: '车间旁' });
  await call('POST', '/api/warehouses', { name: '服务站', location: '城南' });
  const whs = (await call('GET', '/api/warehouses')).data?.rows || (await call('GET', '/api/warehouses')).data || [];
  await call('POST', '/api/categories', { name: '滤芯' });
  const cats = (await call('GET', '/api/categories')).data?.rows || [];
  const catId = cats[0]?.id || null;

  const mk = (name, o) => ({ name, unit: '个', category_id: catId, ...o });
  await call('POST', '/api/products', mk('液压滤芯', { sku: 'HY-001', material_code: 'HY-001', spec: 'HF-10', model: 'HF-10', sale_price: 50, cost_price: 30, safety_stock: 20 }));
  await call('POST', '/api/products', mk('滤芯总成', { sku: 'ZC-002', material_code: 'ZC-002', sale_price: 150, cost_price: 90, safety_stock: 5 }));
  await call('POST', '/api/products', mk('密封圈', { sku: 'MF-003', material_code: 'MF-003', sale_price: 8, cost_price: 3, track_batch: 1, shelf_life_days: 180, expire_warn_days: 30 }));
  const prods = (await call('GET', '/api/products?pageSize=200')).data?.rows || [];
  ids.p1 = prods.find((x) => x.name === '液压滤芯')?.id || null;
  ids.p3 = prods.find((x) => x.name === '密封圈')?.id || null;

  // 往来单位
  await call('POST', '/api/customers', { name: '山东机械厂', contact: '王经理', phone: '13800000001', address: '济南' });
  await call('POST', '/api/customers', { name: '江苏重工', contact: '李工', phone: '13800000002' });
  await call('POST', '/api/suppliers', { name: '宁波密封件厂', contact: '陈主任', phone: '13800000003' });
  const cus = (await call('GET', '/api/customers')).data?.rows || [];
  const sup = (await call('GET', '/api/suppliers')).data?.rows || [];

  // 机型
  await call('POST', '/api/machine-models', { name: 'ZE215E', brand: '中联重科', mtype: '挖掘机', spec: '21.5t' });

  // 采购入库（含批次商品，制造批次台账）
  const whId = whs[0]?.id, wh2Id = whs[1]?.id;
  const p1 = prods.find((x) => x.name === '液压滤芯'), p3 = prods.find((x) => x.name === '密封圈');
  if (whId && sup[0]) {
    const r = await call('POST', '/api/purchases', {
      warehouse_id: whId, supplier_id: sup[0].id,
      items: [
        { product_id: p1.id, qty: 100, price: 30, unit: '个' },
        { product_id: p3.id, qty: 60, price: 3, unit: '个', batch_no: 'B2026-01', produced_at: '2026-03-01', expire_at: '2026-11-30' },
      ],
    });
    if (r.data?.id) { ids.purchase = r.data.id; await call('POST', `/api/purchases/${r.data.id}/confirm`, {}); }
  }
  // 销售出库
  if (whId && cus[0]) {
    const r = await call('POST', '/api/sales', {
      warehouse_id: whId, customer_id: cus[0].id, machine_model_id: null, machine_no: 'ZE215E-0012',
      items: [{ product_id: p1.id, qty: 12, price: 50, unit: '个' }, { product_id: p3.id, qty: 10, price: 8, unit: '个' }],
    });
    if (r.data?.id) { ids.sale = r.data.id; await call('POST', `/api/sales/${r.data.id}/confirm`, {}); }
  }
  // 调拨
  if (whId && wh2Id && p1) {
    const r = await call('POST', '/api/transfers', { from_wh: whId, to_wh: wh2Id, items: [{ product_id: p1.id, qty: 20 }] });
    if (r.data?.id) { ids.transfer = r.data.id; await call('POST', `/api/transfers/${r.data.id}/confirm`, {}); }
  }
  // 货位
  if (whId && p1) await call('POST', '/api/rack', { warehouse_id: whId, product_id: p1.id, zone: 'A', row: 1, col: 2, level: 1, label: '整机重件区', capacity: 100 });
  if (whId && p3) await call('POST', '/api/rack', { warehouse_id: whId, product_id: p3.id, zone: 'B', row: 2, col: 1, level: 3 });
  // 盘点单
  if (whId) {
    const r = await call('POST', '/api/stocktakes', { warehouse_ids: [whId], kind: 'full', scope: null, section: 'A 区', operator_name: '松涛', note: '月度全盘' });
    ids.stocktake = (r.data?.ids || [])[0] || null;
  }
  // CRM
  await call('POST', '/api/crm/leads', { name: '潍坊矿业', contact: '赵总', phone: '13900000001', source: '展会', intent: '挖掘机配件', note: '意向明确' });
  await call('POST', '/api/crm/opportunities', { name: '潍坊矿业配件年单', customer_id: cus[0]?.id || null, amount: 120000, stage: 'negotiate', note: '待报价' });
  // 历史/异常 stage（不在 CRM_STAGE_DEF 内）：必须落进漏斗「未分阶段」列，不得静默消失
  await call('POST', '/api/crm/opportunities', { name: '阶段值异常的商机', customer_id: cus[0]?.id || null, amount: 5000, stage: 'negotiation', note: '回归用' });
  return { uid, whId, wh2Id, prods, cus, sup, ids };
}

const seedInfo = await seed().catch((e) => { console.log('seed 异常:', e.stack || e.message); return {}; });
if (seedLog.length) { console.log('seed 接口异常:'); seedLog.forEach((l) => console.log('  !! ' + l)); }
sandbox.localStorage.setItem('erp_token', TOKEN);
if (APP.state) { APP.state.token = TOKEN; APP.state.workspace_id = O; }

async function runInteraction(label, fn, expect = [], expectNot = []) {
  const snap = new Map(captured);
  htmlLog.length = 0; reqLog.length = 0; apiErrors.length = 0;
  const errors = [];
  try { await fn(); } catch (e) { errors.push(e && (e.stack || e.message)); }
  const changed = [...captured.entries()].filter(([k, v]) => snap.get(k) !== v).map(([, v]) => v || '');
  const html = (changed.length ? changed : [...captured.values()]).filter(Boolean).join('\n')
    || (htmlLog.filter(Boolean).sort((a, b) => b.length - a.length)[0] || '');
  const miss = expect.filter((k) => !html.includes(k));
  const leaked = expectNot.filter((k) => html.includes(k));
  const extra = `${errors.join(' | ').slice(0, 240)}${miss.length ? ' 缺:' + miss.join('/') : ''}${leaked.length ? ' 不应出现:' + leaked.join('/') : ''}${apiErrors.length ? ' 接口异常:' + apiErrors.join(',') : ''}`;
  t(label, errors.length === 0 && miss.length === 0 && leaked.length === 0, extra);
  try {
    const safe = label.replace(/[^\u4e00-\u9fa5A-Za-z0-9]+/g, '_').slice(0, 80);
    writeFileSync(new URL(`isc_html/act_${safe}.html`, new URL('test/node/outputs/', ROOT)), html);
  } catch (e) { /* ignore */ }
  return html;
}

/* ---------------- 执行 ---------------- */
const ids = seedInfo.ids || {};
// 每个子菜单在种子数据下「应当出现在页面上」的关键特征（校验数据链路是否真的打通，而非只渲染空态）
const EXPECT = {
  sale: ['山东机械厂', 'SA-'],
  products: ['液压滤芯', 'HY-001'],
  purchase: ['宁波密封件厂', 'PR-'],
  inventory: ['液压滤芯', '中心库'],
  transfer: ['中心库', '服务站', 'TR-'],
  stocktake: ['中心库'],
  batches: ['B2026-01', '密封圈'],
  warehouse: ['中心库', '服务站'],
  racks: ['液压滤芯'],
  models: ['ZE215E'],
  crm: ['山东机械厂'],
  parties: ['山东机械厂', '宁波密封件厂'],
  mcard: ['液压滤芯'],
  label: ['液压滤芯'],
  racklabel: ['中心库'],
};
// 渲染之后的交互深挖：详情弹窗 / Tab 切换 / 打印，断言关键数据真实落到 DOM
const AFTER = [
  ['sale', '订单详情弹窗', ids.sale, () => sandbox.openOrderDetail('sale', ids.sale), ['液压滤芯', '山东机械厂'], []],
  ['purchase', '采购详情弹窗', ids.purchase, () => sandbox.openOrderDetail('purchase', ids.purchase), ['液压滤芯', '宁波密封件厂'], []],
  ['transfer', '新增调拨弹窗', true, () => sandbox.openTransferModal(), ['调拨'], []],
  ['stocktake', '盘点详情弹窗', ids.stocktake, () => sandbox.openStockTakeDetail(ids.stocktake), ['液压滤芯', '中心库'], []],
  ['mcard', '物料卡弹窗', ids.p1, () => sandbox.openMaterialCard(ids.p1), ['液压滤芯'], ['进价（成本）', '进价 ', '成本价', '毛利']],
  ['label', '标签打印弹窗', true, () => sandbox.openLabelPrint(), [], []],
  ['models', '互换/适配弹窗', ids.p1, () => sandbox.openInterchangeModal(ids.p1), ['液压滤芯'], []],
  ['crm', 'CRM 线索池', true, () => sandbox.crmSwitchTab('leads'), ['潍坊矿业'], []],
  ['crm', 'CRM 商机漏斗', true, () => sandbox.crmSwitchTab('opps'), ['120,000', '商务谈判', '未分阶段'], []],
  ['crm', 'CRM 跟进日程', true, () => sandbox.crmSwitchTab('follow'), [], []],
  ['crm', 'CRM 客户报表', true, () => sandbox.crmSwitchTab('report'), [], []],
  ['crm', 'CRM 回到客户档案', true, () => sandbox.crmSwitchTab('customers'), ['山东机械厂'], []],
];

if (process.env.ISC_PROBE) {
  const dump = async (path) => {
    const r = await call('GET', path);
    console.log(`\n=== GET ${path} → ${r.status} ===\n${JSON.stringify(r.data).slice(0, 1600)}`);
  };
  console.log('seed ids =', JSON.stringify(ids));
  await dump('/api/stocktakes');
  await dump('/api/crm/opportunities');
  await dump('/api/crm/leads');
  await dump(`/api/sales/${ids.sale}`);
  await dump(`/api/stocktakes/${ids.stocktake}`);
  await dump('/api/batches?only_positive=1');
  process.exit(0);
}

console.log(`\n进销存管理子菜单共 ${ISC.length} 项 · token=${TOKEN ? 'ok' : 'missing'}\n`);
const results = [];
const outDir = new URL('test/node/outputs/', ROOT);
mkdirSync(new URL('isc_html/', outDir), { recursive: true });
for (const [key, p] of ISC) {
  const r = await renderPage(key);
  const label = `${String(p.order).padStart(2)}. ${p.title} [${key}]`;
  const htmlLen = (r.html || '').length;
  const exp = EXPECT[key] || [];
  const miss = exp.filter((k) => !(r.html || '').includes(k));
  const bad = r.apiErrors.length ? ` 接口异常: ${r.apiErrors.join(',')}` : '';
  t(`${label} 渲染+数据`, r.ok && htmlLen > 200 && miss.length === 0,
    `htmlLen=${htmlLen}${miss.length ? ` 缺:${miss.join('/')}` : ''} ${(r.errors || []).join(' | ').slice(0, 240)}${bad}`);
  try { writeFileSync(new URL(`isc_html/${key}.html`, outDir), r.html || ''); } catch (e) { /* ignore */ }
  results.push({ key, title: p.title, ...r, htmlLen, miss });
  if (r.reqs.length) console.log(`       接口: ${[...new Set(r.reqs)].join(' , ')}`.slice(0, 320));
  if (r.apiErrors.length) console.log(`       !! 4xx/5xx: ${r.apiErrors.join(' , ')}`);
  for (const [pg, name, guard, fn, exp, expNot] of AFTER) {
    if (pg !== key || !guard || typeof fn !== 'function') continue;
    await runInteraction(`       ${label} · ${name}`, fn, exp, expNot);
  }
}

/* —— 打印稿件同源断言：物料卡打印走 mcardDoc（唯一版式源），不得泄露进货价 —— */
{
  // 临时补 canvas 桩：mcardDoc 内的二维码/条码绘制依赖 canvas 2D 上下文
  const origCreate = document.createElement.bind(document);
  document.createElement = (tag) => {
    const el = origCreate(tag);
    if (String(tag).toLowerCase() === 'canvas') {
      el.width = 0; el.height = 0;
      el.getContext = () => ({
        fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textAlign: '',
        fillRect() {}, strokeRect() {}, clearRect() {}, drawImage() {}, fillText() {},
        getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(4, (w | 0) * (h | 0) * 4)) }),
        putImageData() {}, setTransform() {}, scale() {}, translate() {}, save() {}, restore() {},
      });
      el.toDataURL = () => 'data:image/png;base64,';
    }
    return el;
  };
  let doc = '';
  try {
    const pr = await call('GET', `/api/products/${ids.p1}`);
    const p = pr.data || {};
    doc = String(sandbox.mcardDoc(p, sandbox.mcardPlan(), []) || '');
  } catch (e) { doc = 'ERR:' + (e && e.message); } finally { document.createElement = origCreate; }
  t('13. 物料卡 · 打印稿隐藏进货价',
    doc.includes('售价') && !doc.includes('进价') && !doc.includes('成本价') && !doc.includes('毛利'),
    `len=${doc.length}${doc.startsWith('ERR') ? ' ' + doc.slice(0, 160) : ''}`);
}

console.log(`\n===== 汇总: ${pass} 通过 / ${fail} 失败 =====`);
if (failures.length) { console.log('失败清单:'); failures.forEach((f) => console.log(' - ' + f)); }
try { writeFileSync(new URL('isc_menu_acceptance.json', outDir), JSON.stringify(results.map(({ html, ...r }) => r), null, 2)); } catch (e) { /* ignore */ }
process.exit(fail ? 1 : 0);
