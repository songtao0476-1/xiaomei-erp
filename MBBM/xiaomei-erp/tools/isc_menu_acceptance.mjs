// 业务域「逐子菜单」验收器（默认进销存 isc；ACCEPT_DOMAIN=fin 时验财务管理 7 页）
// 原理：把 web/index.html 的全部内联脚本 bundle 进 vm 沙箱（DOM stub），
//       fetch 直连本地 worker.fetch（mock D1 内存库），实现前端渲染 + 真实后端接口的离线联调，
//       从而逐个子菜单跑「进入页面 → 渲染 → 接口取数 → 弹窗/Tab 交互」全链路。
// 用法：ACCEPT_DOMAIN=fin node tools/isc_menu_acceptance.mjs [bundlePath] [--shot outDir]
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
const DOMAIN = process.env.ACCEPT_DOMAIN || 'isc';
const MENU = Object.entries(APP.PAGES).filter(([, p]) => p.domain === DOMAIN).sort((a, b) => a[1].order - b[1].order);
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

  /* ---- 财务域种子（科目 / 凭证 / 费用，供 ACCEPT_DOMAIN=fin 验收） ---- */
  await call('GET', '/api/accounts');                        // 幂等播种默认科目表
  const accs = (await call('GET', '/api/accounts')).data?.rows || [];
  const accId = (code) => (accs.find((a) => a.code === code) || {}).id || null;
  const day = (s) => new Date(s + 'T10:00:00').getTime();
  const vp = await call('POST', '/api/vouchers', {
    vdate: day('2026-09-02'), summary: '赊销液压滤芯 12 个',
    entries: [
      { account_id: accId('1122'), summary: '应收山东机械厂', debit: 600, credit: 0 },
      { account_id: accId('6001'), summary: '主营收入', debit: 0, credit: 600 },
    ],
  });
  if (vp.data?.id) { ids.voucherPosted = vp.data.id; await call('POST', `/api/vouchers/${vp.data.id}/post`, {}); }
  const vd = await call('POST', '/api/vouchers', {
    vdate: day('2026-09-03'), summary: '购办公用品',
    entries: [
      { account_id: accId('6402'), summary: '办公费', debit: 300, credit: 0 },
      { account_id: accId('1001'), summary: '现金支付', debit: 0, credit: 300 },
    ],
  });
  ids.voucherDraft = vd.data?.id || null;
  const ex = await call('POST', '/api/finance/expenses', { category: '房租水电', amount: 8000, method: '银行', note: '9月车间房租' });
  ids.expense = ex.data?.id || null;
  // 单据自动生凭证（sales 单 → 应收/收入 分录）
  const av = await call('POST', '/api/vouchers/auto', { type: 'sale', ref_id: ids.sale });
  ids.voucherAuto = av.data?.id || null;
  // 对账单收付款流水（供「逐笔补凭证」与 receive/pay 闭环验收）
  const sd = await call('GET', `/api/sales/${ids.sale}`);
  ids.customer = sd.data?.customer_id || null;
  const pay = await call('POST', '/api/payments', {
    dir: 'receive', order_kind: 'sale', order_id: ids.sale, party_id: ids.customer,
    amount: 100, method: '现金', note: '验收用首款',
  });
  if (pay.status >= 400 || pay.data?.error) seedLog.push('POST /api/payments → ' + JSON.stringify(pay.data));
  const pr = await call('GET', `/api/payments?order_id=${ids.sale}&dir=receive`);
  ids.payment = (pr.data?.rows || []).slice(-1)[0]?.id || null;
  // v3.46 发票核销：销项手工登记票 + 进项手工登记票（供台账/核销/看板三链路验收）
  const ivOut = await call('POST', '/api/invoices', {
    order_kind: 'manual', direction: 'out', party_id: ids.customer, invoice_type: '增值税专用发票',
    invoice_no: '044001900111', amount: 1000, tax_rate: 13, note: '验收用销项票',
  });
  ids.invoiceOut = ivOut.data?.id || null;
  if (ivOut.status >= 400 || ivOut.data?.error) seedLog.push('POST /api/invoices(out) → ' + JSON.stringify(ivOut.data));
  const ivIn = await call('POST', '/api/invoices', {
    order_kind: 'manual', direction: 'in', party_id: sup, invoice_type: '普通发票',
    amount: 600, tax_rate: 13, due_date: '2020-01-01', note: '验收用进项票（已过到期日）',
  });
  ids.invoiceIn = ivIn.data?.id || null;
  if (ivIn.status >= 400 || ivIn.data?.error) seedLog.push('POST /api/invoices(in) → ' + JSON.stringify(ivIn.data));
  // 部分核销：销项票认领 400（关联首款收款单）
  if (ids.invoiceOut) {
    const st = await call('POST', `/api/invoices/${ids.invoiceOut}/settle`, {
      amount: 400, method: '银行转账', payment_id: ids.payment, note: '验收用部分核销',
    });
    ids.invoiceSettle = st.data?.settled_amt !== undefined ? 1 : null;
    if (st.status >= 400) seedLog.push('POST /api/invoices/:id/settle → ' + JSON.stringify(st.data));
  }
  return { uid, whId, wh2Id, prods, cus, sup, ids, accs };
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
    writeFileSync(new URL(`${DOMAIN}_html/act_${safe}.html`, new URL('test/node/outputs/', ROOT)), html);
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
  /* ---- 财务域（ACCEPT_DOMAIN=fin） ---- */
  finance: ['本月收入', '本月净结余'],
  vouchers: ['记-', '赊销液压滤芯 12 个', '已过账', '导出', '期末结转'],
  accounts: ['1001', '库存现金', '主营业务收入'],
  ledger: ['明细账', '本期借方合计'],
  balances: ['试算平衡表', '平衡'],
  bsheet: ['资产总计', '负债总计'],
  fpq: ['在线收款'],
  invoices: ['销项未核销', '发票台账', 'INV-', '部分核销'],
};
// 渲染之后的交互深挖：详情弹窗 / Tab 切换 / 打印，断言关键数据真实落到 DOM
const AFTER = [
  ['sale', '订单详情弹窗', ids.sale, () => sandbox.openOrderDetail('sale', ids.sale), ['液压滤芯', '山东机械厂', '生成凭证'], []],
  ['purchase', '采购详情弹窗', ids.purchase, () => sandbox.openOrderDetail('purchase', ids.purchase), ['液压滤芯', '宁波密封件厂', '生成凭证'], []],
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
  /* ---- 财务域交互 ---- */
  ['finance', '财务子Tab·损益', true, () => sandbox.finSwitchTab('pnl'), ['损益'], []],
  ['finance', '财务子Tab·费用', true, () => sandbox.finSwitchTab('fee'), ['费用'], []],
  ['finance', '财务子Tab·账龄', true, () => sandbox.finSwitchTab('aging'), ['账龄'], []],
  ['vouchers', '凭证详情弹窗', ids.voucherPosted, () => sandbox.openVoucherDetail(ids.voucherPosted), ['赊销液压滤芯 12 个', '借方', '贷方'], []],
  ['vouchers', '凭证详情·来源单据回链', ids.voucherAuto, () => sandbox.openVoucherDetail(ids.voucherAuto), ['查看来源单据'], []],
  ['vouchers', '录凭证弹窗', true, () => sandbox.openVoucherModal(), ['科目'], []],
  ['vouchers', '期末结转弹窗', true, () => sandbox.openClosingModal(), ['期末结转损益', '结转期间', '本年利润'], []],
  ['accounts', '新增科目弹窗', true, () => sandbox.openAccountModal(), ['科目编码', '余额方向'], []],
  ['finance', '费用新增弹窗', true, () => sandbox.openExpenseModal(), ['金额'], []],
  /* ---- v3.46 发票核销 ---- */
  ['invoices', '手工登记发票弹窗', true, () => sandbox.openInvoiceModal(), ['手工登记发票', '价税合计', '发票方向'], []],
  ['invoices', '发票详情 + 核销流水', ids.invoiceOut, () => sandbox.openInvoiceDetail(ids.invoiceOut), ['核销流水', '未核销余额', '已核销'], []],
  ['invoices', '进项票逾期提示', ids.invoiceIn, () => sandbox.openInvoiceDetail(ids.invoiceIn), ['进项', '核销流水'], []],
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

const DOMAIN_CN = { isc: '进销存管理', fin: '财务管理' }[DOMAIN] || DOMAIN;
console.log(`\n${DOMAIN_CN}子菜单共 ${MENU.length} 项 · token=${TOKEN ? 'ok' : 'missing'}\n`);
const results = [];
const outDir = new URL('test/node/outputs/', ROOT);
mkdirSync(new URL(`${DOMAIN}_html/`, outDir), { recursive: true });
for (const [key, p] of MENU) {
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
if (DOMAIN === 'isc') {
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

/* —— 财务闭环断言：单据/费用→一键生成凭证（幂等 · 分录方向 · 来源回链） —— */
if (DOMAIN === 'fin') {
  const again = await call('POST', '/api/vouchers/auto', { type: 'sale', ref_id: ids.sale });
  t('财务·单据生成凭证幂等防重',
    again.status === 400 && again.data?.error === 'already_exists'
      && String(again.data?.voucher_id) === String(ids.voucherAuto),
    `code=${again.data?.code || '-'} voucher_id=${again.data?.voucher_id || '-'}`);

  const vAuto = await call('GET', '/api/vouchers/' + (ids.voucherAuto || 0));
  const ents = vAuto.data?.entries || [];
  const dr = ents.find((e) => e.account_code === '1122');
  const cr = ents.find((e) => e.account_code === '6001');
  t('财务·自动凭证分录方向（应收借方/收入贷方）',
    !!dr && Number(dr.debit) > 0 && !!cr && Number(cr.credit) > 0,
    `科目=${ents.map((e) => e.account_code).join('+') || '无'}`);
  t('财务·自动凭证来源回链单据',
    String(vAuto.data?.ref_kind) === 'sale' && String(vAuto.data?.ref_id) === String(ids.sale),
    `ref=${vAuto.data?.ref_kind || '-'}/${vAuto.data?.ref_id || '-'}`);

  const exV = await call('POST', '/api/vouchers/auto', { type: 'expense', ref_id: ids.expense });
  t('财务·费用记录一键生成凭证',
    exV.status === 200 && exV.data?.ok !== false && !!exV.data?.id && !!exV.data?.code,
    `code=${exV.data?.code || exV.data?.error || '-'}`);

  t('财务·前端已挂载生成凭证/导出入口',
    typeof sandbox.genVoucherFromOrder === 'function' && typeof sandbox.vchExport === 'function',
    `gen=${typeof sandbox.genVoucherFromOrder} export=${typeof sandbox.vchExport}`);

  const stR = await call('GET', `/api/parties/customer/${ids.customer}/statement`);
  t('财务·对账单收付款流水可查', (stR.data?.payments || []).length >= 1, `笔数=${(stR.data?.payments || []).length}`);
  await sandbox.openStatement('customer', ids.customer);
  const stHtml = captured.get('#modalBox') || '';
  // v3.75 起对账单改为「区间版」：期初/本期/期末三段式卡片 + 逐笔「🧾 凭证」按钮，
  // 旧断言写死「收款记录 / 生成凭证」文案已失效。仍要求弹窗真渲染（长度）且入口真挂载，
  // 不允许用「加载中…」空壳换绿灯。
  t('财务·对账单逐笔补凭证入口（区间版）',
    stHtml.length > 1000 && stHtml.includes('期末余额') && stHtml.includes('genVoucherFromOrder('),
    `len=${stHtml.length} 期末卡=${stHtml.includes('期末余额')} 凭证入口=${stHtml.includes('genVoucherFromOrder(')}`);

  const rcV = await call('POST', '/api/vouchers/auto', { type: 'receive', ref_id: ids.payment });
  t('财务·收款流水一键生成凭证',
    rcV.status === 200 && rcV.data?.ok !== false && !!rcV.data?.code,
    `code=${rcV.data?.code || rcV.data?.error || '-'}`);

  /* —— 期末结转损益 → 本年利润（草稿凭证 · 同期幂等 · 借贷平衡） —— */
  const cl1 = await call('POST', '/api/vouchers/closing', { period: '2026-09' });
  t('财务·期末结转生成草稿凭证',
    cl1.status === 200 && cl1.data?.ok !== false && !!cl1.data?.code && cl1.data?.draft === true,
    `code=${cl1.data?.code || cl1.data?.error || '-'} 收入=${cl1.data?.income} 费用=${cl1.data?.expense} 利润=${cl1.data?.profit}`);

  const cl2 = await call('POST', '/api/vouchers/closing', { period: '2026-09' });
  t('财务·期末结转同期幂等防重',
    cl2.status === 400 && cl2.data?.error === 'already_exists'
      && String(cl2.data?.voucher_id) === String(cl1.data?.id),
    `err=${cl2.data?.error || '-'} vid=${cl2.data?.voucher_id || '-'}`);

  const clV = await call('GET', '/api/vouchers/' + (cl1.data?.id || 0));
  const cEnts = clV.data?.entries || [];
  const cDr = cEnts.reduce((s, e) => s + Number(e.debit || 0), 0);
  const cCr = cEnts.reduce((s, e) => s + Number(e.credit || 0), 0);
  t('财务·结转凭证借贷平衡',
    cEnts.length >= 2 && Math.abs(cDr - cCr) < 0.005,
    `借=${cDr.toFixed(2)} 贷=${cCr.toFixed(2)} 行=${cEnts.length}`);
  t('财务·结转凭证转至本年利润（借收入/贷4103）',
    cEnts.some((e) => e.account_code === '6001' && Number(e.debit) > 0)
      && cEnts.some((e) => e.account_code === '4103' && Number(e.credit) > 0),
    `科目=${cEnts.map((e) => e.account_code).join('+') || '无'}`);

  const clBad = await call('POST', '/api/vouchers/closing', { period: '2026/09' });
  t('财务·期末结转期间非法拦截',
    clBad.status === 400 && clBad.data?.error === 'bad_period', `err=${clBad.data?.error || '-'}`);

  const clEmpty = await call('POST', '/api/vouchers/closing', { period: '2026-01' });
  t('财务·期末结转空期间提示',
    clEmpty.status === 400 && clEmpty.data?.error === 'nothing_to_close', `err=${clEmpty.data?.error || '-'}`);

  t('财务·期末结转前端入口已挂载',
    typeof sandbox.openClosingModal === 'function' && typeof sandbox.doClosing === 'function',
    `modal=${typeof sandbox.openClosingModal} do=${typeof sandbox.doClosing}`);

  /* —— v3.30 期初开账（期初余额 → 试算平衡 → 开账 · 每账套免费 10 次） —— */
  const wsid = (await call('GET', '/api/me')).data?.active_workspace_id || APP.state.activeWs || 0;
  const opGet = await call('GET', `/api/workspaces/${wsid}/opening`);
  t('财务·期初开账：读取配额与科目清单',
    opGet.status === 200 && opGet.data?.quota?.limit === 10 && (opGet.data?.core || []).length >= 10,
    `status=${opGet.status} limit=${opGet.data?.quota?.limit} core=${(opGet.data?.core || []).length} err=${opGet.data?.error || '-'}`);

  const opOk = await call('POST', `/api/workspaces/${wsid}/opening`, {
    balances: [{ code: '1002', balance: 2000 }, { code: '4001', balance: 2000 }], stocks: [],
  });
  t('财务·期初开账：平衡则开账成功并扣 1 次额度',
    opOk.status === 200 && opOk.data?.opened === true && opOk.data?.remaining === 9 && opOk.data?.check?.balanced === true,
    `status=${opOk.status} remaining=${opOk.data?.remaining} balanced=${opOk.data?.check?.balanced} err=${opOk.data?.error || '-'}`);

  const opBad = await call('POST', `/api/workspaces/${wsid}/opening`, { balances: [{ code: '1002', balance: 3000 }], stocks: [] });
  t('财务·期初开账：借贷不平拦截且不扣额度',
    opBad.status === 400 && opBad.data?.code === 'unbalanced' && opBad.data?.quota?.remaining === 9,
    `status=${opBad.status} code=${opBad.data?.code || '-'} remaining=${opBad.data?.quota?.remaining}`);

  const opAuto = await call('POST', `/api/workspaces/${wsid}/opening`, {
    balances: [{ code: '1002', balance: 3000 }], stocks: [], auto_balance: true,
  });
  t('财务·期初开账：差额计入实收资本后平衡开账',
    opAuto.status === 200 && opAuto.data?.check?.balanced === true && opAuto.data?.remaining === 8,
    `status=${opAuto.status} remaining=${opAuto.data?.remaining} err=${opAuto.data?.error || '-'}`);

  const opBal = await call('GET', '/api/accounts?all=1');
  const a1002 = (opBal.data?.rows || []).find((a) => a.code === '1002');
  const a4001 = (opBal.data?.rows || []).find((a) => a.code === '4001');
  t('财务·期初余额落库到科目 init_balance',
    Number(a1002?.init_balance) === 3000 && Number(a4001?.init_balance) === 3000,
    `1002=${a1002?.init_balance} 4001=${a4001?.init_balance}`);

  t('财务·期初开账前端入口已挂载',
    typeof sandbox.openOpeningWizard === 'function' && typeof sandbox.setupOpen === 'function'
      && typeof sandbox.fillStockAccount === 'function',
    `wiz=${typeof sandbox.openOpeningWizard} open=${typeof sandbox.setupOpen} fill=${typeof sandbox.fillStockAccount}`);
}

console.log(`\n===== 汇总: ${pass} 通过 / ${fail} 失败 =====`);
if (failures.length) { console.log('失败清单:'); failures.forEach((f) => console.log(' - ' + f)); }
try { writeFileSync(new URL(`${DOMAIN}_menu_acceptance.json`, outDir), JSON.stringify(results.map(({ html, ...r }) => r), null, 2)); } catch (e) { /* ignore */ }
process.exit(fail ? 1 : 0);
