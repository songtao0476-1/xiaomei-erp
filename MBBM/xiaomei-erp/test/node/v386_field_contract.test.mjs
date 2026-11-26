// v3.86 写操作字段契约 + 往来单位批量导入真实落库回归
// 运行： node test/node/v386_field_contract.test.mjs
//
// 背景：v3.85 的全量写路由体检用的是「通用 body」，只保证不 5xx / 不假绿，
// 抓不到「200 成功但写错表」这种静默数据错误。本轮改为按源码字段契约造数 +
// 查库核对，一次炸出 /api/parties/bulk 的双重错配：
//   ① 位置：前端把 table 放 body，后端只读 url.searchParams.get('table')；
//   ② 单复数：前端 UI 用 customer/supplier，后端只认 customers/suppliers。
// 结果：选「供应商」导入返回 200 / imported:1，数据全写进 customers 表，
// 连权限校验（sales 而非 purchase）与实时通知都走错模块，且不报任何错。
//
// 修复：store 导出 normalizePartyTable 作单一真相源（4 值归一 + 白名单），
// 路由兼容 query/body 双通道并据此定权限与通知，前端 URL 带复数 ?table=。
// 护栏：通用「query 参数位置错配」扫描 + 归一/双通道静态断言 + 变异自测。
// 断言不写死旧数字，只设数量下限防「只测 2 条也全绿」。
import { readFileSync } from 'node:fs';
import { makeD1, applyFullSchema, sqlDiagnostics, clearSqlDiagnostics } from './d1.mjs';
import * as S from '../../worker/src/store.js';
import worker from '../../worker/src/index.js';

let pass = 0, fail = 0;
const t = (n, c, extra = '') => {
  if (c) { pass++; console.log(`  ✅ ${n}`); }
  else { fail++; console.log(`  ❌ ${n} ${String(extra).slice(0, 360)}`); }
};
const read = rel => readFileSync(new URL('../../' + rel, import.meta.url), 'utf8');
const J = x => JSON.stringify(x);
const IDX = read('worker/src/index.js');
const STORE = read('worker/src/store.js');
const HTML = read('web/index.html');

const FILES = { put: async () => {}, list: async () => ({ objects: [] }), get: async () => null, delete: async () => {} };
const uid = 1, O = 86, wid = 1, p1 = 1, p2 = 2, cid = 1, sid = 1, mid = 1;
const serverErrors = [];

function ins(db, table, obj) {
  const cols = new Set(db.raw.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name));
  const keys = Object.keys(obj).filter(k => cols.has(k));
  if (!keys.length) return;
  try {
    db.prepare(`INSERT INTO ${table}(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`)
      .bind(...keys.map(k => obj[k])).run();
  } catch (e) { serverErrors.push(`seed ${table}: ${e.message}`); }
}
function fresh() {
  const db = makeD1(); applyFullSchema(db);
  const now = Date.now();
  ins(db, 'users', { id: uid, email: 'seed@mbbm.asia', name: '种子', pass_hash: 'x', created_at: now });
  ins(db, 'workspaces', { id: O, name: '字段契约账套', type: 'company', owner_user_id: uid, status: 'opened', opened_at: now, created_at: now });
  ins(db, 'workspace_members', { workspace_id: O, user_id: uid, role: 'owner', joined_at: now });
  ins(db, 'warehouses', { id: wid, owner: O, name: '总仓', code: 'WH1', created_at: now });
  ins(db, 'products', { id: p1, owner: O, name: '液压滤芯', sku: 'TB-1', unit: '个', sale_price: 50, cost_price: 30, created_at: now });
  ins(db, 'products', { id: p2, owner: O, name: '油封', sku: 'TB-2', unit: '个', sale_price: 20, cost_price: 10, created_at: now });
  ins(db, 'inventory', { owner: O, product_id: p1, warehouse_id: wid, qty: 500 });
  ins(db, 'customers', { id: cid, owner: O, name: '甲机械厂', created_at: now });
  ins(db, 'suppliers', { id: sid, owner: O, name: '乙供应商', created_at: now });
  ins(db, 'categories', { id: 1, owner: O, name: '配件', created_at: now });
  ins(db, 'members', { id: mid, owner: O, name: '会员甲', phone: '13800000000', points: 0, balance: 0, created_at: now });
  const env = { DB: db, FILES, ASSETS: { fetch: async () => new Response('nf', { status: 404 }) }, AI: null, AI_MODEL: '', AI_FALLBACK: '' };
  return { db, env };
}
async function call(path, method, body, query = '') {
  const { db, env } = fresh();
  let token;
  try { token = await S.createSession(db, uid, O); }
  catch (e) { serverErrors.push('session: ' + e.message); return { s: 599, d: {}, db }; }
  const init = { method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token } };
  if (method !== 'DELETE' && body !== undefined) init.body = JSON.stringify(body);
  let res, raw = '';
  try { res = await worker.fetch(new Request('https://erp.mbbm.asia' + path + query, init), env); raw = await res.text(); }
  catch (e) { serverErrors.push(`${method} ${path}: ${e.message}`); return { s: 599, d: {}, db }; }
  let d = {}; try { d = JSON.parse(raw); } catch { d = { raw: raw.slice(0, 160) }; }
  return { s: res.status, d, db };
}
const countIn = (db, table, name) =>
  db.raw.prepare(`SELECT COUNT(*) n FROM ${table} WHERE owner=? AND name=?`).get(O, name)?.n || 0;

clearSqlDiagnostics();

// ============================================================ A 四类 table × 双通道真实落库
console.log('\n--- A) 往来单位批量导入：四类 table × query/body 双通道，逐组查库 ---');
const channels = [
  ['body', 'customer', 'customers'], ['body', 'supplier', 'suppliers'],
  ['body', 'customers', 'customers'], ['body', 'suppliers', 'suppliers'],
  ['query', 'customer', 'customers'], ['query', 'supplier', 'suppliers'],
  ['query', 'customers', 'customers'], ['query', 'suppliers', 'suppliers'],
];
for (const [ch, value, expect] of channels) {
  const name = `导入-${ch}-${value}`;
  const rows = [{ name, contact: '王', phone: '13700000001' }];
  const r = ch === 'body'
    ? await call('/api/parties/bulk', 'POST', { table: value, rows })
    : await call('/api/parties/bulk', 'POST', { rows }, '?table=' + value);
  const cn = countIn(r.db, 'customers', name), sn = countIn(r.db, 'suppliers', name);
  const right = expect === 'customers' ? (cn === 1 && sn === 0) : (sn === 1 && cn === 0);
  t(`${ch} table=${value} → 200 且只落 ${expect} 表`, r.s === 200 && r.d.ok === true && right,
    J({ status: r.s, data: r.d, customers: cn, suppliers: sn }));
}
for (const bad of ['users', 'products', 'customer_typo']) {
  const r = await call('/api/parties/bulk', 'POST', { rows: [{ name: '非法-' + bad }] }, '?table=' + bad);
  t(`显式非法 table=${bad} → 400 且不落库`, r.s === 400 &&
    countIn(r.db, 'customers', '非法-' + bad) === 0 && countIn(r.db, 'suppliers', '非法-' + bad) === 0,
    J({ status: r.s, data: r.d }));
}
{
  const r = await call('/api/parties/bulk', 'POST', { rows: [{ name: '不带-table' }] });
  t('完全不传 table 仍兼容旧客户端（默认客户表）',
    r.s === 200 && countIn(r.db, 'customers', '不带-table') === 1 && countIn(r.db, 'suppliers', '不带-table') === 0,
    J({ status: r.s, data: r.d }));
}

// ============================================================ B 归一函数与路由契约
console.log('\n--- B) 归一函数、双通道、权限/通知口径 ---');
t('normalizePartyTable 四个历史值全部归一',
  S.normalizePartyTable('customer') === 'customers' && S.normalizePartyTable('supplier') === 'suppliers' &&
  S.normalizePartyTable('customers') === 'customers' && S.normalizePartyTable('suppliers') === 'suppliers');
t('归一容忍大小写与首尾空白',
  S.normalizePartyTable(' Supplier ') === 'suppliers' && S.normalizePartyTable('CUSTOMER') === 'customers');
t('非法/空值一律 null（不静默回落到某张表）',
  ['users', '', null, undefined, 0, {}, 'customer;drop'].every(v => S.normalizePartyTable(v) === null));
t('store 导出归一函数且 index 确实 import',
  /export function normalizePartyTable\(/.test(STORE) &&
  /bulkImportProducts, bulkImportParties, normalizePartyTable,/.test(IDX));
t('bulkImportParties 自身也走归一（其它调用方不会写错表）',
  /export async function bulkImportParties[\s\S]{0,260}const t = normalizePartyTable\(table\)/.test(STORE) &&
  /createParty\(db, t, owner/.test(STORE));
t('路由同时读 query 与 body，且缺省仍按客户',
  /url\.searchParams\.get\('table'\) \|\| \(b && b\.table\) \|\| 'customers'/.test(IDX));
t('权限与实时通知都基于归一后的 table',
  /const perm = table === 'suppliers' \? 'purchase' : 'sales'/.test(IDX) &&
  /notify\(env, wsid, table === 'suppliers' \? 'suppliers' : 'customers'\)/.test(IDX));
t('前端 URL 带复数 ?table=（与后端 query 契约对齐）',
  /post\('\/api\/parties\/bulk\?table='\+\(partiesBulkType==='supplier'\?'suppliers':'customers'\)/.test(HTML));
t('前端仍保留 body.table 兼容旧缓存', /\{table:partiesBulkType,rows:/.test(HTML));

// ============================================================ C 通用护栏：query/body 位置错配
console.log('\n--- C) 通用静态护栏：写路由 query 参数不得只在 body 里传 ---');
// 后端：每个写路由块里 searchParams.get('X') 的参数名
function backendWriteQueryParams() {
  const out = new Set(), lines = IDX.split('\n');
  for (let k = 0; k < lines.length; k++) {
    if (!/method === '(POST|PUT|DELETE|PATCH)'/.test(lines[k]) || !/if \(/.test(lines[k])) continue;
    let depth = 0, started = false, buf = [];
    for (let j = k; j < Math.min(k + 45, lines.length); j++) {
      const l = lines[j]; buf.push(l);
      const c = l.replace(/'[^']*'|"[^"]*"|`[^`]*`/g, '');
      depth += c.split('{').length - 1 - (c.split('}').length - 1);
      if (c.includes('{')) started = true;
      if (started && depth <= 0) break;
    }
    for (const m of buf.join('\n').matchAll(/searchParams\.get\('([A-Za-z_]\w*)'\)/g)) out.add(m[1]);
  }
  return out;
}
const bq = backendWriteQueryParams();
// 🔴 不能用「后端 query 参数 ∩ 前端 body key」判定：本例前端 URL 是拼接的
// （'/api/parties/bulk?table='+(...)），要求 URL 后紧跟逗号的 body 正则匹配不到，
// 交集恒空 ⇒ 护栏假绿。改为「后端写路由读的每个 query 参数都必须在前端 URL
// 字面出现」：修复前 table 必然缺失，真能抓到缺陷。
const OPTIONAL_QUERY = ['op']; // 审批操作人为可选参数，Web 端不传；其余一律必在 URL 出现
const placementGuard = (src, allow = OPTIONAL_QUERY) => {
  const q = new Set();
  for (const m of src.matchAll(/[?&]([A-Za-z_]\w*)=/g)) q.add(m[1]);
  return [...bq].every(x => q.has(x) || allow.includes(x));
};
t(`后端写路由读 ${bq.size} 个 query 参数（>5 才说明提取在工作）`, bq.size > 5, J([...bq]));
t('白名单仅含 op，table 绝不能被豁免（防无差别中性化）',
  OPTIONAL_QUERY.length === 1 && OPTIONAL_QUERY[0] === 'op' && !OPTIONAL_QUERY.includes('table'));
t('所有必传 query 参数都能在前端 URL 字面找到（位置错配护栏）', placementGuard(HTML),
  J([...bq].filter(x => !new Set([...HTML.matchAll(/[?&]([A-Za-z_]\w*)=/g)].map(m => m[1])).has(x))));
const noQueryHtml = HTML.replace("post('/api/parties/bulk?table='", "post('/api/parties/bulk'");
t('[变异] 前端改回不带 ?table= 必须报红（修复前形态）', !placementGuard(noQueryHtml));
t('[变异] 前端复数 query 契约被删必须报红',
  !/post\('\/api\/parties\/bulk\?table='/.test(noQueryHtml));
t('[变异] 把 table 塞进白名单会掩盖缺陷（故白名单必须锁死）',
  placementGuard(noQueryHtml, ['op', 'table']));
t('[变异] 归一函数换成直传必须报红',
  !/const t = normalizePartyTable\(table\)/.test(STORE.replace('const t = normalizePartyTable(table);', 'const t = table;')));
t('[变异] 路由去掉 body 回退必须报红',
  !/\(b && b\.table\) \|\| 'customers'/.test(IDX.replace(" || (b && b.table) || 'customers'", " || 'customers'")));
t('[变异] 权限改回固定 sales 必须报红',
  !/const perm = table === 'suppliers' \? 'purchase' : 'sales'/.test(IDX.replace("const perm = table === 'suppliers' ? 'purchase' : 'sales';", "const perm = 'sales';")));

// ============================================================ D 字段级写路由抽查
console.log('\n--- D) 字段级真实造数抽查（前端契约字段 / 独立账套 / 零 5xx） ---');
const FIELD_BODY = {
  name: '字段造数', title: '字段造数', code: 'FC1', sku: 'FC1', machine_no: 'FC1',
  contact: '李经理', phone: '13900000000', industry: '工程机械',
  warehouse_id: wid, warehouseId: wid, product_id: p1, productId: p1,
  customer_id: cid, supplier_id: sid, party_id: cid, member_id: mid,
  alt_product_id: p2, category_id: 1, id: 1,
  qty: 2, initQty: 2, price: 10, amount: 20, total: 20, cost_price: 5, sale_price: 10,
  items: [{ product_id: p1, qty: 2, price: 10, cost_price: 5, warehouse_id: wid }],
  rows: [{ name: '字段造数行', product_id: p1, qty: 2, initQty: 2, warehouseId: wid }],
  ids: [1], status: 'draft', kind: 'customer', type: 'customer', scope: 'customer',
  table: 'customers', ref_type: 'sale', reason: '字段造数', note: '字段造数',
  from: 0, to: Date.now(), ym: '2026-11', year: 2026, month: 11,
};
const PROBES = [
  '/api/warehouses', '/api/categories', '/api/products', '/api/parties/bulk',
  '/api/inventory/adjust', '/api/returns', '/api/purchase-returns', '/api/transfers',
  '/api/stocktakes', '/api/serials', '/api/combos', '/api/assemble-orders',
  '/api/payments', '/api/invoices', '/api/coupons', '/api/promotions',
  '/api/members', '/api/borrows', '/api/pickings', '/api/service-orders',
  '/api/supplier-quotes', '/api/machines', '/api/price-tiers', '/api/goals',
];
let ok2xx = 0, f5xx = 0, fake2xx = 0;
for (const path of PROBES) {
  const r = await call(path, 'POST', FIELD_BODY);
  if (r.s >= 500) { f5xx++; serverErrors.push(`${r.s} POST ${path} ${J(r.d).slice(0, 120)}`); }
  else if (r.s >= 200 && r.s < 300) {
    if (r.d && (r.d.error || r.d.ok === false || r.d.success === false)) fake2xx++;
    else ok2xx++;
  }
}
t(`抽查 ${PROBES.length} 条创建类写路由（清单非空）`, PROBES.length >= 20);
t('字段级造数零 5xx', f5xx === 0, J(serverErrors.slice(-4)));
t('字段级造数零 2xx 假绿', fake2xx === 0);
t(`字段给全后至少有 8 条真实 2xx（实测 ${ok2xx}）`, ok2xx >= 8);
t('SQL 安装/执行诊断为空', sqlDiagnostics().length === 0, J(sqlDiagnostics().slice(0, 3)));
t('无服务端异常', serverErrors.length === 0, J(serverErrors.slice(0, 3)));

console.log('\n--- 汇总 ---');
// 汇总格式必须与基线其它用例一致：成功路径下不得出现 ❌（验收脚本按该字符判异常）
console.log(`===== v3.86 字段契约与批量导入：${pass} 通过 / ${fail} 失败（共 ${pass + fail}）=====`);
if (serverErrors.length) console.log('  服务端异常:', serverErrors.slice(0, 5));
process.exit(fail ? 1 : 0);
