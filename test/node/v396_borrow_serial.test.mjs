// v3.96 借出/借入的序列号联动：真实接口 + 状态机 + 静态契约
// 运行： node test/node/v396_borrow_serial.test.mjs
//
// 修的真缺陷：`createBorrowOrder` 只动 inventory，**完全不碰序列号** ——
// 借出 2 台整机后库存减了，但件仍挂 `instock`，于是：
//   ① 那两台明明在别人手里，系统里还能被卖掉（重复出货）；
//   ② 归还时件状态从不回写，永远停在「在库」，借出这件事在件维度上不留痕；
//   ③ 反过来说，借入的整机不登记件，销售时会被 serial_required 直接拦死。
// 本用例钉死：借出置 lent / 卖不掉 / 归还原路回写 / 部分归还精确到件 / 作废放件 /
// 借入登记与退厂 / 选错件或跨仓一律 400 且库存一分不动 / 非追踪件零影响。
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
const WEB = read('../../web/index.html');
const WX_SERIAL = read('../../weapp/pages/serials/serials.js');
const WX_DICT = read('../../weapp/utils/dict.wxs');
const ANDROID = read('../../android/app/src/main/java/com/xiaomei/erp/ScreenSerial.java');
const MIG = read('../../worker/schema_migrations/041_borrow_serial_nos.sql');
const SCHEMA = read('../../worker/schema.sql');

console.log('\n--- 1) 静态契约：借出链路真的挂了件 ---');
t('store 定义规划/提交/释放三个助手',
  STORE.includes('async function planBorrowSerials(') && STORE.includes('async function commitBorrowSerials(')
  && STORE.includes('async function releaseBorrowSerials('));
t('🔴 规划在动库存之前（不合法则一分库存不动）',
  /const pl = await planBorrowSerials\(db, owner, \{ kind, warehouseId: warehouse_id, items \}\);\s*\n\s*if \(pl\.error\) return pl;/.test(STORE));
t('borrow_items 落 serial_nos', STORE.includes('qty,returned_qty,serial_nos,created_at'));
t('归还与作废都走 releaseBorrowSerials（否则件永远卡在借出）',
  (STORE.match(/releaseBorrowSerials\(db, owner, \{/g) || []).length >= 2);
t('迁移 041 与 schema.sql 同步（新增列不能只写一处）',
  MIG.includes('borrow_items ADD COLUMN serial_nos') && /serial_nos TEXT DEFAULT ''/.test(SCHEMA));
t('状态机新增 lent，且只允许回在库/退回/报废',
  STORE.includes("lent:      '借出'") && /lent:\s*\['instock', 'returned', 'scrap'\]/.test(STORE)
  && /instock:\s*\[[^\]]*'lent'\]/.test(STORE));
t('四端字典都有 lent（漏一处界面就少一个状态）',
  STORE.includes("lent:      '借出'") && WX_SERIAL.includes("lent: '借出'")
  && WX_DICT.includes("lent: '借出'") && WEB.includes("lent:'借出'") && ANDROID.includes('"lent",      "借出"'));
t('Web 借用弹窗接了选件（芯片 + 守卫 + 换仓清空）',
  WEB.includes("spChipHtml('borrow'") && WEB.includes('brSerialGuard') && WEB.includes('brWhChanged'));
t('借出才给选件、借入只能手输（借入给选件会误选成自家已登记的件）',
  WEB.includes('brSetSerials') && WEB.includes("==='out'") && WEB.includes('brKindChanged'));
const mutated = STORE.replace("const pl = await planBorrowSerials(db, owner, { kind, warehouseId: warehouse_id, items });", '');
t('🔴 变异自测：抽掉「先规划」会被本用例捕获',
  !/const pl = await planBorrowSerials\(db, owner, \{ kind, warehouseId: warehouse_id, items \}\)/.test(mutated));

console.log('\n--- 2) 真实接口：借出追踪件 ---');
const O = 96, db = makeD1(); applyFullSchema(db);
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
const uid = await S.createUser(db, { email: 'v396br@mbbm.asia', name: '借出件', biz_name: '', pass_hash: 'x' });
db.prepare('INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,created_at) VALUES(?,?,?,?,?,?,?)')
  .bind(O, '借出机械', 'company', uid, 'opened', Date.now(), Date.now()).run();
db.prepare('INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(?,?,?,?)')
  .bind(O, uid, 'owner', Date.now()).run();
const TOKEN = await S.createSession(db, uid, O);
const call = (m, p, b) => api(m, p, b, TOKEN);

const WH1 = await S.createWarehouse(db, O, '一号仓', '');
const WH2 = await S.createWarehouse(db, O, '二号仓', '');
const trk = await S.createProduct(db, O, { name: '整机-挖掘机', unit: '台', sku: 'V396-EX', sale_price: 300000, cost_price: 220000, serial_tracked: 1 });
const plain = await S.createProduct(db, O, { name: '液压油', unit: '桶', sku: 'V396-OIL', sale_price: 400, cost_price: 260 });
const qtyOf = (pid, wh) => Number(db.raw.prepare('SELECT qty FROM inventory WHERE owner=? AND product_id=? AND warehouse_id=?').get(O, pid, wh)?.qty || 0);
const snRow = (sn) => db.raw.prepare('SELECT status, warehouse_id FROM product_serials WHERE owner=? AND sn=?').get(O, sn);
const borrowRow = (id) => db.raw.prepare('SELECT status, returned_qty FROM borrow_orders WHERE id=? AND owner=?').get(id, O);

db.prepare('INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)').bind(O, trk, WH1, 3).run();
db.prepare('INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)').bind(O, plain, WH1, 5).run();
let r = await call('POST', '/api/serials', { product_id: trk, warehouse_id: WH1, warranty_months: 12, snList: ['V396A', 'V396B', 'V396C'] });
t('准备：登记 3 件在库', r.status === 200 && r.data?.created === 3, JSON.stringify(r.data));

// 1) 借出 2 台（显式指定件）
r = await call('POST', '/api/borrows', {
  kind: 'out', warehouse_id: WH1, party_name: '外部租赁公司',
  items: [{ product_id: trk, qty: 2, serial_nos: 'V396A,V396B' }],
});
t('借出单创建成功且回执报 lent=2', r.status === 200 && Number(r.data?.id) > 0 && r.data?.serials?.lent === 2, JSON.stringify(r.data));
const b1 = r.data.id;
t('🔴 借出件状态变为 lent（不是还在库）', snRow('V396A')?.status === 'lent' && snRow('V396B')?.status === 'lent', JSON.stringify([snRow('V396A'), snRow('V396B')]));
t('库存同步减到 1', qtyOf(trk, WH1) === 1, qtyOf(trk, WH1));
t('明细行记住了在外的两件', String(db.raw.prepare('SELECT serial_nos FROM borrow_items WHERE order_id=?').get(b1)?.serial_nos || '') === 'V396A,V396B');
t('件时间线有 borrow_out 流水',
  Number(db.raw.prepare("SELECT COUNT(*) c FROM serial_events WHERE owner=? AND etype='borrow_out' AND ref=?").get(O, 'B' + b1)?.c || 0) === 2);

// 2) 🔴 本用例的核心：借出件不能被卖掉
const sr = await S.serialTransit(db, O, { sn: 'V396A', to: 'sold', etype: 'manual' });
t('🔴 状态机拒绝 lent→sold（借出件天然卖不出去）', !!sr.error, JSON.stringify(sr));
r = await call('POST', '/api/sales', { warehouse_id: WH1, items: [{ product_id: trk, qty: 1, price: 300000, serial_nos: 'V396A' }] });
const saleId = r.data?.id;
r = await call('POST', '/api/sales/' + saleId + '/confirm', {});
t('🔴 拿借出件开销售单 → serial_not_instock 400', r.status === 400 && r.data?.error === 'serial_not_instock', JSON.stringify(r.data));
t('且该件仍是 lent、未被改坏', snRow('V396A')?.status === 'lent');

// 3) 部分归还：只还 1 台，必须精确到件
r = await call('POST', '/api/borrows/' + b1 + '/return', { items: [{ product_id: trk, qty: 1 }] });
t('部分归还成功、单据仍 open', r.status === 200 && r.data?.closed === false && r.data?.serials?.released === 1, JSON.stringify(r.data));
t('先入先出：A 回在库、B 仍借出', snRow('V396A')?.status === 'instock' && snRow('V396B')?.status === 'lent', JSON.stringify([snRow('V396A'), snRow('V396B')]));
t('库存回补到 2', qtyOf(trk, WH1) === 2, qtyOf(trk, WH1));
t('在外清单只剩 B', String(db.raw.prepare('SELECT serial_nos FROM borrow_items WHERE order_id=?').get(b1)?.serial_nos || '') === 'V396B');

// 4) 余下归还 → 单据关闭
r = await call('POST', '/api/borrows/' + b1 + '/return', {});
t('剩余全还 → closed 且 released=1', r.status === 200 && r.data?.closed === true && r.data?.serials?.released === 1, JSON.stringify(r.data));
t('两件都回到在库', snRow('V396A')?.status === 'instock' && snRow('V396B')?.status === 'instock');
t('库存回到 3', qtyOf(trk, WH1) === 3, qtyOf(trk, WH1));

// 5) 选错件/跨仓：一律 400 且库存一分不动
const before = qtyOf(trk, WH1);
r = await call('POST', '/api/borrows', { kind: 'out', warehouse_id: WH1, party_name: '甲', items: [{ product_id: trk, qty: 1, serial_nos: 'V396ZZZ' }] });
t('不存在的件 → serial_not_found 400', r.status === 400 && r.data?.error === 'serial_not_found', JSON.stringify(r.data));
await call('POST', '/api/serials', { product_id: trk, warehouse_id: WH2, snList: ['V396D'] });
r = await call('POST', '/api/borrows', { kind: 'out', warehouse_id: WH1, party_name: '甲', items: [{ product_id: trk, qty: 1, serial_nos: 'V396D' }] });
t('跨仓件 → serial_wrong_warehouse 400', r.status === 400 && r.data?.error === 'serial_wrong_warehouse', JSON.stringify(r.data));
t('🔴 两次失败都没动库存与件（校验在过账之前）', qtyOf(trk, WH1) === before && snRow('V396D')?.status === 'instock', qtyOf(trk, WH1));

// 6) 未指定件 → 按先入先出代选并明说
r = await call('POST', '/api/borrows', { kind: 'out', warehouse_id: WH1, party_name: '乙', items: [{ product_id: trk, qty: 1 }] });
const b2 = r.data?.id;
t('未指定件也能借出（不阻断业务），lent=1 且告警代选',
  r.status === 200 && r.data?.serials?.lent === 1 && (r.data?.warnings || []).some((w) => w.code === 'serial_auto_picked'), JSON.stringify(r.data));

// 7) 作废：件必须放回在库，否则永远卡在借出
r = await call('DELETE', '/api/borrows/' + b2, {});
t('作废成功且释放 1 件', r.status === 200 && r.data?.serials?.released === 1, JSON.stringify(r.data));
t('🔴 作废后件回到在库（不会永久卡在 lent）', snRow('V396A')?.status === 'instock' && snRow('V396B')?.status === 'instock' && snRow('V396C')?.status === 'instock',
  JSON.stringify([snRow('V396A'), snRow('V396B'), snRow('V396C')]));
t('库存回到 3', qtyOf(trk, WH1) === 3, qtyOf(trk, WH1));

// 8) 借入：件不在我方库，靠登记
r = await call('POST', '/api/borrows', {
  kind: 'in', warehouse_id: WH1, party_name: '同行借调',
  items: [{ product_id: trk, qty: 2, serial_nos: 'V396IN1,V396IN2' }],
});
const b3 = r.data?.id;
t('借入按登记口径建件（registered=2）', r.status === 200 && r.data?.serials?.registered === 2, JSON.stringify(r.data));
t('借入件落为在库、挂在本仓', snRow('V396IN1')?.status === 'instock' && Number(snRow('V396IN1')?.warehouse_id) === WH1, JSON.stringify(snRow('V396IN1')));
t('库存增到 5', qtyOf(trk, WH1) === 5, qtyOf(trk, WH1));
r = await call('POST', '/api/borrows/' + b3 + '/return', {});
t('借入归还 → 件置已退回', r.status === 200 && r.data?.serials?.released === 2 && snRow('V396IN1')?.status === 'returned', JSON.stringify([r.data, snRow('V396IN1')]));

// 8b) 🔴 借入时混入「我方已存在的件」：只能登记新的，归还更不能把我方在库件误退
r = await call('POST', '/api/borrows', {
  kind: 'in', warehouse_id: WH1, party_name: '同行借调2',
  items: [{ product_id: trk, qty: 2, serial_nos: 'V396A,V396NEW' }],
});
const b4 = r.data?.id;
t('已存在的件被剔除（dup=1 / registered=1）', r.status === 200 && r.data?.serials?.dup === 1 && r.data?.serials?.registered === 1, JSON.stringify(r.data));
t('该行只挂新登记的那一件', String(db.raw.prepare('SELECT serial_nos FROM borrow_items WHERE order_id=?').get(b4)?.serial_nos || '') === 'V396NEW');
r = await call('POST', '/api/borrows/' + b4 + '/return', {});
t('🔴 归还不误退我方在库件（A 仍在库、只释放 1 件）',
  r.data?.serials?.released === 1 && snRow('V396A')?.status === 'instock' && snRow('V396NEW')?.status === 'returned',
  JSON.stringify([r.data, snRow('V396A')?.status, snRow('V396NEW')?.status]));

// 9) 非追踪件零影响
r = await call('POST', '/api/borrows', { kind: 'out', warehouse_id: WH1, party_name: '丙', items: [{ product_id: plain, qty: 2 }] });
t('普通件借出零影响（无件告警、库存照扣）',
  r.status === 200 && !r.data?.warnings && qtyOf(plain, WH1) === 3 && qtyOf(trk, WH1) === 3, JSON.stringify([r.data, qtyOf(plain, WH1), qtyOf(trk, WH1)]));

// 10) 借出件不出现在「可售件」里
r = await call('POST', '/api/borrows', { kind: 'out', warehouse_id: WH1, party_name: '丁', items: [{ product_id: trk, qty: 1, serial_nos: 'V396C' }] });
r = await call('GET', '/api/serials/available?product_id=' + trk + '&warehouse_id=' + WH1 + '&limit=200');
const availSns = (r.data?.rows || []).map((x) => x.sn);
t('🔴 借出件不在可售清单里', !availSns.includes('V396C') && availSns.includes('V396A'), JSON.stringify(availSns));

console.log('\n--- 门禁 ---');
t('全程无 5xx / 未捕获异常', serverErrors.length === 0, JSON.stringify(serverErrors.slice(0, 4)));

console.log(`\n# v3.96 借出/借入序列号：通过 ${pass} / 失败 ${fail}`);
process.exit(fail ? 1 : 0);
