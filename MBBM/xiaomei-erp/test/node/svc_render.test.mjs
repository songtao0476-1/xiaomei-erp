// 工程机械行业页 渲染冒烟（防白屏/防 undefined）
// 取 index.html 末段行业扩展脚本块整体，注入依赖后在 stub DOM 执行三页渲染，断言产出关键 HTML。
import { readFileSync } from 'node:fs';

const HTML = readFileSync(new URL('../../web/index.html', import.meta.url), 'utf8');
let pass = 0, fail = 0;
const t = (n, c, extra = '') => { if (c) { pass++; console.log(`  ✅ ${n}`); } else { fail++; console.log(`  ❌ ${n} ${extra}`); } };

// 提取「工程机械行业扩展页」所在 script 及其后的所有内联 script 内容
const marker = '工程机械行业扩展页';
const mRE = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g;
const blocks = [];
let m, started = false;
while ((m = mRE.exec(HTML)) !== null) {
  if (m[1].indexOf(marker) >= 0) started = true;
  if (started) blocks.push(m[1]);
}
if (!blocks.length) { console.error('未找到行业扩展块'); process.exit(1); }
const block = blocks.join('\n');

const captured = {};
function makeEl(sel) {
  return {
    _sel: sel,
    set innerHTML(v) { captured[sel] = v; },
    get innerHTML() { return captured[sel] || ''; },
    value: '', textContent: '', style: {}, dataset: {},
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    children: [], querySelector: () => null, querySelectorAll: () => [],
    appendChild() {}, remove() {}, focus() {}, select() {}, addEventListener() {},
    selectedOptions: [{ value: '', dataset: {} }],
  };
}
const els = {};
const $ = (sel) => (els[sel] = els[sel] || makeEl(sel));
$('#content'); $('#modalBox'); // 预置两个主容器

// mock 依赖
const state = {
  token: '', page: '', cache: { categories: [], warehouses: [{ id: 1, name: '中心库' }], products: [], customers: [{ id: 1, name: '内蒙宏远' }] },
  _mModels: [{ id: 1, name: 'ZE215E', brand: '中联重科', mtype: '挖掘机', fit_count: 3, machine_count: 1 }],
  _machines: [], _svcRows: [],
};
const get = async (p) => {
  if (p.startsWith('/api/machine-models')) return { rows: state._mModels };
  if (p.startsWith('/api/parts/fit-model')) return { rows: [{ id: 1, name: '液压滤芯', sku: 'F-1', std_qty: 2, sale_price: 200 }] };
  if (p.startsWith('/api/products')) return { rows: [{ id: 9, name: '机油', sku: 'OIL' }] };
  if (p.startsWith('/api/customers')) return { rows: state.cache.customers };
  if (p.startsWith('/api/machines/history')) return { rows: [] };
  if (p.startsWith('/api/machines')) return { rows: [{ id: 1, machine_no: 'ZE215E-0176', model_name: 'ZE215E', chassis_no: 'CLZ01', engine_no: '', year: '2023', customer_id: 1, customer_name: '内蒙宏远', status: 'sold', wh_name: null, mtype: '挖掘机' }], total: 1, page: 1 };
  if (p.startsWith('/api/service-orders')) return { rows: [{ id: 1, code: 'WO-20260908-001', stype: 'repair', customer_name: '内蒙宏远', machine_no: 'ZE215E-0176', model_name: 'ZE215E', fault_desc: '换斗齿', parts_total: 300, labor_fee: 200, total: 500, status: 'progress', created_at: Date.now() }], total: 1, page: 1 };
  if (p.startsWith('/api/warehouses')) return { rows: state.cache.warehouses };
  return { rows: [] };
};
const post = async () => ({ ok: true });
const put = async () => ({ ok: true });
const del = async () => ({ ok: true });
const ensureBase = async () => {};
const ensureCustomers = async () => { if (!state.cache.customers.length) state.cache.customers = [{ id: 1, name: '内蒙宏远' }]; };
const renderNav = () => {};
const toast = () => {};
const toastErr = () => {};
const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const money = (v) => '¥' + (Number(v) || 0).toFixed(2);
const num = (v) => Number(v || 0).toLocaleString();
const fmtTime = () => '2026-09-08 10:00';
const fmtDay = () => '2026-09-08';
const confirm = () => true;
// v3.61：前端金额容差改为全局 FX（由 /api/me 下发，见 web/index.html），渲染样机需注入
const FX = { moneyEps: 0.005, invEps: 1e-6, today: '2026-09-08', tzOffset: 480 };
const debounce = (fn) => (...a) => fn(...a);
const openModal = () => {};
const closeModal = () => {};
const loadModels = async () => { state._mModels = [{ id: 1, name: 'ZE215E', brand: '中联重科', mtype: '挖掘机', fit_count: 3, machine_count: 1 }]; };

// 组装并执行整个追加块（其中函数为顶层声明，执行后可在同作用域调用）
const src = `(function(){
  ${block}
  globalThis.__fn = { renderModels, renderMachines, renderService, loadModels };
})();`;

try {
  // v3.80：行业块里部分渲染函数会读 window.__sysCur（币种），沙箱需注入 window（空对象走默认 ¥）。
  const factory = new Function('state', 'get', 'post', 'put', 'del', 'ensureBase', 'ensureCustomers', 'renderNav', 'toast', 'toastErr', 'esc', 'money', 'num', 'fmtTime', 'fmtDay', 'confirm', 'FX', 'debounce', 'openModal', 'closeModal', '$', 'window', src);
  factory(state, get, post, put, del, ensureBase, ensureCustomers, renderNav, toast, toastErr, esc, money, num, fmtTime, fmtDay, confirm, FX, debounce, openModal, closeModal, $, {});
} catch (e) {
  console.error('加载行业块失败', e.message);
  process.exit(1);
}

try {
  await globalThis.__fn.renderModels();
  t('机型页渲染无异常且含机型名', (captured['#content'] || '').includes('ZE215E') && (captured['#content'] || '').includes('机型字典'));
} catch (e) { t('机型页渲染', false, e.message); }
try {
  await globalThis.__fn.renderMachines();
  const c = captured['#content'] || '';
  t('整机页渲染含机号', c.includes('ZE215E-0176') && c.includes('整机档案'));
  t('整机页含客户/机型', c.includes('内蒙宏远') && c.includes('ZE215E'));
} catch (e) { t('整机页渲染', false, e.message); }
try {
  await globalThis.__fn.renderService();
  const c = captured['#content'] || '';
  t('工单页渲染含单号', c.includes('WO-20260908-001') && c.includes('售后工单'));
  t('工单页含金额与状态', c.includes('500') && (c.includes('维修中') || c.includes('progress')));
} catch (e) { t('工单页渲染', false, e.message); }

console.log(`\n===== 工程机械行业页渲染冒烟：${pass} 通过 / ${fail} 失败 =====`);
if (fail) process.exitCode = 1;
