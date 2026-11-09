// v3.84 全量 GET 路由体检 + 五处真缺陷回归
// 运行： node test/node/v384_route_sweep.test.mjs
//
// 背景：前几轮线上验证只手打 30 个 GET，而后端有 283 个固定路由。
// 本次从 index.js 自动枚举固定/动态路由、真实 worker.fetch 全量打一遍，
// 一次炸出 4 处 5xx（其中 3 处线上 D1 error 1101），前端还都用
// .catch(()=>null) 吞掉 ⇒ 工作台今日快报、报表库存分布、待出入库面板长期空白。
// 真造数又抓出第 5 处：dailyBrief 手写 +8h 把「今日」起点推到站点 08:00。
//
// 断言不写死旧数字（路由数从源码推导，只设下限防止提取失效造成假绿）。
import { readFileSync } from 'node:fs';
import { makeD1, applyFullSchema, sqlDiagnostics, clearSqlDiagnostics } from './d1.mjs';
import * as S from '../../worker/src/store.js';
import { dayStartTs, SITE_TZ_OFFSET_MIN } from '../../worker/src/day.js';
import worker from '../../worker/src/index.js';

let pass = 0, fail = 0;
const t = (n, c, extra = '') => {
  if (c) { pass++; console.log(`  ✅ ${n}`); }
  else { fail++; console.log(`  ❌ ${n} ${String(extra).slice(0, 360)}`); }
};
const read = rel => readFileSync(new URL('../../' + rel, import.meta.url), 'utf8');
const J = x => JSON.stringify(x);

clearSqlDiagnostics();
const db = makeD1(); applyFullSchema(db);
const env = { DB: db, ASSETS: { fetch: async () => new Response('nf', { status: 404 }) }, AI: null, AI_MODEL: '', AI_FALLBACK: '' };
const serverErrors = [];
async function api(method, path, payload, token) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = 'Bearer ' + token;
  try {
    const res = await worker.fetch(new Request('https://erp.mbbm.asia' + path, {
      method, headers, body: payload !== undefined ? JSON.stringify(payload) : undefined,
    }), env);
    let data = null; try { data = await res.json(); } catch (e) { /* 非 JSON */ }
    return { status: res.status, data };
  } catch (e) {
    serverErrors.push(`${method} ${path} -> THROW ${String(e?.message || e).slice(0, 160)}`);
    return { status: 599, data: { throw: String(e?.message || e) } };
  }
}
const uid = await S.createUser(db, { email: 'v384@mbbm.asia', name: '全量路由体检', biz_name: '', pass_hash: 'x' });
const O = 84;
db.prepare('INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,created_at) VALUES(?,?,?,?,?,?,?)')
  .bind(O, '路由体检查套', 'company', uid, 'opened', Date.now(), Date.now()).run();
db.prepare('INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(?,?,?,?)').bind(O, uid, 'owner', Date.now()).run();
const token = await S.createSession(db, uid, O);
const call = (m, p, b) => api(m, p, b, token);
const wid = await S.createWarehouse(db, O, '总仓', '');
const cid = await S.createParty(db, 'customers', O, { name: '甲机械厂' });
const sid = await S.createParty(db, 'suppliers', O, { name: '乙配件行' });

console.log('\n--- 0) 安装路径 ---');
t('完整安装路径无「非幂等 SQL 错误」', sqlDiagnostics().length === 0, J(sqlDiagnostics().slice(0, 2)));
t('未登录访问业务接口 → 401', (await api('GET', '/api/products', undefined, '')).status === 401);

// ============================================================ A 全量 GET 路由体检护栏
console.log('\n--- A) 全量 GET 路由体检（源码自动枚举，零 5xx） ---');
const IDX = read('worker/src/index.js');
const fixed = [...new Set([...IDX.matchAll(/p === '(\/api\/[^']+)'/g)].map(m => m[1]))];
const dyn = [...new Set([...IDX.matchAll(/p\.match\(\/(\^[^\n]*?)\/\)/g)].map(m => {
  let s = m[1].replace(/^\^/, '').replace(/\$$/, '').replace(/\\\//g, '/');
  return s.replace(/\(customer\|supplier\)/g, 'customer')
          .replace(/\(\\d\+\)/g, '1')
          .replace(/\(\[a-f0-9\]\+\)/g, 'abc123')
          .replace(/\(\[a-z0-9\]\+\)/g, 'abc')
          .replace(/\([^)]*\|[^)]*\)/g, '1')
          .replace(/\([^)]*\)/g, '1');
}))].filter(s => s.startsWith('/api/'));
t('固定路由提取未失效（>200）', fixed.length > 200, `实际 ${fixed.length}`);
t('动态路由提取未失效（>90）', dyn.length > 90, `实际 ${dyn.length}`);

const QS = `?ym=2026-11&warehouse_id=${wid}&wh=${wid}&ref_type=sale&ref_id=1&customer_id=${cid}` +
  `&supplier_id=${sid}&account_id=1&product_id=1&model_id=1&machine_id=1&id=1&from=0&to=${Date.now()}` +
  `&days=30&limit=10&page=1&pageSize=10&kind=customer&status=confirmed&year=2026&month=11`;
const classify = entries => entries.filter(e => e.status >= 500);
const skipped = [];
const checked = [];
let retried = 0;
for (const p of fixed) {
  if (p === '/api/stream') { skipped.push(p + '（需 REALTIME Durable Object binding，线上已验 200 SSE）'); continue; }
  const x = await call('GET', p);
  if (x.status === 400) { retried++; const y = await call('GET', p + QS); checked.push({ p: p + ' [补参]', status: y.status }); }
  else checked.push({ p, status: x.status });
}
for (const p of dyn) checked.push({ p: p + ' [动态]', status: (await call('GET', p + QS)).status });
const fivexx = classify(checked);
t(`全量 GET 零 5xx/THROW（体检 ${checked.length} 条：固定 ${fixed.length - 1} + 动态 ${dyn.length} + 补参重打 ${retried}）`,
  fivexx.length === 0 && serverErrors.length === 0, J({ fivexx: fivexx.slice(0, 8), serverErrors: serverErrors.slice(0, 5) }));
t('必填参数路由确实被补参重打（≥10 条）', retried >= 10, `实际 ${retried}`);
t('SKIP 只有 /api/stream 且显式标注（不当绿灯）', skipped.length === 1 && skipped[0].startsWith('/api/stream'), J(skipped));
// 变异自测：分类函数必须真的能抓住 5xx，不能恒返回空
t('[变异] 注入 500/599 时体检必须报红', classify([{ status: 200 }, { status: 500 }, { status: 599 }]).length === 2);
t('[变异] 404/400/200 不得被误判为 5xx', classify([{ status: 404 }, { status: 400 }, { status: 200 }]).length === 0);

// ============================================================ B 库存分布：真实分类列 + 账套隔离
console.log('\n--- B) 库存分布：分类名来自 categories，且不得串其它账套 ---');
const cHyd = await S.createCategory(db, O, '液压件', 1);
const cBrg = await S.createCategory(db, O, '轴承', 2);
const p1 = await S.createProduct(db, O, { name: '液压滤芯', unit: '个', sku: 'HF-10', sale_price: 50, cost_price: 30 });
const p2 = await S.createProduct(db, O, { name: '轴承6204', unit: '件', sku: 'BR-6204', sale_price: 10, cost_price: 4 });
const p3 = await S.createProduct(db, O, { name: '油封', unit: '个', sku: 'OS-1', sale_price: 16, cost_price: 8 });
for (const [pid, cat, qty] of [[p1, cHyd, 10], [p2, cBrg, 20], [p3, cHyd, 30]]) {
  db.prepare('UPDATE products SET category_id=? WHERE id=? AND owner=?').bind(cat, pid, O).run();
  db.prepare('INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)').bind(O, pid, wid, qty).run();
}
// 另一账套对同一商品持有巨量库存：若 JOIN 漏 owner，本账套数字会被放大
db.prepare('INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)').bind(85, p1, wid, 9999).run();
let r = await call('GET', '/api/reports/inventory-distribution');
const dist = r.data?.rows || r.data || [];
const dArr = Array.isArray(dist) ? dist : [];
t('库存分布 200 且返回数组', r.status === 200 && dArr.length > 0, J(r).slice(0, 240));
const byName = Object.fromEntries(dArr.map(x => [x.category, x]));
t('分类名取自 categories（液压件/轴承），不是全「未分类」',
  !!byName['液压件'] && !!byName['轴承'] && !byName['未分类'], J(dArr));
t('液压件 skus=2 / qty=40（10+30）', Number(byName['液压件']?.skus) === 2 && Number(byName['液压件']?.qty) === 40, J(byName['液压件']));
t('液压件 value=10*30+30*8=540', Math.abs(Number(byName['液压件']?.value) - 540) < 0.01, J(byName['液压件']));
t('🔴 不含另一账套 9999 库存（JOIN 必须带 owner）',
  dArr.every(x => Number(x.qty) < 9999) && dArr.reduce((s, x) => s + Number(x.qty || 0), 0) === 60, J(dArr));

// ============================================================ C 待出入库：名称 JOIN 真实往来单位
console.log('\n--- C) 待出入库：订单表无 customer_name/supplier_name，须 JOIN ---');
const sale = await call('POST', '/api/sales', { customer_id: cid, warehouse_id: wid, items: [{ product_id: p1, qty: 1, price: 50 }] });
t('销售单创建成功', sale.status === 200 && sale.data?.id > 0, J(sale));
const saleId = sale.data.id;
t('销售单确认成功', (await call('POST', `/api/sales/${saleId}/confirm`, {})).status === 200);
const pur = await call('POST', '/api/purchases', { supplier_id: sid, warehouse_id: wid, items: [{ product_id: p2, qty: 2, price: 4 }] });
t('采购单创建成功', pur.status === 200 && pur.data?.id > 0, J(pur));
t('采购单确认成功', (await call('POST', `/api/purchases/${pur.data.id}/confirm`, {})).status === 200);
r = await call('GET', '/api/reports/wait-io?limit=8');
t('wait-io 返回 200 且两侧各有 1 单', r.status === 200 && (r.data?.wait_ship || []).length === 1 && (r.data?.wait_in || []).length === 1, J(r.data).slice(0, 260));
t('销售单客户名 = 甲机械厂（JOIN customers）', r.data?.wait_ship?.[0]?.customer_name === '甲机械厂', J(r.data?.wait_ship?.[0]));
t('采购单供应商名 = 乙配件行（JOIN suppliers）', r.data?.wait_in?.[0]?.supplier_name === '乙配件行', J(r.data?.wait_in?.[0]));
t('确认/分享回写列仍返回（未被删）', 'customer_confirmed_at' in (r.data?.wait_ship?.[0] || {}) && 'supplier_confirmed_at' in (r.data?.wait_in?.[0] || {}));
// 把上面这张真实销售单移出「今日 + 前 7 日」窗口，避免它污染 D 段快报口径
// （wait-io 按 id 取数，不看 created_at，故不影响上一组已完成的断言）。
const outOfWindow = dayStartTs(Date.now(), SITE_TZ_OFFSET_MIN) - 10 * 86400000;
db.prepare('UPDATE sales_orders SET created_at=? WHERE id=? AND owner=?').bind(outOfWindow, saleId, O).run();

// ============================================================ D 今日快报：解构齐全 + 时间窗不错 8 小时
console.log('\n--- D) 今日快报：五项齐全 / 毛利真实 / 凌晨单据算今日 ---');
const now = Date.now(), DAY = 86400000;
const start = dayStartTs(now, SITE_TZ_OFFSET_MIN);
// 保证「凌晨单」落在今天且早于 now（任意时刻跑用例都成立）
const earlyTs = start + Math.min(2 * 3600000, Math.max(60000, Math.floor((now - start) / 2)));
const oldTs = start - 3 * DAY + 3600000;
async function mkSale(ts, price, qty) {
  const x = await call('POST', '/api/sales', { customer_id: cid, warehouse_id: wid, items: [{ product_id: p3, qty, price }] });
  if (!x.data?.id) return null;
  await call('POST', `/api/sales/${x.data.id}/confirm`, {});
  db.prepare('UPDATE sales_orders SET created_at=? WHERE id=? AND owner=?').bind(ts, x.data.id, O).run();
  db.prepare('UPDATE sales_items SET cost=8 WHERE order_id=?').bind(x.data.id).run();
  return x.data.id;
}
const earlyId = await mkSale(earlyTs, 100, 2);
const oldId = await mkSale(oldTs, 60, 1);
t('两张造数单创建成功', !!earlyId && !!oldId);
r = await call('GET', '/api/brief/daily');
t('brief/daily 200 且 items 五项齐全', r.status === 200 && (r.data?.items || []).length === 5, J(r.data).slice(0, 300));
const items = Object.fromEntries((r.data?.items || []).map(x => [x.label, x]));
for (const label of ['今日销售额', '今日毛利', '今日收款', '今日开单数', '今日入库数'])
  t(`快报含「${label}」`, !!items[label], J(Object.keys(items)));
t('today 为站点日期 YYYY-MM-DD', /^\d{4}-\d{2}-\d{2}$/.test(r.data?.today || ''), r.data?.today);
t('🔴 凌晨单据计入「今日销售额」（dayStart 不得 +8h）', Number(items['今日销售额']?.cur) === 200, J(items['今日销售额']));
t('🔴 今日毛利 = 2*(100-8) = 184（tdGross 已解构）', Number(items['今日毛利']?.cur) === 184, J(items['今日毛利']));
t('3 天前的单只进前 7 日均值，不进今日', Math.abs(Number(items['今日销售额']?.avg) - 60 / 7) < 0.02, J(items['今日销售额']));
t('今日开单数 = 1（不含 3 天前的单）', Number(items['今日开单数']?.cur) === 1, J(items['今日开单数']));

// ============================================================ E 静态护栏（防同类复发）
console.log('\n--- E) 静态护栏 + 变异自测 ---');
const STORE = read('worker/src/store.js');
const briefSrc = STORE.slice(STORE.indexOf('export async function dailyBrief'), STORE.indexOf('export async function businessBrief'));
const destructureGuard = src => {
  const m = src.match(/const \[([^\]]+)\] = await Promise\.all\(\[/);
  const n = m ? m[1].split(',').map(s => s.trim()).filter(Boolean).length : 0;
  const promises = (src.match(/\bfirst\(db,/g) || []).length;
  return n > 0 && n === promises;
};
// 🔴 禁无差别中性化：其它函数里 `o.customer_name`（JOIN 别名）/ `p.category`（positions 表）
// 都是正当用法，护栏只能钉在本次修复的两个函数体内。
const fnSlice = (src, name) => {
  const i = src.indexOf('export async function ' + name);
  if (i < 0) return '';
  const j = src.indexOf('\nexport ', i + 10);
  return src.slice(i, j > 0 ? j : src.length);
};
const distFn = fnSlice(STORE, 'reportInventoryDistribution');
const waitFn = fnSlice(STORE, 'getWaitIOOrders');
const badColumnGuard = (dist, wait) =>
  !/p\.category(?![A-Za-z0-9_])/.test(dist) && !/o\.(customer_name|supplier_name)(?![A-Za-z0-9_])/.test(wait);
const dayStartGuard = src => src.includes('dayStart = dayStartTs(') && !src.includes('+ 8 * 3600 * 1000');
t('dailyBrief 解构变量数 == Promise.all 内查询数', destructureGuard(briefSrc),
  `解构 ${(briefSrc.match(/const \[([^\]]+)\]/) || [,''])[1].split(',').length} / 查询 ${(briefSrc.match(/\bfirst\(db,/g) || []).length}`);
t('dailyBrief 走 dayStartTs 且无手写 +8h', dayStartGuard(briefSrc));
t('两个修复函数体内无 p.category / o.customer_name / o.supplier_name 坏列',
  distFn.length > 0 && waitFn.length > 0 && badColumnGuard(distFn, waitFn));
t('[反例] 其它函数正当的同名列不得被误判（禁无差别中性化）',
  STORE.includes('customer_name: o.customer_name') && STORE.includes('p.category,p.id') && badColumnGuard(distFn, waitFn));
t('[变异] 解构改回 [td, wk] 必须报红', !destructureGuard(briefSrc.replace(/const \[[^\]]+\] = await Promise\.all\(\[/, 'const [td, wk] = await Promise.all([')));
t('[变异] 手写 +8h 回潮必须报红', !dayStartGuard(briefSrc + ' + 8 * 3600 * 1000'));
t('[变异] 把 c.name 改回 p.category 必须报红', !badColumnGuard(distFn.replace('c.name', 'p.category'), waitFn));
t('[变异] wait-io 改回 o.customer_name 必须报红', !badColumnGuard(distFn, waitFn.replace('COALESCE(c.name', 'o.customer_name')));
t('前端确实调用了这三个曾 500 的接口（修了要有人用）',
  ['/api/brief/daily', '/api/reports/inventory-distribution', '/api/reports/wait-io']
    .every(k => read('web/index.html').includes(k)));

// ============================================================ F 盘点报表：真 D1 参数口径
console.log('\n--- F) 盘点差异报表：线上 1101 与兼容层严格化 ---');
// 线上全量体检才抓到：reasons 查询 JOIN 里多一个 st.owner=?，rArgs 只绑 2 个参数。
// 真 D1 报 1101，而 node:sqlite 把未绑定参数当 NULL ⇒ 本地全绿、线上 500。
db.prepare('INSERT INTO stock_takes(id,owner,code,warehouse_id,status,created_at) VALUES(?,?,?,?,?,?)')
  .bind(9001, O, 'PD-V384', wid, 'completed', Date.now()).run();
db.prepare('INSERT INTO stock_take_items(take_id,product_id,expected_qty,counted_qty,loss_reason) VALUES(?,?,?,?,?)')
  .bind(9001, p2, 20, 18, '破损').run();
r = await call('GET', '/api/stocktakes/report');
t('盘点差异报表 200（真 D1 参数数对齐）', r.status === 200 && !r.data?.error, J(r.data).slice(0, 240));
t('分组行与合计含盘亏 2 件', (r.data?.rows || []).length > 0 && Number(r.data?.totals?.loss_qty) === 2, J(r.data?.totals));
t('报损原因分组返回「破损」', (r.data?.reasons || []).some(x => x.reason === '破损' && Number(x.qty) === 2), J(r.data?.reasons));
// 护栏本身必须真能抓到参数不匹配，否则「本地绿」会再次掩盖线上 500
let strictThrew = false;
try { makeD1().prepare('SELECT ? AS a, ? AS b').bind(1).first(); }
catch (e) { strictThrew = /参数数量不匹配/.test(String(e?.message || e)); }
t('[变异] 兼容层遇占位符数≠参数数必须抛错（对齐真 D1 1101）', strictThrew);
const diffFn = fnSlice(STORE, 'stockTakeDiffReport');
const joinGuard = src => !/JOIN stock_takes st ON st\.id=i\.take_id AND st\.owner=\?/.test(src);
t('报损原因查询 JOIN 不带重复 owner 占位符', diffFn.length > 0 && joinGuard(diffFn));
t('[变异] 加回 st.owner=? 必须报红',
  !joinGuard(diffFn.replace('JOIN stock_takes st ON st.id=i.take_id\n     WHERE ${rCond',
                            'JOIN stock_takes st ON st.id=i.take_id AND st.owner=?\n     WHERE ${rCond')));

console.log('\n--- 汇总 ---');
// 汇总格式必须与基线其它用例一致：成功路径下不得出现 ❌（验收脚本按该字符判异常）
console.log(`===== v3.84 全量 GET 路由体检：${pass} 通过 / ${fail} 失败（共 ${pass + fail}）=====`);
if (serverErrors.length) console.log('  服务端异常:', serverErrors.slice(0, 5));
process.exit(fail ? 1 : 0);
