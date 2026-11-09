// v3.85 全量写路由体检 + 500/假绿回归
// 运行： node test/node/v385_write_routes.test.mjs
//
// 背景：v3.84 把 GET 路由全量体检做完，但 117 个固定 + 98 个动态写路由从未被
// 系统性打过。从 index.js 自动枚举、每条用独立账套（makeD1 + applyFullSchema）
// 真实 worker.fetch 打一遍，炸出：
//   ① POST /api/machines 缺 machine_no ⇒ NOT NULL 冒泡 500（客户端只看 status）；
//      同根因还有 PUT /api/machines/:id 把机号改空。
//   ② 8 个写路由用 json() 直接吞掉 store 的 {error} / {ok:false}，返回 200。
//      Web 的 api() 能捕 ok===false，但小程序/安卓只看 HTTP status ⇒
//      界面提示「已保存」而库里什么都没写，且不报错、日志无异常。
//
// 修复：新增 wr() 写操作统一出口（业务失败一律 400 + 后端中文），
//       machines 提前校验必填。断言不写死旧数字，只设提取数量下限防假绿。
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

const FILES = { put: async () => {}, list: async () => ({ objects: [] }), get: async () => null, delete: async () => {} };
const mkEnv = () => ({ DB: makeD1(), FILES, ASSETS: { fetch: async () => new Response('nf', { status: 404 }) }, AI: null, AI_MODEL: '', AI_FALLBACK: '' });
const serverErrors = [];

// ============================================================ A 全量写路由体检
console.log('\n--- A) 全量写路由体检（源码自动枚举 / 每条独立账套 / 零 5xx） ---');
const fixed = new Map();
for (const m of IDX.matchAll(/p === '(\/api\/[^']+)'\s*&&\s*method === '(POST|PUT|DELETE|PATCH)'/g)) fixed.set(m[1] + '|' + m[2], { p: m[1], method: m[2] });
for (const m of IDX.matchAll(/method === '(POST|PUT|DELETE|PATCH)'\s*&&\s*p === '(\/api\/[^']+)'/g)) fixed.set(m[2] + '|' + m[1], { p: m[2], method: m[1] });
const lines = IDX.split('\n');
const dyn = [];
for (let k = 0; k < lines.length; k++) {
  const mm = lines[k].match(/p\.match\(\/(\^[^\n]*?)\/\)/);
  if (!mm) continue;
  const seg = lines.slice(k, k + 9).join('\n');
  const ms = [...new Set([...seg.matchAll(/method === '(POST|PUT|DELETE|PATCH)'/g)].map(x => x[1]))];
  if (!ms.length) continue;
  let s = mm[1].replace(/^\^/, '').replace(/\$$/, '').replace(/\\\//g, '/');
  s = s.replace(/\(customer\|supplier\)/g, 'customer')
       .replace(/\(\\d\+\)/g, '1').replace(/\\d\+/g, '1')
       .replace(/\(\[a-f0-9\]\+\)/g, 'abc123').replace(/\(\[a-z0-9\]\+\)/g, 'abc')
       .replace(/\([^)]*\|[^)]*\)/g, '1').replace(/\([^)]*\)/g, '1');
  if (!s.startsWith('/api/')) continue;
  for (const mth of ms) dyn.push({ p: s, method: mth });
}
t(`固定写路由提取有效（${fixed.size} ≥ 100）`, fixed.size >= 100);
t(`动态写路由提取有效（${dyn.length} ≥ 80）`, dyn.length >= 80);

const U = 1, O = 85, WID = 1, PID = 1, CID = 1, SID = 1;
function seed(db) {
  db.prepare('INSERT INTO users(id,email,name,pass_hash,created_at) VALUES(?,?,?,?,?)').bind(U, 'v385@mbbm.asia', '写路由体检', 'x', Date.now()).run();
  db.prepare('INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,created_at) VALUES(?,?,?,?,?,?,?)')
    .bind(O, '写路由体检查套', 'company', U, 'opened', Date.now(), Date.now()).run();
  db.prepare('INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(?,?,?,?)').bind(O, U, 'owner', Date.now()).run();
  db.prepare('INSERT INTO warehouses(id,owner,name,created_at) VALUES(?,?,?,?)').bind(WID, O, '总仓', Date.now()).run();
  db.prepare('INSERT INTO products(id,owner,name,sku,unit,sale_price,cost_price,created_at) VALUES(?,?,?,?,?,?,?,?)')
    .bind(PID, O, '液压滤芯', 'TB-1', '个', 50, 30, Date.now()).run();
  db.prepare('INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)').bind(O, PID, WID, 500).run();
  db.prepare('INSERT INTO customers(id,owner,name) VALUES(?,?,?)').bind(CID, O, '甲机械厂').run();
  db.prepare('INSERT INTO suppliers(id,owner,name) VALUES(?,?,?)').bind(SID, O, '乙供应商').run();
}
function bodyOf() {
  return {
    name: '体检', code: 'TB-1', sku: 'TB-1', title: '体检', content: '体检', text: '体检',
    warehouse_id: WID, product_id: PID, customer_id: CID, supplier_id: SID, party_id: CID,
    id: 1, take_id: 1, sale_id: 1, order_id: 1, account_id: 1, emp_id: 1,
    qty: 1, price: 10, cost_price: 5, sale_price: 10, amount: 10, total: 10,
    items: [{ product_id: PID, qty: 1, price: 10, cost_price: 5, warehouse_id: WID }],
    rows: [{ product_id: PID, qty: 1, price: 10 }],
    status: 'draft', kind: 'customer', reason: '体检', note: '体检', remark: '体检',
    category: '体检', unit: '个', phone: '13800000000', email: 't@mbbm.asia',
    from: 0, to: Date.now(), ym: '2026-11', year: 2026, month: 11,
    q: '体检', query: '体检', keyword: '体检', password: '1234', username: 't',
    enabled: 1, value: '{}', settings: {}, config: {}, data: {},
  };
}
clearSqlDiagnostics();
const sweep = { s5xx: [], fake2xx: [], skipped: [], ok: [] };
const SKIP = new Set(['/api/upload']); // 需 multipart 流式上传，探针无该形态 ⇒ 显式标注，不当绿灯
for (const r of [...fixed.values(), ...dyn]) {
  if (SKIP.has(r.p)) { sweep.skipped.push(r.p + ' (需 multipart，探针未覆盖)'); continue; }
  const env = mkEnv(); const db = env.DB; applyFullSchema(db);
  let token;
  try { seed(db); token = await S.createSession(db, U, O); }
  catch (e) { sweep.s5xx.push({ ...r, s: 599, d: 'SEED THROW ' + String(e?.message || e) }); continue; }
  let res, d = null;
  try {
    const init = { method: r.method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token } };
    if (r.method !== 'DELETE') init.body = JSON.stringify(bodyOf());
    res = await worker.fetch(new Request('https://erp.mbbm.asia' + r.p, init), env);
    try { d = await res.json(); } catch { d = null; }
  } catch (e) {
    sweep.s5xx.push({ ...r, s: 599, d: 'THROW ' + String(e?.message || e).slice(0, 160) }); continue;
  }
  if (res.status >= 500) sweep.s5xx.push({ ...r, s: res.status, d: J(d).slice(0, 200) });
  // 🔴 skipped 只有「非空字符串」才是失败标记：/api/products/bulk 的 skipped 是
  // 部分成功时的跳过明细数组（ok:true），不能一刀切当假绿（禁无差别中性化）。
  else if (res.status >= 200 && res.status < 300 && d && typeof d === 'object' &&
           (d.error || d.ok === false || d.ok === 0 || d.success === false ||
            (typeof d.skipped === 'string' && d.skipped.length > 0)))
    sweep.fake2xx.push({ ...r, s: res.status, d: J(d).slice(0, 200) });
  else sweep.ok.push({ ...r, s: res.status });
}
const total = fixed.size + dyn.length;
t(`体检覆盖 ${total} 条写路由（实际打 ${sweep.ok.length + sweep.s5xx.length + sweep.fake2xx.length} 条）`,
  sweep.ok.length + sweep.s5xx.length + sweep.fake2xx.length === total - sweep.skipped.length);
t('全量写路由零 5xx / 零 THROW', sweep.s5xx.length === 0, J(sweep.s5xx.slice(0, 4)));
t('全量写路由零「2xx 带 error/ok:false」假绿', sweep.fake2xx.length === 0, J(sweep.fake2xx.slice(0, 4)));
t('SKIP 仅 /api/upload 且显式标注（不当绿灯）', sweep.skipped.length === 1 && /multipart/.test(sweep.skipped[0]), J(sweep.skipped));
t('完整安装路径无非幂等 SQL 错误', sqlDiagnostics().length === 0, J(sqlDiagnostics().slice(0, 2)));

// ============================================================ B 业务失败必须 4xx + 中文
console.log('\n--- B) 8 处假绿 + machines 500：真实 HTTP 断言 ---');
const sdb = makeD1(); applyFullSchema(sdb);
const senv = { DB: sdb, FILES, ASSETS: { fetch: async () => new Response('nf', { status: 404 }) }, AI: null, AI_MODEL: '', AI_FALLBACK: '' };
const suid = await S.createUser(sdb, { email: 'v385b@mbbm.asia', name: '写路由回归', biz_name: '', pass_hash: 'x' });
const SO = 86;
sdb.prepare('INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,created_at) VALUES(?,?,?,?,?,?,?)')
  .bind(SO, '写路由回归账套', 'company', suid, 'opened', Date.now(), Date.now()).run();
sdb.prepare('INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(?,?,?,?)').bind(SO, suid, 'owner', Date.now()).run();
const stoken = await S.createSession(sdb, suid, SO);
async function call(method, path, payload) {
  try {
    const res = await worker.fetch(new Request('https://erp.mbbm.asia' + path, {
      method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + stoken },
      body: payload !== undefined ? JSON.stringify(payload) : undefined }), senv);
    let d = null; try { d = await res.json(); } catch { d = null; }
    return { s: res.status, d };
  } catch (e) {
    serverErrors.push(`${method} ${path} -> THROW ${String(e?.message || e).slice(0, 160)}`);
    return { s: 599, d: { throw: String(e?.message || e) } };
  }
}
const isCn = x => /[\u4e00-\u9fa5]/.test(String(x || '')) && !/^[a-z_]+$/.test(String(x || ''));
const FAIL_CASES = [
  ['POST', '/api/ai/aliases', { scope: 'product', ref_id: 999999, alias: 'x', raw: '' }, '别名'],
  ['POST', '/api/ai/aliases/forget', { scope: '', ref_id: 0, alias: '' }, '别名不合法'],
  ['POST', '/api/approvals/submit', { ref_type: 'bogus', ref_id: 1 }, '单据类型不支持审批'],
  ['POST', '/api/approvals/review', { id: 999999, approve: true }, '目标不存在'],
  ['POST', '/api/doc-templates', { name: '' }, '模板名称'],
  ['POST', '/api/care/records', { customer_id: 0, content: '回访' }, '请选择客户'],
  ['POST', '/api/customers/999999/credit-limit', { limit: 100 }, '目标不存在'],
  ['DELETE', '/api/goals/999999', undefined, '目标不存在'],
  ['POST', '/api/machines', { name: '整机' }, '请填写机号'],
  ['PUT', '/api/machines/1', { machine_no: '' }, '请填写机号'],
];
for (const [m, p, b, hint] of FAIL_CASES) {
  const r = await call(m, p, b);
  t(`${m} ${p} → 400 + 中文（${hint}）`,
    r.s === 400 && isCn(r.d?.error) && String(r.d.error).includes(hint), J(r));
}
t('服务端无 THROW', serverErrors.length === 0, J(serverErrors.slice(0, 3)));

// ============================================================ C 正常路径不被 wr 误伤
console.log('\n--- C) 正常路径仍 200 且真落库 ---');
const swid = await S.createWarehouse(sdb, SO, '总仓', '');
const spid = await S.createProduct(sdb, SO, { name: '液压滤芯', sku: 'HF-10', unit: '个', sale_price: 50, cost_price: 30 });
const scid = await S.createParty(sdb, 'customers', SO, { name: '甲机械厂' });
const okCases = [
  ['POST', '/api/ai/aliases', { scope: 'product', ref_id: spid, alias: '滤芯别名', raw: '' }],
  ['POST', '/api/ai/aliases/forget', { scope: 'product', ref_id: spid, alias: '滤芯别名' }],
  ['POST', '/api/doc-templates', { name: '报价模板A', ref_type: 'sale', items: [] }],
  ['POST', '/api/care/records', { customer_id: scid, content: '电话回访', contact_way: '电话' }],
  ['POST', '/api/goals', { ym: '2026-11', sale_target: 1000 }],
  ['POST', '/api/customers/' + scid + '/credit-limit', { limit: 5000 }],
  ['POST', '/api/machines', { machine_no: 'XCMG-001' }],
];
for (const [m, p, b] of okCases) {
  const r = await call(m, p, b);
  t(`${m} ${p} → 200 且 ok 为真`, r.s === 200 && (r.d?.ok === true || r.d?.ok === 1 || Number(r.d?.id) > 0), J(r));
}
const gl = await call('GET', '/api/goals?year=2026');
const gid = Array.isArray(gl.d) ? gl.d[0]?.id : (gl.d?.rows || [])[0]?.id;
const del = await call('DELETE', '/api/goals/' + (gid || 1));
t('DELETE /api/goals/:id 目标存在时 → 200（wr 不误伤成功）', del.s === 200 && del.d?.ok === true, J(del));
const ml = await call('GET', '/api/machines');
t('machines 带机号创建真落库', (ml.d?.rows || []).some(x => x.machine_no === 'XCMG-001'), J(ml.d).slice(0, 220));
t('信用额度真写入客户表', Number(sdb.prepare('SELECT credit_limit FROM customers WHERE id=? AND owner=?').bind(scid, SO).first()?.credit_limit) === 5000);
void swid;

// ============================================================ D 静态护栏 + 变异自测
console.log('\n--- D) 静态护栏（防「json 直接吞业务错误」复发） ---');
const ERR_FUNCS = ['clearAlias', 'learnAlias', 'submitApproval', 'reviewApproval',
  'saveDocTemplate', 'saveCareRecord', 'setPartyCreditLimit', 'deleteMonthlyGoal'];
// 这些函数的写路由调用点必须在 3 行内出现 wr()；否则业务错误会重新以 200 返回
const callSiteGuard = src => {
  const ls = src.split('\n'); const bad = [];
  for (const fn of ERR_FUNCS) {
    const re = new RegExp('\\b' + fn + '\\s*\\(');
    ls.forEach((l, i) => {
      if (!re.test(l) || /^\s*\/\//.test(l)) return;
      if (!/\bwr\s*\(/.test(ls.slice(i, i + 3).join('\n'))) bad.push(`${fn} @L${i + 1}`);
    });
  }
  return bad;
};
t('8 个会返回业务错误的 store 函数，写路由调用点均走 wr()', callSiteGuard(IDX).length === 0, J(callSiteGuard(IDX)));
t('[变异] submitApproval 改回 json(await …) 必须报红',
  callSiteGuard(IDX.replace('return wr(await submitApproval(', 'return json(await submitApproval(')).some(x => x.startsWith('submitApproval')));
t('[变异] deleteMonthlyGoal 去掉 !r.ok 检查必须报红',
  callSiteGuard(IDX.replace('if (!r.ok) return wr(r);\n        notify(env, wsid, \'reports\');', 'notify(env, wsid, \'reports\');')).some(x => x.startsWith('deleteMonthlyGoal')));
// wr 必须同时识别 error / skipped / ok:false / ok:0 / success:false
const wrFn = IDX.slice(IDX.indexOf('function wr(r)'), IDX.indexOf('function openStream'));
const wrGuard = src => ['r.error', 'r.skipped', 'r.ok === false', 'r.ok === 0', 'r.success === false']
  .every(k => src.includes(k));
t('wr() 覆盖五类业务失败标记', wrGuard(wrFn), wrFn.slice(0, 200));
t('[变异] wr 去掉 r.skipped 必须报红', !wrGuard(wrFn.replaceAll('r.skipped', 'r.__gone')));
t('[变异] wr 去掉 r.ok === false 必须报红', !wrGuard(wrFn.replace(' || r.ok === false', '')));
// machines 必填校验必须在 create / update 两侧都在（防只修一半）
const machineGuard = src => (src.match(/machine_no_required/g) || []).length >= 2;
t('store 的 createMachine 与 updateMachine 都校验 machine_no', machineGuard(STORE));
t('[变异] 删掉 createMachine 校验必须报红', !machineGuard(STORE.replace(/if \(!data\.machine_no \|\| !String\(data\.machine_no\)\.trim\(\)\) return \{ error: 'machine_no_required' \};/, '')));
// 中文文案从后端给，三端不必各维护一份映射
const SVC = IDX.slice(IDX.indexOf('const SVC_ERR'), IDX.indexOf('function svcErrMsg'));
const NEW_CODES = ['target_not_found', 'machine_no_required', 'bad_ref_type', 'already_pending',
  'not_pending', 'name_required', 'customer_required', 'invalid_alias', 'alias_store_unavailable',
  'invalid', 'alias_too_short', 'invalid_scope', 'ref_not_found', 'same_as_name', 'name_conflict'];
// 注意：验收脚本用 grep -cE "ERR " 判异常，断言文案里别出现该子串
t('业务错误码表补齐 v3.85 全部中文码', NEW_CODES.every(c => new RegExp('\\b' + c + ':').test(SVC)),
  J(NEW_CODES.filter(c => !new RegExp('\\b' + c + ':').test(SVC))));
t('[变异] 删掉 machine_no_required 中文码必须报红',
  !NEW_CODES.every(c => new RegExp('\\b' + c + ':').test(SVC.replace('machine_no_required: \'请填写机号\'', ''))));

console.log('\n--- 汇总 ---');
// 成功路径汇总不得出现 ❌ 字符（验收脚本按该字符判异常）
console.log(`===== v3.85 全量写路由体检：${pass} 通过 / ${fail} 失败（共 ${pass + fail}）=====`);
if (serverErrors.length) console.log('  服务端异常:', serverErrors.slice(0, 5));
process.exit(fail ? 1 : 0);
