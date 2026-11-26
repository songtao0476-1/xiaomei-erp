// v356: 演示账号（一键进入）+ 行业模板自由切换 自测（D1 内存库 + worker.fetch 全链路）
// 运行： node test/node/v356_demo_account.mjs
import { readFileSync, readdirSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';

const worker = (await import(new URL('../../worker/src/index.js', import.meta.url))).default;

/* ---------------- D1 兼容层（沿用既有测试范式 d1.mjs） ---------------- */
const db = makeD1();
applySql(db, readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8'));
const migDir = new URL('../../worker/schema_migrations/', import.meta.url);
for (const f of readdirSync(migDir).filter((x) => x.endsWith('.sql')).sort()) applySql(db, readFileSync(new URL(f, migDir), 'utf8'));

const ENV = {
  DB: db,
  ASSETS: { fetch: async () => new Response('', { status: 404 }) },
  REALTIME: { idFromName: (n) => n, get: () => ({ fetch: async () => new Response('{}') }) },
  JWT_SECRET: 'test-secret',
};

const ctx = { waitUntil() {}, passThroughOnException() {} };
let TOKEN = '';
async function api(method, path, bodyObj, token) {
  const headers = { 'content-type': 'application/json' };
  const t = token ?? TOKEN;
  if (t) headers.authorization = 'Bearer ' + t;
  const req = new Request('https://erp.test' + path, {
    method, headers, body: bodyObj === undefined ? undefined : JSON.stringify(bodyObj),
  });
  const res = await worker.fetch(req, ENV, ctx);
  let j = null;
  try { j = await res.json(); } catch (e) { j = null; }
  return { status: res.status, body: j };
}
const q = (sql, ...a) => { const s = db.raw.prepare(sql); return a.length ? s.get(...a) : s.get(); };
const rows = (sql, ...a) => { const s = db.raw.prepare(sql); return a.length ? s.all(...a) : s.all(); };
const count = (t, w) => q(`SELECT COUNT(*) AS c FROM ${t}${w ? ' WHERE ' + w : ''}`).c;

let pass = 0, failn = 0;
function ok(cond, msg, extra) {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { failn++; console.log('  ✗ ' + msg + (extra ? ' → ' + JSON.stringify(extra) : '')); }
}
const line = (s) => console.log('\n' + s);

/* ============ 1. 演示入口元信息 ============ */
line('1. GET /api/demo（公开元信息）');
const meta = await api('GET', '/api/demo');
ok(meta.status === 200 && meta.body.enabled === true, '演示入口可用');
ok(meta.body.username === 'mbbm', '演示用户名 = mbbm', meta.body);
ok(Array.isArray(meta.body.industries) && meta.body.industries.length >= 5, '可选行业模板 ≥5 个');
console.log('  可选行业：', meta.body.industries.join(' / '));

/* ============ 2. 一键进入演示 ============ */
line('2. POST /api/demo/enter（一键进入演示）');
const enter = await api('POST', '/api/demo/enter', {});
ok(enter.status === 200 && enter.body.ok === true, '一键进入接口 200');
ok(enter.body.created_user === true, '演示账号首次创建');
ok(enter.body.seeded === true, '演示数据已播种');
console.log('  counts =', JSON.stringify(enter.body.counts));
console.log('  opening =', JSON.stringify(enter.body.opening));
ok(enter.body.counts.products > 0, '商品数 > 0');
ok(enter.body.counts.customers === 2 && enter.body.counts.suppliers === 2, '客户/供应商各 2');
ok(enter.body.counts.purchases === 2 && enter.body.counts.sales === 3, '采购 2 单 / 销售 3 单');
ok(enter.body.counts.vouchers >= 5, '已过账凭证 ≥5');
ok((enter.body.warnings || []).length === 0, '无告警', enter.body.warnings);
ok(enter.body.opening && enter.body.opening.balanced === true, '期初试算平衡');
ok(enter.body.opening && enter.body.opening.debit_total === enter.body.opening.credit_total, '期初借贷合计相等');

/* ============ 3. 演示账号可正常登录 ============ */
line('3. POST /api/auth/login（mbbm / 1234）');
const login = await api('POST', '/api/auth/login', { username: 'mbbm', password: '1234' });
ok(login.status === 200 && !!login.body.token, '用户名+密码登录成功');
ok(login.body.need_setup === false, '演示账套已开账（need_setup=false）');
TOKEN = login.body.token;

const me = await api('GET', '/api/me');
ok(me.status === 200 && me.body.industry === '工程机械', '演示账套行业 = 工程机械', me.body.industry);
ok(me.body.workspace && /^演示账套/.test(me.body.workspace.name), '账套名为演示账套', me.body.workspace && me.body.workspace.name);

/* ============ 4. 演示数据可跑通（库存/报表/凭证） ============ */
line('4. 演示数据完整性');
const prods = await api('GET', '/api/products?pageSize=100');
const prodRows = prods.body.rows || prods.body.items || [];
ok(prodRows.length > 0, `GET /api/products 返回 ${prodRows.length} 条`);
const inv = await api('GET', '/api/inventory?pageSize=100');
const invRows = inv.body.rows || inv.body.items || [];
ok(invRows.length > 0, `GET /api/inventory 返回 ${invRows.length} 条`);
ok(invRows.some((r) => Number(r.total_qty) > 0), '库存数量为正（采购入库+期初已生效）');
const tb = await api('GET', '/api/reports/trial-balance');
ok(tb.status === 200, 'GET /api/reports/trial-balance 200');
ok(tb.body.balanced === true || tb.body.tb_balanced === true || (tb.body.debit_total !== undefined && tb.body.debit_total === tb.body.credit_total), '试算平衡表平衡', tb.body && tb.body.error);
const bs = await api('GET', '/api/reports/balance-sheet');
ok(bs.status === 200, 'GET /api/reports/balance-sheet 200');
const vouchers = await api('GET', '/api/vouchers');
const vRows = vouchers.body.rows || vouchers.body || [];
ok(Array.isArray(vRows) && vRows.length >= 5, `凭证列表 ${Array.isArray(vRows) ? vRows.length : '?'} 条`);
ok(db.raw.prepare(`SELECT COUNT(*) AS c FROM voucher_entries WHERE voucher_id IN (SELECT id FROM vouchers WHERE owner IN (SELECT id FROM workspaces WHERE name LIKE '演示账套%'))`).get().c > 0, '凭证分录已写入');

/* ============ 5. 幂等：再次进入演示不重复造数 ============ */
line('5. 幂等性（再次 enter）');
const again = await api('POST', '/api/demo/enter', {});
ok(again.status === 200 && again.body.seeded === false, '第二次不重复播种');
ok(count('products', `owner=${enter.body.workspace_id}`) === enter.body.counts.products, '商品数未翻倍');

/* ============ 6. 切换行业模板 ============ */
line('6. POST /api/demo/industry（切换行业模板）');
const sw = await api('POST', '/api/demo/industry', { industry: '餐饮' });
ok(sw.status === 200 && sw.body.industry === '餐饮', '切换到餐饮成功');
console.log('  counts =', JSON.stringify(sw.body.counts));
ok((sw.body.warnings || []).length === 0, '切换无告警', sw.body.warnings);
ok(sw.body.workspace_id === enter.body.workspace_id, '复用同一演示账套（不新建）');
ok(count('products', `owner=${sw.body.workspace_id}`) === sw.body.counts.products, '旧商品已清空、仅存新行业商品');
const c2 = count('categories', `owner=${sw.body.workspace_id}`);
ok(c2 > 0, `餐饮分类 ${c2} 个`);
const catNames = db.raw.prepare(`SELECT name FROM categories WHERE owner=?`).all(sw.body.workspace_id).map((r) => r.name);
ok(catNames.includes('食材原料') && catNames.includes('酒水饮料'), '分类已换成餐饮行业模板', catNames);
const p2 = db.raw.prepare(`SELECT name FROM products WHERE owner=?`).all(sw.body.workspace_id).map((r) => r.name);
ok(p2.includes('五花肉') && p2.includes('啤酒 330ml×24'), '商品已换成餐饮行业商品', p2.slice(0, 4));
ok((sw.body.opening || {}).balanced === true, '切换后期初仍平衡');
const tb2 = await api('GET', '/api/reports/trial-balance');
ok(tb2.body.balanced === true || tb2.body.tb_balanced === true || (tb2.body.debit_total !== undefined && tb2.body.debit_total === tb2.body.credit_total), '切换后试算仍平衡');
ok(count('sales_orders', `owner=${sw.body.workspace_id}`) === 3, '切换后销售单重建为 3 张');
ok(count('vouchers', `owner=${sw.body.workspace_id}`) === 5, '切换后凭证重建为 5 张（无残留）');

/* ============ 7. 权限：非演示账号不可调用 ============ */
line('7. 权限校验（非演示账号）');
const rg = await api('POST', '/api/auth/register', { email: 'n1@t.com', password: 'aaaa1111', name: '普通用户', biz_name: '普通公司', industry: '其他' });
const regOpen = rg.status === 200 && !!rg.body.token;
ok(regOpen || rg.status === 400 || rg.status === 403,
  regOpen ? '普通用户注册成功' : '注册受控（系统已非空，需注册码开通，符合既有设计）', rg.body && (rg.body.error || rg.body.name));
if (rg.body && rg.body.token) {
  const bad = await api('POST', '/api/demo/industry', { industry: '餐饮' }, rg.body.token);
  ok(bad.status === 403, '普通账号切换演示行业被拒（403）', bad.status);
  const bad2 = await api('POST', '/api/demo/industry', { industry: '餐饮' }, 'fake-token');
  ok(bad2.status === 401, '未登录调用被拒（401）', bad2.status);
} else {
  const bad2 = await api('POST', '/api/demo/industry', { industry: '餐饮' }, 'fake-token');
  ok(bad2.status === 401, '未登录调用被拒（401）', bad2.status);
}

/* ============ 8. 关闭开关 ============ */
line('8. ERP_DEMO=0 关闭演示入口');
const ENV_OFF = { ...ENV, ERP_DEMO: '0' };
const off = await worker.fetch(new Request('https://erp.test/api/demo/enter', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }), ENV_OFF, ctx);
ok(off.status === 403, '关闭后 enter 返回 403', off.status);

line(`\n===== 结果：通过 ${pass} / 失败 ${failn} =====`);
process.exit(failn ? 1 : 0);
