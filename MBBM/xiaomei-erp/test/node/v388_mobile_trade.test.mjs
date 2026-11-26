// v3.88 移动端全链路开单回归：采购入库 / 调拨 / 销售退货 / 采购退货 的 create→confirm。
// 真实 worker.fetch + 全量 schema；纯后端契约验证（与小程序页面调用的接口一致）。
import { makeD1, applyFullSchema } from './d1.mjs';
import * as S from '../../worker/src/store.js';
import worker from '../../worker/src/index.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dir = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dir, '..', '..');
const PASS = [], FAIL = [];
function t(name, cond, extra) { (cond ? PASS : FAIL).push(name + (extra ? '  «' + extra + '»' : '')); }

const uid = 1, O = 87, WH1 = 1, WH2 = 2, P1 = 1;
const FILES = { put: async () => {}, list: async () => ({ objects: [] }), get: async () => null, delete: async () => {} };
function ins(db, t, o) {
  const cols = new Set(db.raw.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name));
  const k = Object.keys(o).filter((x) => cols.has(x));
  db.prepare(`INSERT INTO ${t}(${k.join(',')}) VALUES(${k.map(() => '?').join(',')})`).bind(...k.map((x) => o[x])).run();
}
const db = makeD1(); applyFullSchema(db); const now = Date.now();
ins(db, 'users', { id: uid, email: 'p@mbbm.asia', name: '种子', pass_hash: 'x', created_at: now });
ins(db, 'workspaces', { id: O, name: 'probe', type: 'company', owner_user_id: uid, status: 'opened', opened_at: now, created_at: now });
ins(db, 'workspace_members', { workspace_id: O, user_id: uid, role: 'owner', joined_at: now });
ins(db, 'warehouses', { id: WH1, owner: O, name: '总仓', code: 'W1', created_at: now });
ins(db, 'warehouses', { id: WH2, owner: O, name: '分仓', code: 'W2', created_at: now });
ins(db, 'products', { id: P1, owner: O, name: '液压滤芯', sku: 'FL-001', unit: '个', sale_price: 50, cost_price: 30, enabled: 1, created_at: now });
ins(db, 'customers', { id: 1, owner: O, name: '甲机械厂', created_at: now });
ins(db, 'suppliers', { id: 1, owner: O, name: '乙供应', created_at: now });
ins(db, 'inventory', { owner: O, product_id: P1, warehouse_id: WH1, qty: 100 });
ins(db, 'inventory', { owner: O, product_id: P1, warehouse_id: WH2, qty: 50 });
const env = { DB: db, FILES, ASSETS: { fetch: async () => new Response('nf', { status: 404 }) }, AI: null, AI_MODEL: '', AI_FALLBACK: '' };
const token = await S.createSession(db, uid, O);
async function call(p, m, b) {
  const r = await worker.fetch(new Request('https://erp.mbbm.asia' + p, { method: m, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: m === 'GET' ? undefined : JSON.stringify(b || {}) }), env);
  const tx = await r.text(); let d; try { d = JSON.parse(tx); } catch { d = tx.slice(0, 200); }
  return { s: r.status, d };
}
const qty = (w) => db.raw.prepare('SELECT qty FROM inventory WHERE owner=? AND product_id=? AND warehouse_id=?').get(O, P1, w).qty;

// 1) 采购入库
let r = await call('/api/purchases', 'POST', { warehouse_id: WH2, supplier_id: 1, items: [{ product_id: P1, qty: 5, price: 30 }] });
t('采购入库 创建 200', r.s === 200 && r.d.id, JSON.stringify(r.d));
const pid = r.d.id;
r = await call('/api/purchases/' + pid + '/confirm', 'POST', {});
t('采购入库 确认 200', r.s === 200 && r.d.ok === true, JSON.stringify(r.d));

// 2) 调拨
r = await call('/api/transfers', 'POST', { from_wh: WH1, to_wh: WH2, items: [{ product_id: P1, qty: 3 }] });
t('调拨 创建 200', r.s === 200 && r.d.id, JSON.stringify(r.d));
const tid = r.d.id;
r = await call('/api/transfers/' + tid + '/confirm', 'POST', {});
t('调拨 确认 200', r.s === 200 && r.d.ok === true, JSON.stringify(r.d));

// 3) 销售退货（先开销售单并确认）
r = await call('/api/sales', 'POST', { warehouse_id: WH1, customer_id: 1, items: [{ product_id: P1, qty: 2, price: 50 }] });
const sid = r.d.id;
await call('/api/sales/' + sid + '/confirm', 'POST', {});
r = await call('/api/returns', 'POST', { warehouse_id: WH1, customer_id: 1, items: [{ product_id: P1, qty: 1, price: 50 }] });
t('销售退货 创建 200', r.s === 200 && r.d.id, JSON.stringify(r.d));
const rid = r.d.id;
r = await call('/api/returns/' + rid + '/confirm', 'POST', {});
t('销售退货 确认 200', r.s === 200 && r.d.ok === true, JSON.stringify(r.d));

// 4) 采购退货
r = await call('/api/purchase-returns', 'POST', { warehouse_id: WH1, supplier_id: 1, items: [{ product_id: P1, qty: 1, price: 30 }] });
t('采购退货 创建 200', r.s === 200 && r.d.id, JSON.stringify(r.d));
const prid = r.d.id;
r = await call('/api/purchase-returns/' + prid + '/confirm', 'POST', {});
t('采购退货 确认 200', r.s === 200 && r.d.ok === true, JSON.stringify(r.d));

// 5) 销售退货直退缺客户 → 400（移动端提交前已拦截，但后端也必须拦截）
r = await call('/api/returns', 'POST', { warehouse_id: WH1, items: [{ product_id: P1, qty: 1 }] });
t('销售退货 缺客户 400', r.s === 400 && r.d.error === 'customer_required_for_direct', JSON.stringify(r.d));

// 库存终态自洽校验：WH1 100-3(调)-2(销)+1(销退)-1(采退)=95；WH2 50+5(采)+3(调)=58
t('库存终态 WH1=95', qty(WH1) === 95, '实际 ' + qty(WH1));
t('库存终态 WH2=58', qty(WH2) === 58, '实际 ' + qty(WH2));

// 6) 静态护栏：三个移动端页面都接入共享编辑器并暴露开单入口
for (const [name, file] of [['purchase', 'weapp/pages/purchase/purchase.js'], ['transfers', 'weapp/pages/transfers/transfers.js'], ['returns', 'weapp/pages/returns/returns.js']]) {
  const src = readFileSync(join(ROOT, file), 'utf8');
  t(`${name} 接入 tradeCreate 编辑器`, src.includes('tradeCreate') && src.includes('editor'));
  t(`${name} 暴露 enterCreate/onSubmit`, src.includes('enterCreate') && src.includes('onSubmit'));
}
const shared = readFileSync(join(ROOT, 'weapp/utils/tradeCreate.js'), 'utf8');
t('共享编辑器含 submitPipeline/addByCode/onQty', ['submitPipeline', 'addByCode', 'onQty'].every((k) => shared.includes(k)));

// 变异自测：删掉共享 submitPipeline，页面应失去该方法（node 解析会因 Object.assign 缺方法而在调用时报错，这里只验源码引用存在）
t('变异自测：submitPipeline 被页面调用', ['purchase', 'transfers', 'returns'].every((n) => readFileSync(join(ROOT, `weapp/pages/${n}/${n}.js`), 'utf8').includes('submitPipeline')));

console.log('\n--- 汇总 ---');
t('无服务端异常', FAIL.length === 0, FAIL.join(' | '));
console.log(`===== v3.88 移动端全链路开单：${PASS.length} 通过 / ${FAIL.length} 失败 =====`);
if (FAIL.length) { console.log('失败项：'); FAIL.forEach((x) => console.log('  ❌ ' + x)); }
process.exit(FAIL.length ? 1 : 0);
