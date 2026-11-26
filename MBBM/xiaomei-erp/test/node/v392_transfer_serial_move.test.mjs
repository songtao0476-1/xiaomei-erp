// v3.92 调拨序列号随货换仓：真实接口 + 缺口容忍 + 静态契约
// 运行： node test/node/v392_transfer_serial_move.test.mjs
//
// 修的真缺陷：`confirmTransfer` 原来只动 inventory，**完全不碰序列号** ——
// 追踪件调拨后 `warehouse_id` 还挂在源仓：目标仓扫码查不到货、源仓却还能"捞出"已搬走的件，
// 更糟的是销售出库时 `checkSaleSerials` 会判「串仓」把正常单子拦掉。
// 本用例钉死：随货迁仓 / 状态不变 / 记 transfer 流水 / 缺口如实回告不阻断 / 非追踪件零影响。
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
const TR_JS = read('../../weapp/pages/transfers/transfers.js');

console.log('\n--- 1) 静态契约：确认链路真的挂了换仓 ---');
t('store 定义 moveSerialsWarehouse / moveSerialsForTransfer', STORE.includes('export async function moveSerialsWarehouse')
  && STORE.includes('export async function moveSerialsForTransfer'));
t('confirmTransfer 调用了 moveSerialsForTransfer', /const ser = await moveSerialsForTransfer\(db, owner, o, items/.test(STORE));
t('走独立换仓而非 serialTransit（instock→instock 会被状态机判非法）', /export async function moveSerialsWarehouse[\s\S]{0,1200}?SET warehouse_id=\?/.test(STORE));
t('调拨确认路由透出 serials/warnings', IDX.includes('warnings: r.warnings || null, serials: r.serials || null'));
t('小程序调拨回执读 serials.moved 并提示告警', TR_JS.includes('ser.moved') && TR_JS.includes('serials'));
const mutated = STORE.replace('const ser = await moveSerialsForTransfer(db, owner, o, items, \'\');', '');
t('🔴 变异自测：抽掉随货换仓会被本用例捕获', !/const ser = await moveSerialsForTransfer\(db, owner, o, items/.test(mutated));

console.log('\n--- 2) 真实接口：调拨追踪件 ---');
const O = 92, db = makeD1(); applyFullSchema(db);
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
const uid = await S.createUser(db, { email: 'v392tr@mbbm.asia', name: '调拨换仓', biz_name: '', pass_hash: 'x' });
db.prepare('INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,created_at) VALUES(?,?,?,?,?,?,?)')
  .bind(O, '调拨机械', 'company', uid, 'opened', Date.now(), Date.now()).run();
db.prepare('INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(?,?,?,?)')
  .bind(O, uid, 'owner', Date.now()).run();
const TOKEN = await S.createSession(db, uid, O);
const call = (m, p, b) => api(m, p, b, TOKEN);
const WH1 = await S.createWarehouse(db, O, '一号仓', '');
const WH2 = await S.createWarehouse(db, O, '二号仓', '');
const trk = await S.createProduct(db, O, { name: '整机-装载机', unit: '台', sku: 'V392-WL', sale_price: 200000, cost_price: 150000, serial_tracked: 1 });
const plain = await S.createProduct(db, O, { name: '机油', unit: '桶', sku: 'V392-OIL', sale_price: 300, cost_price: 200 });
// 库存 3 台，但只登记 2 个序列号 → 用来验证「缺口如实回告」
db.prepare('INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)').bind(O, trk, WH1, 3).run();
db.prepare('INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)').bind(O, plain, WH1, 10).run();
let r = await call('POST', '/api/serials', { product_id: trk, warehouse_id: WH1, warranty_months: 12, snList: ['V392WL001', 'V392WL002'] });
t('准备：登记 2 件在库', r.status === 200 && r.data?.created === 2, JSON.stringify(r.data));

// 1) 调拨 2 台（件数与登记数一致）
r = await call('POST', '/api/transfers', { from_wh: WH1, to_wh: WH2, items: [{ product_id: trk, qty: 2 }, { product_id: plain, qty: 3 }] });
const tid = r.data?.id;
t('调拨单创建 200', r.status === 200 && tid, JSON.stringify(r.data));
r = await call('POST', `/api/transfers/${tid}/confirm`, {});
t('确认 200 且回执 moved=2', r.status === 200 && r.data?.ok === true && r.data?.serials?.moved === 2, JSON.stringify(r.data));
t('无缺口告警（件数配平）', !r.data?.serials?.shortage, JSON.stringify(r.data?.serials));

r = await call('GET', '/api/serials/trace?sn=' + encodeURIComponent('V392WL001'));
const s1 = r.data?.serial;
t('件已换仓：warehouse_id = 目标仓', Number(s1?.warehouse_id) === Number(WH2), JSON.stringify({ wh: s1?.warehouse_id }));
t('状态不变：仍为在库（调拨不是出库）', s1?.status === 'instock', JSON.stringify(s1?.status));
t('时间线记了 transfer 流水', (r.data?.events || []).some((e) => e.etype === 'transfer'), JSON.stringify((r.data?.events || []).map((e) => e.etype)));

r = await call('GET', `/api/serials/available?product_id=${trk}&warehouse_id=${WH2}&limit=50`);
const avail2 = (r.data?.rows || []).map((x) => x.sn).sort();
t('目标仓可售件能查到这 2 台', r.status === 200 && avail2.join(',') === 'V392WL001,V392WL002', JSON.stringify(avail2));
r = await call('GET', `/api/serials/available?product_id=${trk}&warehouse_id=${WH1}&limit=50`);
t('🔴 源仓不再「捞出」已搬走的件', r.status === 200 && (r.data?.rows || []).length === 0, JSON.stringify((r.data?.rows || []).map((x) => x.sn)));

// 2) 库存还剩 1 台但已无在库件登记 → 迁移 0、缺口 1、单据照过
r = await call('POST', '/api/transfers', { from_wh: WH1, to_wh: WH2, items: [{ product_id: trk, qty: 1 }] });
const tid2 = r.data?.id;
r = await call('POST', `/api/transfers/${tid2}/confirm`, {});
t('缺口：moved=0 / shortage=1', r.status === 200 && r.data?.serials?.moved === 0 && r.data?.serials?.shortage === 1, JSON.stringify(r.data?.serials));
t('🔴 缺口不阻断单据，但如实告警', r.status === 200 && r.data?.ok === true
  && Array.isArray(r.data?.warnings) && r.data.warnings.some((w) => String(w).includes('未登记序列号')), JSON.stringify(r.data?.warnings));

// 3) 库存终态：WH1 0，WH2 3；普通商品 7/3
const inv = (w, pid) => db.raw.prepare('SELECT qty FROM inventory WHERE owner=? AND product_id=? AND warehouse_id=?').get(O, pid, w)?.qty;
t('库存终态自洽（追踪件 WH1=0 / WH2=3）', Number(inv(WH1, trk)) === 0 && Number(inv(WH2, trk)) === 3, JSON.stringify({ a: inv(WH1, trk), b: inv(WH2, trk) }));
t('普通件调拨不受影响（WH1=7 / WH2=3）', Number(inv(WH1, plain)) === 7 && Number(inv(WH2, plain)) === 3, JSON.stringify({ a: inv(WH1, plain), b: inv(WH2, plain) }));

console.log('\n--- 门禁 ---');
t('全程无 5xx / 未捕获异常', serverErrors.length === 0, JSON.stringify(serverErrors.slice(0, 4)));

console.log(`\nv3.92 调拨序列号随货换仓：通过 ${pass} / 失败 ${fail}`);
if (fail) process.exit(1);
