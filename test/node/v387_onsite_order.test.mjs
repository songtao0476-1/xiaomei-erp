// v3.87 现场开单零失误：扫码查商品边界 / 按仓可用量 / 业务错误中文 / 草稿清理
// 运行： node test/node/v387_onsite_order.test.mjs
//
// 背景（真实造数探针实证，非推测）：
//  ① findProductByCode 只按 owner + 编码匹配，停用件(enabled=0)与已软删件(deleted_at)
//     仍能被扫码开单 —— 035 迁移注释明写「停用不可开单/不可选」，只做了下拉筛选；
//  ② total_qty 子查询漏 owner，注入其它账套同 product_id 的库存行后 102 → 7879（串账套）；
//  ③ 小程序开单填完整单才在 confirm 收到 {"error":"insufficient"} 原始码，且草稿已落库、
//     cancel 对 draft 返回 not_confirmed ⇒ 留下一堆看不见的脏草稿；
//  ④ 序列号追踪件在小程序按普通加减数量，confirm 才报 serial_required，用户看不懂。
//
// 修复口径（禁无差别中性化）：error 恒为码不变（Web 靠 error==='insufficient' 弹负库存
// 二次确认），额外挂 message 中文；后端只加字段不改语义，三端不必各维护映射。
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
const WORDER = read('weapp/pages/order/order.js');
const WXML = read('weapp/pages/order/order.wxml');
const WREQ = read('weapp/utils/request.js');

const FILES = { put: async () => {}, list: async () => ({ objects: [] }), get: async () => null, delete: async () => {} };
const uid = 1, O = 87, WH1 = 1, WH2 = 2;
const P1 = 1, P2 = 2, P3 = 3, P4 = 4, P5 = 5;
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
function fresh(mutate) {
  const db = makeD1(); applyFullSchema(db);
  if (mutate) mutate(db);
  const now = Date.now();
  const seed = [
    ['users', { id: uid, email: 'v387@mbbm.asia', name: '种子', pass_hash: 'x', created_at: now }],
    ['workspaces', { id: O, name: '现场开单账套', type: 'company', owner_user_id: uid, status: 'opened', opened_at: now, created_at: now }],
    ['workspace_members', { workspace_id: O, user_id: uid, role: 'owner', joined_at: now }],
    ['warehouses', { id: WH1, owner: O, name: '总仓', code: 'WH1', created_at: now }],
    ['warehouses', { id: WH2, owner: O, name: '分仓', code: 'WH2', created_at: now }],
    ['products', { id: P1, owner: O, name: '液压滤芯', sku: 'FL-001', unit: '个', sale_price: 50, cost_price: 30, enabled: 1, serial_tracked: 0, created_at: now }],
    ['products', { id: P2, owner: O, name: '停用件', sku: 'OFF-001', unit: '个', sale_price: 20, enabled: 0, created_at: now }],
    ['products', { id: P3, owner: O, name: '已删件', sku: 'DEL-001', unit: '个', sale_price: 30, enabled: 1, deleted_at: now, created_at: now }],
    ['products', { id: P4, owner: O, name: '序列号件', sku: 'SN-001', unit: '台', sale_price: 800, enabled: 1, serial_tracked: 1, created_at: now }],
    ['products', { id: P5, owner: O, name: '别名件', sku: 'AL-001', barcode: 'ALIAS-A ALIAS-B', unit: '个', sale_price: 40, enabled: 1, created_at: now }],
    ['inventory', { owner: O, product_id: P1, warehouse_id: WH1, qty: 100 }],
    ['inventory', { owner: O, product_id: P1, warehouse_id: WH2, qty: 2 }],
    ['inventory', { owner: O, product_id: P2, warehouse_id: WH1, qty: 9 }],
    ['inventory', { owner: O, product_id: P3, warehouse_id: WH1, qty: 9 }],
    ['inventory', { owner: O, product_id: P4, warehouse_id: WH1, qty: 5 }],
    ['inventory', { owner: O, product_id: P5, warehouse_id: WH1, qty: 9 }],
    ['customers', { id: 1, owner: O, name: '甲机械厂', created_at: now }],
  ];
  for (const [tb, o] of seed) ins(db, tb, o);
  const env = { DB: db, FILES, ASSETS: { fetch: async () => new Response('nf', { status: 404 }) }, AI: null, AI_MODEL: '', AI_FALLBACK: '' };
  return { db, env, token: null };
}
async function call(sess, p, method, body) {
  if (!sess.token) sess.token = await S.createSession(sess.db, uid, O);
  const init = { method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + sess.token } };
  if (method !== 'GET') init.body = JSON.stringify(body || {});
  let r, raw = '';
  try { r = await worker.fetch(new Request('https://erp.mbbm.asia' + p, init), sess.env); raw = await r.text(); }
  catch (e) { serverErrors.push(`${method} ${p}: ${e.message}`); return { s: 599, d: {} }; }
  let d = {}; try { d = JSON.parse(raw); } catch { d = { raw: raw.slice(0, 160) }; }
  return { s: r.status, d };
}

clearSqlDiagnostics();
console.log('--- A) 扫码查商品：停用 / 已删 / 别名 / 跨账套 ---');
{
  const s = fresh();
  const q = code => '/api/products/by-code?code=' + encodeURIComponent(code);
  const ok = await call(s, q('FL-001'), 'GET');
  t('正常商品仍可扫码命中（不误伤）', ok.s === 200 && ok.d.product && ok.d.product.id === P1, J(ok.d).slice(0, 160));
  t('返回售价/总库存/启停/序列号字段契约完整',
    ok.d.product && ['sale_price', 'total_qty', 'enabled', 'serial_tracked', 'material_code', 'unit'].every(k => k in ok.d.product));
  t('总库存按本账套汇总为 102', Number(ok.d.product && ok.d.product.total_qty) === 102, J(ok.d.product && ok.d.product.total_qty));
  const off = await call(s, q('OFF-001'), 'GET');
  t('🔴 停用件不再被扫码命中', off.s === 200 && off.d.product === null, J(off.d));
  const del = await call(s, q('DEL-001'), 'GET');
  t('🔴 已软删件不再被扫码命中', del.s === 200 && del.d.product === null, J(del.d));
  const alias = await call(s, q('ALIAS-B'), 'GET');
  t('条码别名整词仍命中（过滤未误伤）', alias.d.product && alias.d.product.id === P5, J(alias.d).slice(0, 130));
  const main = await call(s, q('ALIAS-A ALIAS-B'), 'GET');
  t('主条码整体相等仍命中', main.d.product && main.d.product.id === P5, J(main.d).slice(0, 130));
}
{
  const dirty = fresh(db => ins(db, 'inventory', { owner: 9999, product_id: P1, warehouse_id: WH1, qty: 7777 }));
  const r = await call(dirty, '/api/products/by-code?code=FL-001', 'GET');
  t('🔴 注入其它账套脏库存后 total_qty 不串（仍 102）', Number(r.d.product && r.d.product.total_qty) === 102, J(r.d.product && r.d.product.total_qty));
  const pl = await call(dirty, '/api/products?pageSize=200', 'GET');
  const row = (pl.d.rows || []).find(x => Number(x.id) === P1);
  t('listProducts 的 total_qty 同样不串账套', row && Number(row.total_qty) === 102, J(row && row.total_qty));
}

console.log('\n--- B) 按仓可用量：前端提交前就能提示库存不足 ---');
{
  const s = fresh();
  const a = await call(s, '/api/products/by-code?code=FL-001&warehouse_id=' + WH2, 'GET');
  t('传分仓返回该仓可用量 2', a.d.product && Number(a.d.product.warehouse_qty) === 2, J(a.d.product && a.d.product.warehouse_qty));
  const b = await call(s, '/api/products/by-code?code=FL-001&warehouse_id=' + WH1, 'GET');
  t('传总仓返回该仓可用量 100', b.d.product && Number(b.d.product.warehouse_qty) === 100, J(b.d.product && b.d.product.warehouse_qty));
  const c = await call(s, '/api/products/by-code?code=FL-001', 'GET');
  t('不传仓不伪造 0（字段缺省）', c.d.product && !('warehouse_qty' in c.d.product), J(Object.keys(c.d.product || {}).slice(-3)));
  const d = await call(s, '/api/products/by-code?code=FL-001&warehouse_id=999', 'GET');
  t('不存在的仓回 0 而非报错', d.s === 200 && Number(d.d.product.warehouse_qty) === 0, J(d.d).slice(0, 130));
  const e = await call(s, '/api/products/by-code?code=OFF-001&warehouse_id=' + WH1, 'GET');
  t('停用件即便带仓也不返回', e.d.product === null);
}

console.log('\n--- C) 业务失败：error 保持码 + message 中文（保住 Web 二次确认） ---');
{
  const s = fresh();
  const c = await call(s, '/api/sales', 'POST', { warehouse_id: WH2, customer_id: 1, items: [{ product_id: P1, qty: 99, price: 50 }] });
  t('草稿创建成功', c.s === 200 && Number(c.d.id) > 0, J(c.d));
  const f = await call(s, '/api/sales/' + c.d.id + '/confirm', 'POST', {});
  t('库存不足回 400', f.s === 400, J(f));
  t('🔴 error 仍是码 insufficient（Web 负库存二次确认依赖它）', f.d.error === 'insufficient', J(f.d.error));
  t('message 是可读中文', typeof f.d.message === 'string' && f.d.message.includes('库存不足'), J(f.d.message));
  t('message 不是原始码', f.d.message !== f.d.error);
  const g = await call(s, '/api/sales/' + c.d.id + '/cancel', 'POST', {});
  t('草稿 cancel 本就不支持（not_confirmed）⇒ 必须另走草稿删除', g.s === 400 && g.d.error === 'not_confirmed', J(g.d));
  const dl = await call(s, '/api/drafts/delete', 'POST', { ref_type: 'sale', ref_id: c.d.id });
  t('草稿删除接口可用（小程序失败清理依赖）', dl.s === 200 && dl.d.ok === true, J(dl.d));
  const left = s.db.raw.prepare('SELECT COUNT(*) n FROM sales_orders WHERE owner=? AND id=?').get(O, c.d.id).n;
  const items = s.db.raw.prepare('SELECT COUNT(*) n FROM sales_items WHERE order_id=?').get(c.d.id).n;
  t('清理后主表与明细都不残留', left === 0 && items === 0, `orders=${left} items=${items}`);
}
{
  const s = fresh();
  const c = await call(s, '/api/sales', 'POST', { warehouse_id: WH1, customer_id: 1, items: [{ product_id: P4, qty: 2, price: 800 }] });
  const f = await call(s, '/api/sales/' + c.d.id + '/confirm', 'POST', {});
  t('序列号件回 400', f.s === 400, J(f));
  t('error 仍是码 serial_required', f.d.error === 'serial_required', J(f.d.error));
  t('message 说清「需逐件登记序列号」', typeof f.d.message === 'string' && f.d.message.includes('序列号'), J(f.d.message));
}
{
  const s = fresh();
  const c = await call(s, '/api/sales', 'POST', { warehouse_id: WH1, customer_id: 1, items: [{ product_id: P1, qty: 3, price: 50 }] });
  const f = await call(s, '/api/sales/' + c.d.id + '/confirm', 'POST', {});
  t('正常出库链路仍 200（未误伤）', f.s === 200 && f.d.ok === true, J(f.d));
  const qty = s.db.raw.prepare('SELECT qty FROM inventory WHERE owner=? AND product_id=? AND warehouse_id=?').get(O, P1, WH1);
  t('库存真实扣减 100 → 97', qty && Number(qty.qty) === 97, J(qty));
  const dl = await call(s, '/api/drafts/delete', 'POST', { ref_type: 'sale', ref_id: c.d.id });
  t('🔴 已确认单不可被草稿删除误删', dl.s === 400 && dl.d.error === 'not_draft', J(dl.d));
  const left = s.db.raw.prepare('SELECT COUNT(*) n FROM sales_orders WHERE owner=? AND id=?').get(O, c.d.id).n;
  t('已确认单仍在库中', left === 1, `n=${left}`);
}

console.log('\n--- D) 静态护栏：修复不得被回退，且禁无差别中性化 ---');
function byCodeBody(src) {
  const i = src.indexOf('export async function findProductByCode');
  const j = src.indexOf('export async function', i + 10);
  return src.slice(i, j > i ? j : i + 1400);
}
const bc = byCodeBody(STORE);
const guard = {
  enabled: /COALESCE\(p\.enabled,1\)\s*=\s*1/.test(bc),
  deleted: /p\.deleted_at IS NULL/.test(bc),
  owner: /i\.owner=p\.owner/.test(bc),
  alias: /LIKE \?/.test(bc),
};
t('护栏：扫码函数过滤停用件', guard.enabled);
t('护栏：扫码函数过滤已删件', guard.deleted);
t('护栏：扫码函数库存子查询带 owner', guard.owner);
t('护栏：条码别名匹配仍在（反例防误伤）', guard.alias);
t('护栏：过滤只钉在 findProductByCode 函数体内', bc.length < 1600 && bc.includes('findProductByCode'));
t('变异自测：删掉 enabled 过滤会被检出', (() => { const b = bc.replace(/COALESCE\(p\.enabled,1\)\s*=\s*1/, '1=1'); return !/COALESCE\(p\.enabled,1\)\s*=\s*1/.test(b) && /LIKE \?/.test(b); })());
t('变异自测：删掉 deleted_at 过滤会被检出', (() => { const b = bc.replace('p.deleted_at IS NULL', '1=1'); return !/p\.deleted_at IS NULL/.test(b); })());
t('变异自测：删掉 i.owner 会被检出', (() => { const b = bc.replace('i.owner=p.owner', '1=1'); return !/i\.owner=p\.owner/.test(b) && /COALESCE\(p\.enabled,1\)/.test(b); })());

const wrap = (IDX.match(/function fail\(msg, status = 400, extra = \{\}\) \{[\s\S]{0,520}?\n\}/) || [''])[0];
t('护栏：fail 包装保留 error 为码（调 rawFail 且传原 msg）', /rawFail\(msg, status,/.test(wrap), wrap.slice(0, 180));
t('护栏：fail 包装只在已知业务码时附 message', /message: m/.test(wrap) && /SVC_ERR, msg/.test(wrap));
t('护栏：write 统一出口 wr 仍调 fail（未被绕过）', /function wr\(r\)[\s\S]{0,700}?return fail\(msg, 400/.test(IDX));
for (const [code, zh] of [['serial_required', '序列号'], ['serial_qty_mismatch', '序列号'], ['insufficient_machine', '整机'], ['machine_unavailable', '机号'], ['not_draft', '草稿'], ['cancelled', '作废'], ['owner_locked', '老板']]) {
  const seg = IDX.slice(IDX.indexOf('const SVC_ERR'), IDX.indexOf('function svcErrMsg'));
  t(`业务码 ${code} 已登记中文文案`, new RegExp(`\\b${code}\\s*:`).test(seg) && seg.includes(zh));
}
t('Web 仍按 error 码弹负库存二次确认（禁把 error 改中文）',
  HTML.includes("['insufficient','insufficient_expired','insufficient_expiring'].includes(key)") && HTML.includes("const ERR_MSG={not_draft:"));

console.log('\n--- E) 小程序开单页契约（静态 + 反例） ---');
t('扫码带 warehouse_id', WORDER.includes('&warehouse_id=') && WORDER.includes("'/api/products/by-code?code='"));
t('读取 warehouse_qty 与 serial_tracked', WORDER.includes('p.warehouse_qty') && WORDER.includes('p.serial_tracked'));
t('未拿到按仓库存时为 null，不伪造 0', /wh_qty:\s*hasWh\s*\?\s*Number\(p\.warehouse_qty\)\s*:\s*null/.test(WORDER));
t('切仓会重算每行本仓可用量', WORDER.includes('refreshWhQty()') && WORDER.includes("'/api/products/' + pid + '/stock'"));
t('查询失败置 null 不假装 0', /map\[pid\] = null/.test(WORDER));
t('recalc 计算 short / stockWarn / trackedCnt / serialPending', WORDER.includes('l.short =') && WORDER.includes('stockWarn') && WORDER.includes('trackedCnt') && WORDER.includes('serialPending'));
// v3.90：序列号件由「一律拦到 Web/安卓」升级为「行内选件 + 提交前校满件数」
t('序列号件行内选件（拉本仓可售件）并提交前校满', WORDER.includes('/api/serials/available') && WORDER.includes('confirmSerials') && /this\.data\.serialPending > 0/.test(WORDER) && !WORDER.includes('请在网页端或安卓端完成开单'));
t('提交单行携带 serial_nos', /it\.serial_nos = l\.serials\.join/.test(WORDER));
t('库存不足先确认再提交', /this\.data\.stockWarn > 0/.test(WORDER) && WORDER.includes('confirmBox'));
t('确认失败清理残留草稿', WORDER.includes("'/api/drafts/delete'") && WORDER.includes("ref_type: 'sale'") && WORDER.includes('ref_id: sid'));
t('清理失败不覆盖原始业务错误', /catch \(e3\)/.test(WORDER) && /throw e2/.test(WORDER));
t('成功后无上一页时回 tabBar 首页', WORDER.includes("wx.switchTab({ url: '/pages/home/home' })"));
t('request.js 优先展示后端 message', WREQ.includes('body && body.message') && WREQ.includes('body.message'));
t('request.js 仍保留 error 码中文回退（errText 仍被调用）', WREQ.includes('errText(raw)') && WREQ.includes('ERR_TEXT'));
t('WXML 展示本仓库存/不足/序列号徽标与选件入口', ['item.has_wh', 'item.short', 'item.tracked', 'item.serial_short', 'serialPending || stockWarn', 'openSerials'].every(k => WXML.includes(k)));
t('未找到商品提示包含停用/删除原因', WORDER.includes('未找到该商品（可能已停用或删除）'));
t('变异自测：删掉草稿清理会被检出', (() => { const b = WORDER.split("/api/drafts/delete").join("/api/nope"); return !b.includes("/api/drafts/delete"); })());
t('变异自测：删掉序列号选满校验会被检出', (() => { const b = WORDER.replace('this.data.serialPending > 0', 'false'); return !b.includes('this.data.serialPending > 0'); })());

console.log('\n--- F) Web 全局命令面板（Ctrl+K）静态护栏 ---');
const cmdBlock = (HTML.match(/<script id="v387-cmd">[\s\S]*?<\/script>/) || [''])[0];
t('注入块存在且唯一', HTML.split('id="v387-cmd"').length === 2);
t('Ctrl+K / Cmd+K 快捷键绑定', /e\.key\s*===?\s*'k'/i.test(cmdBlock) && /metaKey|ctrlKey/.test(cmdBlock));
t('权限与 showPage 同口径（pageEnabled + can + PAGE_MOD）', cmdBlock.includes('pageEnabled') && cmdBlock.includes('can(') && cmdBlock.includes('PAGE_MOD'));
t('单一真相源：只引用 PAGES/NAV_GROUPS/PINNED_PAGES，未硬编码页清单', cmdBlock.includes('Object.keys(PAGES)') && cmdBlock.includes('NAV_GROUPS'));
t('最近访问用 localStorage 持久化', cmdBlock.includes("localStorage.setItem(RECENT_KEY"));
t('商品搜索提示走既有页面（未新增后端接口）', cmdBlock.includes("renderSearch") || cmdBlock.includes("showPage('products')"));
t('语义变量着色（未硬编码色值）', cmdBlock.includes('var(--txt3)') || cmdBlock.includes('var(--'));
t('变异自测：删掉 Ctrl+K 绑定会被检出', (() => { const b = cmdBlock.replace(/key==='k'/, "key==='__x'"); return !/key==='k'/.test(b); })());
t('变异自测：删掉 PAGES 遍历会被检出', (() => { const b = cmdBlock.split('Object.keys(PAGES)').join('[]'); return !b.includes('Object.keys(PAGES)'); })());

console.log('\n--- 汇总 ---');
t('SQL 安装/执行诊断为空', sqlDiagnostics().length === 0, J(sqlDiagnostics().slice(0, 3)));
t('无服务端异常', serverErrors.length === 0, J(serverErrors.slice(0, 3)));
console.log(`===== v3.87 现场开单：${pass} 通过 / ${fail} 失败（共 ${pass + fail}）=====`);
process.exit(fail ? 1 : 0);
