// v3.83 深水区第二轮回归（031~039 更细分支 + 前端可达性护栏）
// 运行： node test/node/v383_deep_water_2.test.mjs
//
// 本轮真实造数探针（/tmp/probe383.mjs）炸出并修复：
//   · 034 同一销售单可被多张 draft 配货单占用；confirm 后返回 shipped:N 但 UPDATE 匹配 0 行（假绿）；
//     index.js 与 store.js 各写一条 batch_out 审计 ⇒ 一次确认两条流水
//   · 039 quoteCompareForProduct 把 valid_until=NULL（长期有效）当过期，比价页最低价与 best-map 矛盾
//   · 039 goalStaffProgress 把所有「未绑定员工」的分配行都匹配到 emp_id=0 的未署名汇总 ⇒ 假完成额
//   · 039 目标拆解 5 个路由 + 比价 mode=compare 后端齐全、Web 前端零调用（存在≠可达）
// 断言全部按真实行为写，禁止写死旧数字。
import { readFileSync } from 'node:fs';
import { makeD1, applyFullSchema, sqlDiagnostics, clearSqlDiagnostics } from './d1.mjs';
import * as S from '../../worker/src/store.js';
import worker from '../../worker/src/index.js';

let pass = 0, fail = 0;
const t = (n, c, extra = '') => {
  if (c) { pass++; console.log(`  ✅ ${n}`); }
  else { fail++; console.log(`  ❌ ${n} ${String(extra).slice(0, 320)}`); }
};
const ok = r => r && r.status === 200 && !r.data?.error;
const read = rel => readFileSync(new URL('../../' + rel, import.meta.url), 'utf8');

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
    if (res.status >= 500) serverErrors.push(`${method} ${path} -> ${res.status} ${JSON.stringify(data).slice(0, 160)}`);
    return { status: res.status, data };
  } catch (e) {
    serverErrors.push(`${method} ${path} -> THROW ${String(e?.message || e).slice(0, 160)}`);
    return { status: 599, data: { throw: String(e?.message || e) } };
  }
}
const uid = await S.createUser(db, { email: 'v383@mbbm.asia', name: '深水第二轮', biz_name: '', pass_hash: 'x' });
async function mkOwner(o, name) {
  db.prepare('INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,created_at) VALUES(?,?,?,?,?,?,?)')
    .bind(o, name, 'company', uid, 'opened', Date.now(), Date.now()).run();
  db.prepare('INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(?,?,?,?)').bind(o, uid, 'owner', Date.now()).run();
  const token = await S.createSession(db, uid, o);
  const wid = await S.createWarehouse(db, o, '总仓', '');
  const p1 = await S.createProduct(db, o, { name: '液压滤芯', unit: '个', spec: 'HF-10', sku: 'HF-10', sale_price: 50, cost_price: 30 });
  const p2 = await S.createProduct(db, o, { name: '轴承6204', unit: '件', sku: 'BR-6204', sale_price: 10, cost_price: 4 });
  const cid = await S.createParty(db, 'customers', o, { name: '甲机械厂' });
  for (const pid of [p1, p2]) {
    await db.prepare('INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?) ON CONFLICT(owner,product_id,warehouse_id) DO UPDATE SET qty=qty+?')
      .bind(o, pid, wid, 500, 500).run();
  }
  return { token, call: (m, p, b) => api(m, p, b, token), wid, p1, p2, cid, o };
}
const A = await mkOwner(83, '深水第二轮A');
const call = A.call, wid = A.wid, p1 = A.p1, p2 = A.p2, cid = A.cid;
let r;

console.log('\n--- 0) 安装路径 ---');
t('完整安装路径无「非幂等 SQL 错误」', sqlDiagnostics().length === 0, JSON.stringify(sqlDiagnostics().slice(0, 2)));
r = await api('GET', '/api/settings/system', undefined, '');
t('未登录访问业务接口 → 401', r.status === 401, JSON.stringify(r.data));

// ============================================================ A 报价有效期四态
console.log('\n--- A) 039 供应商报价：长期 / 当前 / 过期 / 未来 四态 ---');
const now = Date.now(), DAY = 86400000;
const sup = [];
for (const n of ['A', 'B', 'C', 'D']) sup.push(await S.createParty(db, 'suppliers', 83, { name: '供应商' + n }));
const quoteDefs = [
  { supplier_id: sup[0], price: 30, note: '长期有效' },
  { supplier_id: sup[1], price: 40, valid_from: now - 10 * DAY, valid_until: now + 10 * DAY, note: '当前有效' },
  { supplier_id: sup[2], price: 10, valid_from: now - 30 * DAY, valid_until: now - 2 * DAY, note: '已过期' },
  { supplier_id: sup[3], price: 20, valid_from: now + 5 * DAY, valid_until: now + 40 * DAY, note: '未来生效' },
];
for (const q of quoteDefs) {
  r = await call('POST', '/api/supplier-quotes', { ...q, product_id: p1 });
  t(`建报价「${q.note}」`, ok(r) && Number(r.data?.id) > 0, JSON.stringify(r.data));
}
r = await call('GET', `/api/supplier-quotes?mode=compare&product_id=${p1}`);
const cmpRows = r.data?.rows || [];
t('比价接口返回 4 条且带 expired/is_min 字段', ok(r) && cmpRows.length === 4 && cmpRows.every(x => typeof x.expired === 'boolean' && typeof x.is_min === 'boolean'), JSON.stringify(cmpRows).slice(0, 260));
const byPrice = p => cmpRows.find(x => Number(x.price) === p);
t('🔴 长期有效（valid_until=NULL）不被误标过期', byPrice(30)?.expired === false, JSON.stringify(byPrice(30)));
t('🔴 长期有效且为当前最低价 → is_min=true', byPrice(30)?.is_min === true, JSON.stringify(byPrice(30)));
t('当前有效 40 不是最低价', byPrice(40)?.expired === false && byPrice(40)?.is_min === false, JSON.stringify(byPrice(40)));
t('已过期 10 不参与最低价', byPrice(10)?.expired === true && byPrice(10)?.is_min === false, JSON.stringify(byPrice(10)));
t('未来生效 20 不参与最低价', byPrice(20)?.expired === true && byPrice(20)?.is_min === false, JSON.stringify(byPrice(20)));
r = await call('GET', `/api/supplier-quotes/best-map?ids=${p1}`);
t('🔴 比价页最低价与 best-map 口径一致（均为 30）', Number(r.data?.map?.[p1]?.price) === 30 && byPrice(30)?.is_min === true, JSON.stringify(r.data));
r = await call('POST', '/api/supplier-quotes', { supplier_id: sup[0], product_id: p1, price: -1 });
t('报价 ≤0 被拒', r.status === 400, JSON.stringify(r.data));
r = await call('POST', '/api/supplier-quotes', { supplier_id: sup[0], product_id: p1, price: 25, valid_from: now + 10 * DAY, valid_until: now - 10 * DAY });
t('失效日期早于生效日期被拒', r.status === 400, JSON.stringify(r.data));

// ============================================================ B 配货并发 / 假绿 / 审计
console.log('\n--- B) 034 配货：并发占用 / 假绿 / 重复审计 ---');
const sale1 = await call('POST', '/api/sales', { customer_id: cid, warehouse_id: wid, items: [{ product_id: p1, qty: 2, price: 50 }] });
const s1Id = sale1.data?.id;
r = await call('POST', `/api/sales/${s1Id}/confirm`, {});
t('销售单确认', ok(r), JSON.stringify(r.data));
const pk1 = await call('POST', '/api/pickings', { warehouse_id: wid, sale_ids: [s1Id] });
t('第 1 张配货单创建成功', ok(pk1), JSON.stringify(pk1.data));
const pk2 = await call('POST', '/api/pickings', { warehouse_id: wid, sale_ids: [s1Id] });
t('🔴 同一销售单不可被第 2 张未完结配货单占用', pk2.status === 400 && /不可配货/.test(pk2.data?.error || ''), JSON.stringify(pk2.data));
const auditCount = () => Number(db.q(`SELECT COUNT(*) c FROM audit_logs WHERE owner=? AND action='batch_out'`, 83)[0]?.c || 0);
const a0 = auditCount();
r = await call('POST', `/api/pickings/${pk1.data?.id}/confirm`, {});
t('配货确认返回真实出库张数 1', ok(r) && Number(r.data?.shipped) === 1, JSON.stringify(r.data));
t('🔴 一次确认只写 1 条 batch_out 审计', auditCount() - a0 === 1, `增量=${auditCount() - a0}`);
t('销售单 shipped_at 已落库', !!db.q('SELECT shipped_at FROM sales_orders WHERE id=?', s1Id)[0]?.shipped_at);
t('已出库配货单不可重复确认', (await call('POST', `/api/pickings/${pk1.data?.id}/confirm`, {})).status === 400);
// 模拟「被抢先出库」：新建一张配货单后直接把销售单标成已出库，再确认
const sale2 = await call('POST', '/api/sales', { customer_id: cid, warehouse_id: wid, items: [{ product_id: p2, qty: 1, price: 10 }] });
const s2Id = sale2.data?.id;
await call('POST', `/api/sales/${s2Id}/confirm`, {});
const pk3 = await call('POST', '/api/pickings', { warehouse_id: wid, sale_ids: [s2Id] });
t('第 3 张配货单创建成功', ok(pk3), JSON.stringify(pk3.data));
db.prepare('UPDATE sales_orders SET shipped_at=? WHERE id=?').bind(Date.now(), s2Id).run();
const a1 = auditCount();
r = await call('POST', `/api/pickings/${pk3.data?.id}/confirm`, {});
t('🔴 全部单据已被抢先出库 → 明确报错，不返回 shipped 假绿', r.status === 400 && !r.data?.ok, JSON.stringify(r.data));
t('抢先出库失败不写审计', auditCount() - a1 === 0, `增量=${auditCount() - a1}`);
t('失败后配货单仍为 draft（可重新处理）', db.q('SELECT status FROM picking_orders WHERE id=?', pk3.data?.id)[0]?.status === 'draft');
// 取消后允许重新配货
r = await call('POST', `/api/pickings/${pk3.data?.id}/cancel`, {});
t('草稿配货单可取消', ok(r), JSON.stringify(r.data));
const sale3 = await call('POST', '/api/sales', { customer_id: cid, warehouse_id: wid, items: [{ product_id: p2, qty: 1, price: 10 }] });
await call('POST', `/api/sales/${sale3.data?.id}/confirm`, {});
const pk4 = await call('POST', '/api/pickings', { warehouse_id: wid, sale_ids: [sale3.data?.id] });
r = await call('POST', `/api/pickings/${pk4.data?.id}/cancel`, {});
t('取消配货单', ok(r), JSON.stringify(r.data));
const pk5 = await call('POST', '/api/pickings', { warehouse_id: wid, sale_ids: [sale3.data?.id] });
t('🔴 已取消的配货单不占用销售单，可重新配货', ok(pk5), JSON.stringify(pk5.data));

// ============================================================ C 借出部分归还边界
console.log('\n--- C) 032 借出部分归还边界（库存守恒） ---');
const stockOf = pid => Number(db.q('SELECT qty FROM inventory WHERE owner=? AND product_id=? AND warehouse_id=?', 83, pid, wid)[0]?.qty || 0);
const q0 = [stockOf(p1), stockOf(p2)];
const bo = await call('POST', '/api/borrows', { kind: 'out', warehouse_id: wid, party_name: '借件人', items: [{ product_id: p1, qty: 10 }, { product_id: p2, qty: 6 }] });
const boId = bo.data?.id;
t('建借出单（10+6）', ok(bo) && Number(bo.data?.total_qty) === 16, JSON.stringify(bo.data));
t('借出即时扣减库存', stockOf(p1) === q0[0] - 10 && stockOf(p2) === q0[1] - 6, `${stockOf(p1)}/${stockOf(p2)}`);
r = await call('POST', `/api/borrows/${boId}/return`, { items: [{ product_id: p1, qty: 4 }] });
t('部分归还 p1×4 → closed:false', ok(r) && Number(r.data?.returned_qty) === 4 && r.data?.closed === false, JSON.stringify(r.data));
t('部分归还后单据保持 open', db.q('SELECT status,returned_qty FROM borrow_orders WHERE id=?', boId)[0]?.status === 'open');
r = await call('DELETE', `/api/borrows/${boId}`);
t('🔴 部分归还后作废被 partially_returned 拦截', r.status === 400 && r.data?.error === 'partially_returned', JSON.stringify(r.data));
r = await call('POST', `/api/borrows/${boId}/return`, { items: [{ product_id: p1, qty: 999 }, { product_id: p2, qty: 6 }] });
t('超额归还被截断到剩余量，整单结案', ok(r) && Number(r.data?.returned_qty) === 12 && r.data?.closed === true, JSON.stringify(r.data));
const boItems = db.q('SELECT product_id,qty,returned_qty FROM borrow_items WHERE order_id=? ORDER BY id', boId);
t('明细 returned_qty 不超原始 qty', boItems.every(x => Number(x.returned_qty) === Number(x.qty)), JSON.stringify(boItems));
t('🔴 借出→归还全链路库存守恒', stockOf(p1) === q0[0] && stockOf(p2) === q0[1], `${stockOf(p1)}/${stockOf(p2)}`);
r = await call('POST', `/api/borrows/${boId}/return`, {});
t('已结案再归还被拒', r.status === 400 && r.data?.error === 'already_closed', JSON.stringify(r.data));

// ============================================================ D 多月预测（独立账套）
console.log('\n--- D) 039 智能销售预测：多月历史（独立账套） ---');
const D = await mkOwner(84, '深水第二轮D');
const expected = new Map();
for (let k = 14; k >= 1; k--) {
  const d = new Date(Date.now()); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - k);
  const ts = d.getTime() + 12 * DAY;
  const amount = 1000 + (15 - k) * 100;
  const s = await D.call('POST', '/api/sales', { customer_id: D.cid, warehouse_id: D.wid, items: [{ product_id: D.p1, qty: 2, price: amount / 2 }, { product_id: D.p2, qty: 1, price: 0 }] });
  await D.call('POST', `/api/sales/${s.data?.id}/confirm`, {});
  db.prepare('UPDATE sales_orders SET created_at=?, total=? WHERE id=?').bind(ts, amount, s.data?.id).run();
  const ym = new Date(ts + 8 * 3600000).toISOString().slice(0, 7);
  expected.set(ym, (expected.get(ym) || 0) + amount);
}
r = await D.call('GET', '/api/ai/sales-forecast?months=12');
const hist = r.data?.history || [];
t('预测接口返回历史序列与 3 个月预测', ok(r) && hist.length >= 12 && r.data?.forecast?.length === 3, JSON.stringify(r.data?.forecast));
t('历史月份严格升序且无重复', hist.every((x, i) => i === 0 || x.ym > hist[i - 1].ym), JSON.stringify(hist.map(x => x.ym)));
t('🔴 每月金额等于造数总额（不按明细行数放大）', hist.every(x => {
  const exp = expected.get(x.ym) || 0;
  return Number(x.amount) === exp;
}), JSON.stringify(hist.map(x => `${x.ym}:${x.amount}`).slice(-4)) + ' expected=' + JSON.stringify([...expected].slice(-4)));
t('🔴 每月数量等于明细数量之和（2+1=3/月）', hist.every(x => Number(x.qty) === 3 * (expected.has(x.ym) ? 1 : 0)), JSON.stringify(hist.map(x => `${x.ym}:${x.qty}`).slice(-4)));
t('趋势率与基准金额为有限数', Number.isFinite(Number(r.data?.trend_pct)) && Number.isFinite(Number(r.data?.base_amount)), JSON.stringify({ t: r.data?.trend_pct, b: r.data?.base_amount }));
t('预测 3 个月月份连续', r.data.forecast.every((x, i) => i === 0 || x.ym > r.data.forecast[i - 1].ym), JSON.stringify(r.data.forecast.map(x => x.ym)));

// ============================================================ E 目标拆解（独立账套）
console.log('\n--- E) 039 目标拆解：周权重 / 按人分配 / 完成度 ---');
const E = await mkOwner(85, '深水第二轮E');
const ym = new Date(Date.now()).toISOString().slice(0, 7);
r = await E.call('POST', '/api/goals', { ym, sale_goal: 12000, gross_goal: 0, collection_goal: 0 });
t('设置当月销售目标 12000', ok(r) || r.status === 200, JSON.stringify(r.data));
r = await E.call('GET', `/api/goals/split/suggest?ym=${ym}`);
const sg = r.data?.weeks || [];
t('历史周权重建议返回 5 周', ok(r) && sg.length === 5, JSON.stringify(sg));
t('权重合计为 100%', Math.abs(sg.reduce((s, x) => s + Number(x.weight || 0), 0) - 100) < 0.5, JSON.stringify(sg.map(x => x.weight)));
t('周目标金额按 12000 拆分', Math.abs(sg.reduce((s, x) => s + Number(x.amount || 0), 0) - 12000) < 1, JSON.stringify(sg.map(x => x.amount)));
r = await E.call('POST', '/api/goals/split/weeks', { ym, rows: [{ week_no: 1, weight: 30, note: '上旬' }, { week_no: 2, weight: 30 }, { week_no: 3, weight: 40 }] });
t('保存周拆解', ok(r) && Number(r.data?.goal_amount) === 12000, JSON.stringify(r.data));
const weeks = db.q('SELECT week_no,weight,amount FROM goal_weeks WHERE owner=? AND ym=? ORDER BY week_no', 85, ym);
t('周目标金额 = 月目标 × 权重（3600/3600/4800）', weeks.length === 3 && Number(weeks[0].amount) === 3600 && Number(weeks[2].amount) === 4800, JSON.stringify(weeks));
// 造两张未署名但制单人不同的确认单，验证按姓名归属而非「共享未署名汇总」
for (const [maker, total] of [['张三', 300], ['李四', 700]]) {
  const s = await E.call('POST', '/api/sales', { customer_id: E.cid, warehouse_id: E.wid, items: [{ product_id: E.p1, qty: 1, price: total }] });
  await E.call('POST', `/api/sales/${s.data?.id}/confirm`, {});
  db.prepare('UPDATE sales_orders SET total=?, maker_name=?, salesperson_emp_id=NULL WHERE id=?').bind(total, maker, s.data?.id).run();
}
r = await E.call('POST', '/api/goals/split/assign', { ym, rows: [{ emp_name: '张三', amount: 1000 }, { emp_name: '李四', amount: 2000 }] });
t('保存按人分配', ok(r), JSON.stringify(r.data));
r = await E.call('GET', `/api/goals/split?ym=${ym}`);
t('拆解读回 3 周 + 2 人', ok(r) && (r.data?.weeks || []).length === 3 && (r.data?.assign || []).length === 2, JSON.stringify(r.data));
r = await E.call('GET', `/api/goals/staff-progress?ym=${ym}`);
const prog = r.data?.rows || [];
const pOf = n => prog.find(x => x.emp_name === n);
t('完成度返回 2 行', ok(r) && prog.length === 2, JSON.stringify(prog));
t('🔴 张三完成额 = 300（不再被未署名汇总污染）', Number(pOf('张三')?.revenue) === 300, JSON.stringify(pOf('张三')));
t('🔴 李四完成额 = 700（两人不再共享同一笔假数据）', Number(pOf('李四')?.revenue) === 700, JSON.stringify(pOf('李四')));
t('完成率按各自目标计算（30% / 35%）', Number(pOf('张三')?.pct) === 30 && Number(pOf('李四')?.pct) === 35, JSON.stringify(prog.map(x => x.pct)));
r = await E.call('POST', '/api/goals/split/assign', { ym, rows: [] });
t('清空分配不残留', ok(r) && (await E.call('GET', `/api/goals/split?ym=${ym}`)).data?.assign?.length === 0, JSON.stringify(r.data));

// ============================================================ F 静态护栏：存在≠可达
console.log('\n--- F) 静态护栏：039 接口的前端可达性 + 前端新 UI 特征 ---');
const IDX = read('worker/src/index.js');
const HTML = read('web/index.html');
const reachable = [
  '/api/goals/split?ym=', '/api/goals/split/suggest?ym=',
  "'/api/goals/split/weeks'", "'/api/goals/split/assign'", '/api/goals/staff-progress?ym=',
  '/api/supplier-quotes?mode=compare',
];
for (const k of reachable) t(`前端真实调用 ${k}`, HTML.includes(k), `len=${HTML.length}`);
t('后端确实注册了这 5 个目标拆解路由',
  ["p === '/api/goals/split'", "p === '/api/goals/split/suggest'", "p === '/api/goals/split/weeks'", "p === '/api/goals/split/assign'", "p === '/api/goals/staff-progress'"].every(k => IDX.includes(k)));
t('护栏变异自测：删掉一个前端调用应被检出', (() => {
  const broken = HTML.replace("'/api/goals/split/weeks'", '');
  return broken !== HTML && !broken.includes("'/api/goals/split/weeks'");
})());
t('目标拆解面板挂在经营目标页', /async function renderGoals\(\)[\s\S]{0,9000}按周 \/ 按人/.test(HTML));
t('新增拆解函数均已定义',
  ['goalSplitWeekSum', 'suggestGoalSplit', 'saveGoalSplitWeeks', 'openGoalSplitAssignModal', 'saveGoalSplitAssign', 'delGoalSplitAssign', 'openQuoteCompare', 'loadQuoteCompare']
    .every(n => new RegExp(`(async )?function ${n}\\(`).test(HTML)));
t('供应商筛选不再整页重绘（改走 filterQuoteTable）', HTML.includes('onchange="filterQuoteTable()"') && !HTML.includes('onchange="renderQuotes()"'));
t('报价弹窗支持生效日期并回传 valid_from', HTML.includes('id="qFrom"') && HTML.includes('valid_from,valid_until'));
t('报价列表区分「未生效」状态', HTML.includes("'<span class=\"tag\">未生效</span>'"));
t('比价页说明「最低价只比较当前有效报价」', HTML.includes('最低价只在同一商品'));
t('周权重合计提示 100%', HTML.includes('合计应为 100%'));

console.log('\n--- G) 静态护栏：前端不得调用后端不存在的接口（catch 吞掉＝静默失效） ---');
// 真实缺陷：驾驶舱调 get('/api/reports/brief').catch(()=>null)，后端只有 /api/brief/daily 与 /api/brief/range
// ⇒ 品类 Top 环形图恒空且从不报错。护栏按「后端 src 全量字面量」比对前端非拼接静态路径。
const { readdirSync } = await import('node:fs');
const srcDir = new URL('../../worker/src/', import.meta.url);
const BACKEND = readdirSync(srcDir).filter(f => f.endsWith('.js'))
  .map(f => read('worker/src/' + f)).join('\n');
const backendLits = new Set([...BACKEND.matchAll(/([/]api\/[A-Za-z0-9_/:.-]+)/g)].map(m => m[1]));
// 6 项由动态拼接/子路由实现（线上实测 200），显式白名单，禁止扩大
const ALLOW = new Set(['/api/customers', '/api/suppliers', '/api/fpq/barcode', '/api/fpq/native', '/api/fpq/orders', '/api/fpq/stats']);
function unknownFrontendPaths(html) {
  const out = new Set();
  for (const m of html.matchAll(/\b(?:get|post|del|put)\('(\/api\/[^']*)'/g)) {
    const s = m[1];
    if (s.includes('${') || s.includes('"+')) continue;
    const p = s.split('?')[0];
    if (p === '/api/' || p.endsWith('/')) continue;   // 拼接前缀另有动态路由，不在此判
    if (!backendLits.has(p) && !ALLOW.has(p)) out.add(p);
  }
  return [...out];
}
t('🔴 前端不再调用不存在的 /api/reports/brief', !HTML.includes("'/api/reports/brief'"), '驾驶舱曾被 catch 吞成恒空');
t('驾驶舱改走 /api/brief/range 并显式给 30 天窗口', HTML.includes('/api/brief/range?from=') && HTML.includes('Date.now()-30*86400000'));
t('后端确有 /api/brief/range 且 businessBrief 返回 category_top',
  backendLits.has('/api/brief/range') && /export async function businessBrief[\s\S]{0,6000}category_top/.test(read('worker/src/store.js')));
const unknown = unknownFrontendPaths(HTML);
t('前端静态接口路径全部能在后端找到（白名单 6 项）', unknown.length === 0, JSON.stringify(unknown));
t('护栏变异自测：把 brief/range 改回 reports/brief 应被检出', (() => {
  const broken = HTML.replace('/api/brief/range?from=', '/api/reports/brief?from=');
  return broken !== HTML && unknownFrontendPaths(broken).includes('/api/reports/brief');
})());
t('护栏变异自测：新增一个虚构接口应被检出', unknownFrontendPaths(HTML + "get('/api/this-route-does-not-exist')").includes('/api/this-route-does-not-exist'));

console.log('\n--- 汇总 ---');
t('全程零 5xx / 零未捕获异常', serverErrors.length === 0, JSON.stringify(serverErrors.slice(0, 5)));
t('全程无非幂等 SQL 错误', sqlDiagnostics().length === 0, JSON.stringify(sqlDiagnostics().slice(0, 3)));
console.log(`\n===== v3.83 深水区第二轮：${pass} 通过 / ${fail} 失败（共 ${pass + fail}）=====`);
if (fail) process.exitCode = 1;
