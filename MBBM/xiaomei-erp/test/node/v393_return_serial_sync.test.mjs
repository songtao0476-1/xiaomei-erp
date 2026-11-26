// v3.93 退货序列号回写：销售退货收回在库 / 采购退货退厂 + 无歧义自动认领 + 过账前校验
// 运行： node test/node/v393_return_serial_sync.test.mjs
//
// 修的真缺陷：confirmSaleReturn / confirmPurchaseReturn 原来只动 inventory、完全不碰件 ——
// 客户退回来的整机在系统里仍是「已售且属于该客户」，退给供应商的件仍挂「在库」还能被卖出。
// 本用例钉死：
//   ① 指定 SN → 精确回写（销售：instock + 换退货仓 + 清客户归属；采购：returned + 记供应商）
//   ② 未指定 SN → 候选件数恰好等于退货数才自动认领；否则只告警、绝不猜
//   ③ 校验在过账**之前**：SN 不匹配时库存必须一分不动（否则回滚代价极高）
import { readFileSync } from 'node:fs';
import { makeD1, applyFullSchema } from './d1.mjs';
import * as S from '../../worker/src/store.js';
import worker from '../../worker/src/index.js';

let pass = 0, fail = 0;
const t = (n, c, extra = '') => {
  if (c) { pass++; console.log(`  ✅ ${n}`); }
  else { fail++; console.log(`  ❌ ${n} ${String(extra).slice(0, 300)}`); }
};
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const STORE = read('../../worker/src/store.js');
const IDX = read('../../worker/src/index.js');
const MIG = read('../../worker/schema_migrations/040_return_serial_nos.sql');
const SCHEMA = read('../../worker/schema.sql');

console.log('\n--- 1) 静态契约：迁移 + 两段式接入 + 回执透出 ---');
t('迁移给两张退货明细加 serial_nos', /ALTER TABLE sales_return_items ADD COLUMN serial_nos/.test(MIG)
  && /ALTER TABLE purchase_return_items ADD COLUMN serial_nos/.test(MIG));
t('schema.sql 同步新列（新装库同代）', (SCHEMA.match(/serial_nos TEXT,?\s+--\s*v3\.93/g) || []).length === 2);
t('明细写入带 serial_nos（销售/采购各一处）', (STORE.match(/serial_nos\) VALUES\([\s\S]{0,200}?normSerialList\(it\.serial_nos\)/g) || []).length === 2);
t('销售退货确认先 plan 后 commit', /planReturnSerials\(db, owner, o, items, 'sale'\)/.test(STORE)
  && /commitReturnSerials\(db, owner, o, sPlan\.plan, 'sale'/.test(STORE));
t('采购退货确认先 plan 后 commit', /planReturnSerials\(db, owner, o, items, 'purchase'\)/.test(STORE)
  && /commitReturnSerials\(db, owner, o, pPlan\.plan, 'purchase'/.test(STORE));
t('两条退货确认路由透出 serials', (IDX.match(/return json\(\{ ok: true, serials: r\.serials \|\| null \}\);/g) || []).length === 2);
const mutated = STORE.replace("const sPlan = await planReturnSerials(db, owner, o, items, 'sale');", '');
t('🔴 变异自测：抽掉销售退货的件回写规划会被捕获', !/planReturnSerials\(db, owner, o, items, 'sale'\)/.test(mutated));

console.log('\n--- 2) 真实接口：销售退货 ---');
const O = 93, db = makeD1(); applyFullSchema(db);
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
    if (res.status >= 500) serverErrors.push(`${method} ${path} -> ${res.status}`);
    return { status: res.status, data };
  } catch (e) {
    serverErrors.push(`${method} ${path} -> THROW ${String((e && e.message) || e).slice(0, 120)}`);
    return { status: 599, data: { throw: String(e && e.message || e) } };
  }
}
const uid = await S.createUser(db, { email: 'v393rt@mbbm.asia', name: '退货件', biz_name: '', pass_hash: 'x' });
db.prepare('INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,created_at) VALUES(?,?,?,?,?,?,?)')
  .bind(O, '退货机械', 'company', uid, 'opened', Date.now(), Date.now()).run();
db.prepare('INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(?,?,?,?)')
  .bind(O, uid, 'owner', Date.now()).run();
const TOKEN = await S.createSession(db, uid, O);
const call = (m, p, b) => api(m, p, b, TOKEN);
const WH1 = await S.createWarehouse(db, O, '发货仓', '');
const WH2 = await S.createWarehouse(db, O, '退回仓', '');
db.prepare('INSERT INTO customers(owner,name) VALUES(?,?)').bind(O, '甲客户').run();
const CUS = db.raw.prepare('SELECT id FROM customers WHERE owner=? ORDER BY id DESC LIMIT 1').get(O).id;
db.prepare('INSERT INTO suppliers(owner,name) VALUES(?,?)').bind(O, '乙供应').run();
const SUP = db.raw.prepare('SELECT id FROM suppliers WHERE owner=? ORDER BY id DESC LIMIT 1').get(O).id;
const trk = await S.createProduct(db, O, { name: '整机-推土机', unit: '台', sku: 'V393-TY', sale_price: 300000, cost_price: 240000, serial_tracked: 1 });
db.prepare('INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)').bind(O, trk, WH1, 10).run();
db.prepare('INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)').bind(O, trk, WH2, 0).run();
const invQ = (w) => Number(db.raw.prepare('SELECT qty FROM inventory WHERE owner=? AND product_id=? AND warehouse_id=?').get(O, trk, w)?.qty || 0);
const serOf = async (sn) => (await call('GET', '/api/serials/trace?sn=' + encodeURIComponent(sn))).data?.serial;

let r = await call('POST', '/api/serials', { product_id: trk, warehouse_id: WH1, warranty_months: 12, snList: ['V393A', 'V393B', 'V393C'] });
t('准备：3 台登记在库', r.status === 200 && r.data?.created === 3, JSON.stringify(r.data));
r = await call('POST', '/api/sales', { warehouse_id: WH1, customer_id: CUS, items: [{ product_id: trk, qty: 3, price: 300000, serial_nos: ['V393A', 'V393B', 'V393C'] }] });
const saleId = r.data?.id;
r = await call('POST', `/api/sales/${saleId}/confirm`, {});
t('准备：卖 3 台（件置已售并挂客户）', r.status === 200 && r.data?.serials?.shipped === 3, JSON.stringify(r.data?.serials));
t('库存已扣（WH1=7）', invQ(WH1) === 7, '实际 ' + invQ(WH1));

// 2.1 校验在过账之前：数量与件数不匹配 → 400 且库存一分不动
r = await call('POST', '/api/returns', { warehouse_id: WH2, customer_id: CUS, items: [{ product_id: trk, qty: 2, price: 300000, serial_nos: ['V393A'] }] });
const badRid = r.data?.id;
const invBefore = invQ(WH2);
r = await call('POST', `/api/returns/${badRid}/confirm`, {});
t('🔴 件数与数量不匹配 → 400 serial_qty_mismatch', r.status === 400 && r.data?.error === 'serial_qty_mismatch', JSON.stringify(r.data));
t('🔴 校验发生在过账之前：库存一分未动', invQ(WH2) === invBefore, `before=${invBefore} after=${invQ(WH2)}`);

// 2.2 指定 SN：精确收回
r = await call('POST', '/api/returns', { warehouse_id: WH2, customer_id: CUS, items: [{ product_id: trk, qty: 1, price: 300000, serial_nos: ['V393C'] }] });
const rid1 = r.data?.id;
r = await call('POST', `/api/returns/${rid1}/confirm`, {});
t('指定 SN 退货确认 → reverted=1', r.status === 200 && r.data?.serials?.reverted === 1, JSON.stringify(r.data));
const sC = await serOf('V393C');
t('件回到在库', sC?.status === 'instock', JSON.stringify(sC?.status));
t('件换到退货仓（不是原发货仓）', Number(sC?.warehouse_id) === Number(WH2), JSON.stringify({ wh: sC?.warehouse_id }));
t('🔴 客户归属已清空（件回自家仓，不再属于客户）', !sC?.party_id && !sC?.party_kind, JSON.stringify({ p: sC?.party_id, k: sC?.party_kind }));
t('时间线记了 return 流水', (await call('GET', '/api/serials/trace?sn=V393C')).data?.events?.some((e) => e.etype === 'return'));

// 2.3 未指定 SN 且有歧义：候选 2 件、退 1 件 → 只告警，绝不猜
r = await call('POST', '/api/returns', { warehouse_id: WH2, customer_id: CUS, items: [{ product_id: trk, qty: 1, price: 300000 }] });
const rid2 = r.data?.id;
r = await call('POST', `/api/returns/${rid2}/confirm`, {});
t('有歧义 → reverted=0 且不回写任何件', r.status === 200 && r.data?.serials?.reverted === 0, JSON.stringify(r.data?.serials));
t('🔴 但如实告警「无法唯一认定」', Array.isArray(r.data?.serials?.warnings)
  && r.data.serials.warnings.some((w) => String(w).includes('未指定序列号')), JSON.stringify(r.data?.serials?.warnings));
t('两件仍保持已售（没有被猜着改掉）', (await serOf('V393A'))?.status === 'sold' && (await serOf('V393B'))?.status === 'sold');

// 2.4 未指定 SN 但无歧义：候选 2 件 = 退 2 件 → 自动认领
r = await call('POST', '/api/returns', { warehouse_id: WH2, customer_id: CUS, items: [{ product_id: trk, qty: 2, price: 300000 }] });
const rid3 = r.data?.id;
r = await call('POST', `/api/returns/${rid3}/confirm`, {});
t('无歧义（候选=数量）→ 自动认领 2 件', r.status === 200 && r.data?.serials?.reverted === 2, JSON.stringify(r.data?.serials));
t('两件都已回仓', (await serOf('V393A'))?.status === 'instock' && (await serOf('V393B'))?.status === 'instock');

console.log('\n--- 3) 真实接口：采购退货退厂 ---');
r = await call('POST', '/api/serials', { product_id: trk, warehouse_id: WH1, snList: ['V393D', 'V393E'] });
t('准备：登记 2 台待退厂件', r.status === 200 && r.data?.created === 2, JSON.stringify(r.data));
r = await call('POST', '/api/purchase-returns', { warehouse_id: WH1, supplier_id: SUP, items: [{ product_id: trk, qty: 1, price: 240000, serial_nos: ['V393D'] }] });
const prid = r.data?.id;
r = await call('POST', `/api/purchase-returns/${prid}/confirm`, {});
t('采购退货确认 → reverted=1', r.status === 200 && r.data?.serials?.reverted === 1, JSON.stringify(r.data));
const sD = await serOf('V393D');
t('件置「已退回」', sD?.status === 'returned', JSON.stringify(sD?.status));
t('件挂了供应商', sD?.party_kind === 'supplier' && Number(sD?.party_id) === Number(SUP), JSON.stringify({ k: sD?.party_kind, p: sD?.party_id }));
t('退厂件不再出现在可售件里', (await call('GET', `/api/serials/available?product_id=${trk}&warehouse_id=${WH1}&limit=50`)).data?.rows?.every((x) => x.sn !== 'V393D'));

// 3.1 跨仓退厂 → 400（件不在本仓，不许凭空退）
r = await call('POST', '/api/serials', { product_id: trk, warehouse_id: WH2, snList: ['V393F'] });
const pr2 = await call('POST', '/api/purchase-returns', { warehouse_id: WH1, supplier_id: SUP, items: [{ product_id: trk, qty: 1, price: 240000, serial_nos: ['V393F'] }] });
r = await call('POST', `/api/purchase-returns/${pr2.data?.id}/confirm`, {});
t('🔴 跨仓退厂 → 400 serial_wrong_warehouse', r.status === 400 && r.data?.error === 'serial_wrong_warehouse', JSON.stringify(r.data));
t('🔴 被拒后件仍在库（没被误置退回）', (await serOf('V393F'))?.status === 'instock');

console.log('\n--- 门禁 ---');
t('全程无 5xx / 未捕获异常', serverErrors.length === 0, JSON.stringify(serverErrors.slice(0, 4)));

console.log(`\nv3.93 退货序列号回写：通过 ${pass} / 失败 ${fail}`);
if (fail) process.exit(1);
