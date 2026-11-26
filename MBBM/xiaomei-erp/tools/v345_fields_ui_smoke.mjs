// 业务域「逐子菜单」验收器（默认进销存 isc；ACCEPT_DOMAIN=fin 时验财务管理 7 页）
// 原理：把 web/index.html 的全部内联脚本 bundle 进 vm 沙箱（DOM stub），
//       fetch 直连本地 worker.fetch（mock D1 内存库），实现前端渲染 + 真实后端接口的离线联调，
//       从而逐个子菜单跑「进入页面 → 渲染 → 接口取数 → 弹窗/Tab 交互」全链路。
// 用法：ACCEPT_DOMAIN=fin node tools/isc_menu_acceptance.mjs [bundlePath] [--shot outDir]
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import vm from 'node:vm';

const ROOT = new URL(process.env.ERP_ROOT || '../', import.meta.url);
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


/* ================= v3.45 自定义字段 UI 全链路 smoke（复用 isc 验收器沙箱头） ================= */
const uiErrLog = [];
sandbox.console = { ...console, error: (...a) => { uiErrLog.push(a.map(String).join(' ')); }, warn: () => {} };
let pass = 0, fail = 0;
const t = (name, ok, extra = '') => { if (ok) { pass++; console.log(`  OK   ${name}`); } else { fail++; console.log(`  FAIL ${name} ${extra}`); } };

async function call(method, path, payload) {
  const headers = { 'content-type': 'application/json' };
  if (TOKEN) headers.authorization = 'Bearer ' + TOKEN;
  const res = await worker.fetch(new Request('https://erp.mbbm.asia' + path, {
    method, headers, body: payload ? JSON.stringify(payload) : undefined,
  }), ENV);
  let data = null; try { data = await res.clone().json(); } catch (e) { /* 非 JSON */ }
  return { status: res.status, data };
}
function contentHtml() { return captured.get('#content') || htmlLog.filter(Boolean).sort((a, b) => b.length - a.length)[0] || ''; }
async function render(fn) {
  htmlLog.length = 0; captured.clear(); reqLog.length = 0; apiErrors.length = 0; uiErrLog.length = 0;
  try { await sandbox[fn](); } catch (e) { return { err: e && (e.stack || e.message), html: '', reqs: [...reqLog], apiErr: [...apiErrors] }; }
  return { err: null, html: contentHtml(), reqs: [...reqLog], apiErr: [...apiErrors] };
}
async function defsOf(et) { return ((await call('GET', '/api/custom-fields?type=' + et)).data || {}).defs || []; }

/* ---- 沙箱 DOM 仿真：弹窗每次重建，需清掉旧的 id 缓存并回放 innerHTML 的解析结果 ---- */
const CFF_IDS = ['#cff_key', '#cff_label', '#cff_type', '#cff_sort', '#cff_opts', '#cff_required', '#cff_show'];
function modalHtml() { return captured.get('#modalBox') || document.getElementById('modalBox').innerHTML || ''; }
function parseModal() {
  const h = modalHtml();
  for (const k of CFF_IDS) elById.delete(k);          // 新弹窗 = 新元素
  const q = (s) => document.querySelector(s);
  const mKey = h.match(/id="cff_key" value="([^"]*)"([^>]*)>/);
  if (mKey) { q('#cff_key').value = mKey[1]; q('#cff_key').disabled = /disabled/.test(mKey[2]); }
  const mLab = h.match(/id="cff_label" value="([^"]*)"/); if (mLab) q('#cff_label').value = mLab[1];
  const mTyp = h.match(/<select id="cff_type"[\s\S]*?<option value="(\w+)"\s+selected/); if (mTyp) q('#cff_type').value = mTyp[1];
  const mSort = h.match(/id="cff_sort"[^>]*value="([^"]*)"/); if (mSort) q('#cff_sort').value = mSort[1];
  const mReq = h.match(/id="cff_required"([^>]*)>/); if (mReq) q('#cff_required').checked = /checked/.test(mReq[1]);
  const mShow = h.match(/id="cff_show"([^>]*)>/); if (mShow) q('#cff_show').checked = /checked/.test(mShow[1]);
  const mOpts = h.match(/<textarea id="cff_opts"[\s\S]*?>([\s\S]*?)<\/textarea>/); if (mOpts) q('#cff_opts').value = mOpts[1];
  return { html: h, q };
}
const submit = () => sandbox.saveCfField({ preventDefault() {} });

/* ---- 种子：账套 + 客户 + 供应商 + 商品 ---- */
const uid = await S.createUser(db, { email: 'boss@mbbm.asia', name: '松涛', biz_name: '松涛机械', pass_hash: 'x' });
db.prepare(`INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,created_at) VALUES(?,?,?,?,?,?,?)`)
  .bind(O, '松涛机械', 'company', uid, 'opened', Date.now(), Date.now()).run();
db.prepare(`INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(?,?,?,?)`).bind(O, uid, 'owner', Date.now()).run();
TOKEN = await S.createSession(db, uid, O);
sandbox.localStorage.setItem('erp_token', TOKEN);
if (APP.state) { APP.state.token = TOKEN; APP.state.workspace_id = O; }
await call('POST', '/api/warehouses', { name: '中心库' });
await call('POST', '/api/products', { name: '液压滤芯', unit: '个', sale_price: 50, cost_price: 30 });
await call('POST', '/api/customers', { name: '山东机械厂', contact: '王经理', phone: '13800000001' });
await call('POST', '/api/suppliers', { name: '宁波密封件厂', phone: '13800000003' });
const pid = (await call('GET', '/api/products?pageSize=50')).data.rows[0].id;

/* ============ [1] 定义页首次渲染（空态） ============ */
console.log('\n[1] 系统管理 · 自定义字段页渲染');
let r = await render('renderCustomFields');
t('渲染无异常', !r.err, r.err || '');
t('发出 GET /api/custom-fields', r.reqs.some(x => x.includes('GET /api/custom-fields')), JSON.stringify(r.reqs));
t('空态提示 + 新增按钮', /暂无自定义字段/.test(r.html) && /新增字段/.test(r.html));
t('三 Tab 齐全（商品/客户/供应商 0）', /商品 \(0\)/.test(r.html) && /客户 \(0\)/.test(r.html) && /供应商 \(0\)/.test(r.html));
t('渲染无接口报错', (r.apiErr || []).length === 0, JSON.stringify(r.apiErr));

/* ============ [2] 弹窗建字段（商品 tab） ============ */
console.log('\n[2] openCfModal → saveCfField 新建字段');
sandbox.openCfModal();
let m = parseModal();
t('弹窗含 key/label/type/sort 控件', ['#cff_key', '#cff_label', '#cff_type', '#cff_sort'].every(s => m.html.includes('id="' + s.slice(1) + '"')));
t('新建态 key 可编辑（无 disabled）', /id="cff_key"[^>]*disabled/.test(m.html) === false);
t('select 选项区默认隐藏', /cff_opts_wrap[^>]*display:none/.test(m.html));
m.q('#cff_key').value = 'warranty_months';
m.q('#cff_label').value = '保修月数';
m.q('#cff_type').value = 'int';
m.q('#cff_sort').value = '10';
m.q('#cff_required').checked = true;
m.q('#cff_show').checked = true;
await submit();
let defsNow = await defsOf('product');
let d1 = defsNow.find(x => x.key === 'warranty_months');
t('POST 落库成功（key/label）', !!d1 && d1.label === '保修月数', JSON.stringify(defsNow));
t('落库 required / show_in_list / sort_order=10', !!d1 && !!d1.required && !!d1.show_in_list && Number(d1.sort_order) === 10, JSON.stringify(d1));
r = await render('renderCustomFields');
t('保存后自动重渲染，表格出现该字段', /保修月数/.test(r.html) && /warranty_months/.test(r.html) && /商品 \(1\)/.test(r.html));

console.log('\n[2b] 非法标识被前端拦截');
sandbox.openCfModal();
m = parseModal();
m.q('#cff_key').value = 'Bad-Key';
m.q('#cff_label').value = '坏键';
await submit();
t('非法 key 未落库（仍 1 条）', (await defsOf('product')).length === 1);
sandbox.openCfModal();
m = parseModal();
m.q('#cff_key').value = 'ok_key';
m.q('#cff_label').value = '';
await submit();
t('空显示名未落库（仍 1 条）', (await defsOf('product')).length === 1);

/* ============ [3] 商品列表列联动 ============ */
console.log('\n[3] 商品列表列联动');
await call('PUT', `/api/entities/product/${pid}/attrs`, { attrs: { warranty_months: 24 } });
r = await render('renderProducts');
t('商品列表表头出现「保修月数」列', /保修月数/.test(r.html));
t('单元格渲染 24', /<td>24<\/td>/.test(r.html));
t('渲染无接口报错 / 无 console.error', (r.apiErr || []).length === 0 && uiErrLog.length === 0, JSON.stringify([r.apiErr, uiErrLog]));

/* ============ [3b] 商品弹窗读写闭环 ============ */
console.log('\n[3b] 商品弹窗读写闭环（openProductModal → saveProduct）');
const pRow = (await call('GET', '/api/products?pageSize=50')).data.rows[0];
htmlLog.length = 0; captured.clear(); reqLog.length = 0;
await sandbox.editProduct(pid);        // 真实入口：editProduct 会先置 state.editing=id 再开弹窗
await new Promise(res => setTimeout(res, 60));   // openProductModal 在 editProduct 内未被 await，等其异步渲染完成
const pmHtml = captured.get('#modalBox') || '';
t('商品弹窗渲染自定义字段并回填 24', /cf_warranty_months/.test(pmHtml) && /value="24"/.test(pmHtml), '');
document.querySelector('#p_name').value = '液压滤芯';
document.getElementById('cf_warranty_months').value = '36';
await sandbox.saveProduct({ preventDefault() {} });
const attrsP = (await call('GET', `/api/entities/product/${pid}/attrs`)).data.attrs;
t('saveProduct 落库自定义字段 36', Number(attrsP.warranty_months) === 36, JSON.stringify(attrsP));

/* ============ [4] 客户字段 + 往来单位列表列 ============ */
console.log('\n[4] 客户字段 + 往来单位列表列');
sandbox.cfSwitchTab('customer');
r = await render('renderCustomFields');
t('切到客户 tab 渲染成功', /客户 \(0\)/.test(r.html), '');
sandbox.openCfModal();
m = parseModal();
m.q('#cff_key').value = 'settle_period';
m.q('#cff_label').value = '结算周期';
m.q('#cff_type').value = 'select';
m.q('#cff_opts').value = '月结\n季结\n现结';
m.q('#cff_show').checked = true;
m.q('#cff_sort').value = '5';
await submit();
const cdefs = await defsOf('customer');
t('客户字段 select 落库（含 3 选项）', cdefs.length === 1 && cdefs[0].key === 'settle_period' && cdefs[0].options.length === 3, JSON.stringify(cdefs));
const cid = (await call('GET', '/api/customers')).data.rows[0].id;
await call('PUT', `/api/entities/customer/${cid}/attrs`, { attrs: { settle_period: '季结' } });
r = await render('renderParties');
t('往来单位表头出现「结算周期」', /结算周期/.test(r.html));
t('客户行单元格渲染「季结」', /季结/.test(r.html));
t('商品字段不串到往来单位', !/保修月数/.test(r.html));
t('渲染无接口报错', (r.apiErr || []).length === 0, JSON.stringify(r.apiErr));

/* ============ [4b] 往来单位弹窗写闭环 ============ */
console.log('\n[4b] 往来单位弹窗写闭环（openPartyModal → saveParty）');
sandbox.cfSwitchTab('supplier');
await sandbox.renderCustomFields();
await new Promise(res => setTimeout(res, 30));
sandbox.openCfModal();
m = parseModal();
m.q('#cff_key').value = 'pay_terms';
m.q('#cff_label').value = '付款条件';
m.q('#cff_type').value = 'text';
m.q('#cff_show').checked = true;
m.q('#cff_sort').value = '20';
await submit();
t('供应商字段落库（pay_terms）', (await defsOf('supplier')).some(x => x.key === 'pay_terms'));
const sup = (await call('GET', '/api/suppliers')).data.rows[0];
htmlLog.length = 0; captured.clear(); reqLog.length = 0;
await sandbox.openPartyModal('supplier', sup);
const pvHtml = captured.get('#modalBox') || '';
t('往来单位弹窗渲染「付款条件」控件', /cf_pay_terms/.test(pvHtml) && /付款条件/.test(pvHtml));
document.querySelector('#pa_name').value = '宁波密封件厂';
document.getElementById('cf_pay_terms').value = '月结60天';
await sandbox.saveParty({ preventDefault() {} }, 'supplier');
const sat = (await call('GET', `/api/entities/supplier/${sup.id}/attrs`)).data.attrs;
t('saveParty 落库付款条件', sat.pay_terms === '月结60天', JSON.stringify(sat));

/* ============ [5] CRM 客户档案抽屉 ============ */
console.log('\n[5] CRM 客户档案抽屉');
r = await render('renderCrm');
t('CRM 主页面渲染无异常', !r.err, r.err || '');
await sandbox.openCrmCustomer(cid);
const drawerAll = htmlLog.join('\n');
t('抽屉出现「结算周期」自定义字段块', /🧰 自定义字段/.test(drawerAll) && /结算周期/.test(drawerAll));
t('抽屉含 cf_settle_period 控件且回填「季结」', /cf_settle_period/.test(drawerAll) && /季结/.test(drawerAll));
t('抽屉含独立保存按钮 saveCrmAttrs', /saveCrmAttrs\(\)/.test(drawerAll));
document.getElementById('cf_settle_period').value = '现结';
await sandbox.saveCrmAttrs();
const attrs5 = (await call('GET', `/api/entities/customer/${cid}/attrs`)).data.attrs;
t('saveCrmAttrs 写入成功（现结）', attrs5.settle_period === '现结', JSON.stringify(attrs5));

/* ============ [6] 编辑既有字段（key 锁定）与删除 ============ */
console.log('\n[6] 编辑与删除定义');
sandbox.cfSwitchTab('product');       // cfTabCur 是 vm 内 let，必须走函数切换
APP.state._cfDefs = {};
await sandbox.renderCustomFields();
await new Promise(res => setTimeout(res, 30));
sandbox.openCfModal('warranty_months');
m = parseModal();
t('编辑态 key 不可改（disabled）+ 回填原值', /id="cff_key"[^>]*disabled/.test(m.html) && /value="warranty_months"/.test(m.html));
t('编辑态类型/必填/列表/排序回填', /value="int" selected/.test(m.html) && /id="cff_required" checked/.test(m.html) && /id="cff_show" checked/.test(m.html) && /id="cff_sort"[^>]*value="10"/.test(m.html));
t('沙箱回放校验：key 只读且值为 warranty_months', m.q('#cff_key').disabled === true && m.q('#cff_key').value === 'warranty_months');
m.q('#cff_label').value = '保修期(月)';
await submit();
const defsEdit = await defsOf('product');
t('编辑保存生效（改名、key 不变、仍 1 条）', defsEdit.length === 1 && defsEdit[0].key === 'warranty_months' && defsEdit[0].label === '保修期(月)', JSON.stringify(defsEdit));
r = await render('renderProducts');
t('列表列标题跟随改名（保修期(月)）', /保修期\(月\)/.test(r.html));

await sandbox.delCfField('warranty_months');       // 沙箱 confirm 返回 true
const defsDel = await defsOf('product');
t('删除定义成功（product 归零）', defsDel.length === 0, JSON.stringify(defsDel));
const attrsAfter = (await call('GET', `/api/entities/product/${pid}/attrs`)).data.attrs;
t('级联清空该字段值', !attrsAfter.warranty_months, JSON.stringify(attrsAfter));
r = await render('renderProducts');
t('删定义后商品列表该列消失', !/保修期\(月\)/.test(r.html) && !/保修月数/.test(r.html));
t('商品列表主表格仍在（未破坏）', r.html.length > 1500 && /液压滤芯/.test(r.html), `len=${r.html.length}`);
t('删除后列表无接口报错', (r.apiErr || []).length === 0, JSON.stringify(r.apiErr));

console.log(`\n===== v3.45 UI 全链路 smoke：通过 ${pass} / 失败 ${fail} =====`);
if (fail) process.exit(1);
