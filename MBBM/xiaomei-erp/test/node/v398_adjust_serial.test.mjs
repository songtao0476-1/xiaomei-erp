// v3.98 库存调整序列号联动：调减指定件离库（lost/scrap/returned）、调增指定件找回
// 运行： node test/node/v398_adjust_serial.test.mjs
//
// 修的真缺陷：/api/inventory/adjust 只改 inventory.qty，整机件状态一概不动 ——
// 调减 2 台后账上少了、件仍挂「在库」⇒ 丢掉/报废的机器照样能被销售选中，卖第二遍。
// 与 v3.97 盘点不同的是**不自动认领**：一次手滑的 -1 就会把真在库的机器置成盘亏，
// 必须由人显式选件；没选只提醒、不动件（不阻断调账）。
// 本用例钉死：
//   ① 调减必须先在改库存**之前**校验（不合法 400 且库存与件一分不动）
//   ② 选定件 → 库存与件同时变，写 serial_events(lost/scrap/return)
//   ③ 未选件 → 只调账，件不动，但响应里必须带 warnings（不能静默）
//   ④ 调增只能从 lost / returned 找回；scrap 不可逆（状态机本就不允许）
//   ⑤ 非追踪件传 serial_nos 要明确报错，不能沉默忽略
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
const ANDROID_INV = read('../../android/app/src/main/java/com/xiaomei/erp/ScreenInventory.java');
const ANDROID_API = read('../../android/app/src/main/java/com/xiaomei/erp/Api.java');

console.log('\n--- 1) 静态契约：先校验 → 再改库存 → 再跃迁 ---');
const planIdx = IDX.indexOf('const sp = await planAdjustSerials(db, wsid, {');
const adjustIdx = IDX.indexOf('const adj = await adjustInventory(db, wsid, +b.product_id', planIdx);
const commitIdx = IDX.indexOf('serials = await commitAdjustSerials(db, wsid, sp.plan', planIdx);
t('路由顺序：plan（纯读校验）→ adjustInventory（改账）→ commit（跃迁）',
  planIdx > 0 && adjustIdx > planIdx && commitIdx > adjustIdx, JSON.stringify({ planIdx, adjustIdx, commitIdx }));
t('plan 出错直接 400（不写任何账）', /if \(sp\.error\) \{/.test(IDX) && /return fail\(msg \|\| sp\.error, 400\)/.test(IDX));
t('件类错误翻成中文（含调增来源不对）', /serial_qty_mismatch: `选件数量与变动量不符/.test(IDX) && /serial_not_source:/.test(IDX));
t('非追踪件传件要明确报错（不沉默忽略）', /serial_not_tracked: '该商品未启用序列号管理/.test(IDX));
t('响应透出 warnings 与 serials（不吞提示）', /if \(warnings\.length\) out\.warnings = warnings;/.test(IDX) && /if \(serials\) out\.serials = serials;/.test(IDX));
t('调减目标状态白名单 lost/scrap/returned', /const ADJ_OUT_STATUS = \['lost', 'scrap', 'returned'\]/.test(STORE));
t('调增来源白名单 lost/returned（scrap 不可逆，不列）', /const ADJ_IN_FROM = \['lost', 'returned'\]/.test(STORE));
const ADJ_FN = STORE.slice(STORE.indexOf('export async function planAdjustSerials'), STORE.indexOf('export async function planStockTakeSerials'));
t('🔴 不自动认领：未选件走 warnings 分支而不是按候选数硬认',
  /if \(!list\.length\) \{[\s\S]{0,900}?warnings\.push\(isLoss/.test(ADJ_FN)
  && !/cands\.length === want/.test(ADJ_FN));
t('Web 有整机件区块 + 选件弹层 + 层级 200',
  /id="a_sn_box"/.test(WEB) && /box\.id='adjSnMask'/.test(WEB) && /z-index:200/.test(WEB));
t('Web 选满才允许确定 + 保存前校验件数与变动量一致',
  /_adjSn\.sel\.size!==need/.test(WEB) && /与变动量 \$\{Math\.abs\(q\)\} 件不符/.test(WEB));
t('安卓端读 warnings 并提示（不吞「件未回写」）',
  // v3.102：原写法只读 warnings[0]，忽略 serials.warnings 与结构化码；统一改走 Api.receiptWarn。
  // 断言按「行为」写，不按旧实现的字面写，避免版本升级又变假红。
  /Api\.receiptWarn\(resp\)/.test(ANDROID_INV)
  && /h\.toast\(warn != null \? warn : "库存已调整"\)/.test(ANDROID_INV)
  && /public static String receiptWarn\(JSONObject r\)/.test(ANDROID_API)
  && /collectWarn\(r\.optJSONArray\("warnings"\)/.test(ANDROID_API));

console.log('\n--- 2) 真实接口：调减 / 调增 / 拒绝 ---');
const O = 98, db = makeD1(); applyFullSchema(db);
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
const uid = await S.createUser(db, { email: 'v398rt@mbbm.asia', name: '调整件', biz_name: '', pass_hash: 'x' });
db.prepare('INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,created_at) VALUES(?,?,?,?,?,?,?)')
  .bind(O, '调整机械', 'company', uid, 'opened', Date.now(), Date.now()).run();
db.prepare('INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(?,?,?,?)')
  .bind(O, uid, 'owner', Date.now()).run();
const TOKEN = await S.createSession(db, uid, O);
const call = (m, p, b) => api(m, p, b, TOKEN);
const WH = await S.createWarehouse(db, O, '整机仓', '');
const WH2 = await S.createWarehouse(db, O, '别的仓', '');
const trk = await S.createProduct(db, O, { name: '整机-挖掘机', unit: '台', sku: 'V398-WJ', sale_price: 600000, cost_price: 480000, serial_tracked: 1 });
const plain = await S.createProduct(db, O, { name: '螺栓', unit: '个', sku: 'V398-LS', sale_price: 2, cost_price: 1 });
db.prepare('INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)').bind(O, trk, WH, 10).run();
db.prepare('INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)').bind(O, plain, WH, 100).run();
const invQ = (pid, w) => Number(db.raw.prepare('SELECT qty FROM inventory WHERE owner=? AND product_id=? AND warehouse_id=?').get(O, pid, w)?.qty || 0);
const statusOf = (sn) => db.raw.prepare('SELECT status, warehouse_id FROM product_serials WHERE owner=? AND sn=?').get(O, sn);
const evCount = (sn, etype) => Number(db.raw.prepare('SELECT COUNT(*) AS n FROM serial_events e JOIN product_serials s ON s.id=e.serial_id WHERE s.owner=? AND s.sn=? AND e.etype=?').get(O, sn, etype)?.n || 0);

const SNS = ['V398-01', 'V398-02', 'V398-03', 'V398-04', 'V398-05'];
let r = await call('POST', '/api/serials', { product_id: trk, warehouse_id: WH, warranty_months: 12, snList: SNS });
t('准备：5 台登记在库', r.status === 200 && r.data?.created === 5, JSON.stringify(r.data));

// 2.1 调减数量与选件不符 → 400，库存与件都不动
let q0 = invQ(trk, WH);
r = await call('POST', '/api/inventory/adjust', { product_id: trk, warehouse_id: WH, delta: -2, note: '丢了两台', serial_nos: ['V398-01'] });
t('🔴 选 1 件却调减 2 台 → 400（不猜、不凑）', r.status === 400 && /数量与变动量不符/.test(String(r.data?.error)), JSON.stringify(r.data));
t('🔴 被拒后库存未动', invQ(trk, WH) === q0, `实际 ${invQ(trk, WH)}`);
t('🔴 被拒后件仍在库', statusOf('V398-01')?.status === 'instock', JSON.stringify(statusOf('V398-01')));

// 2.2 非追踪件传件 → 明确报错
r = await call('POST', '/api/inventory/adjust', { product_id: plain, warehouse_id: WH, delta: -5, serial_nos: ['ANY-1'] });
t('非追踪件传整机件 → 400 明确报错', r.status === 400 && /未启用序列号管理/.test(String(r.data?.error)), JSON.stringify(r.data));

// 2.3 串仓拦截
r = await call('POST', '/api/inventory/adjust', { product_id: trk, warehouse_id: WH2, delta: -1, serial_nos: ['V398-02'] });
t('🔴 件在别的仓 → 400 串仓拦截', r.status === 400 && /别的仓库/.test(String(r.data?.error)), JSON.stringify(r.data));
t('串仓被拒后件状态未变', statusOf('V398-02')?.status === 'instock');

// 2.4 正常调减 2 台 → 库存 -2，件置 lost，写流水
r = await call('POST', '/api/inventory/adjust', {
  product_id: trk, warehouse_id: WH, delta: -2, note: '丢了两台', serial_nos: ['V398-01', 'V398-02'],
});
t('调减 2 台 + 选件 → 200', r.status === 200 && r.data?.serials?.done === 2, JSON.stringify(r.data));
t('库存 -2', invQ(trk, WH) === q0 - 2, `实际 ${invQ(trk, WH)}`);
t('两件置 lost', statusOf('V398-01')?.status === 'lost' && statusOf('V398-02')?.status === 'lost',
  JSON.stringify([statusOf('V398-01')?.status, statusOf('V398-02')?.status]));
t('写 serial_events(lost) 各 1 条', evCount('V398-01', 'lost') === 1 && evCount('V398-02', 'lost') === 1,
  `${evCount('V398-01', 'lost')}/${evCount('V398-02', 'lost')}`);
t('件仍记在原仓（不是甩成空仓）', Number(statusOf('V398-01')?.warehouse_id) === Number(WH));

// 2.5 调减 1 台不选件 → 只调账，件不动，但必须提醒
q0 = invQ(trk, WH);
r = await call('POST', '/api/inventory/adjust', { product_id: trk, warehouse_id: WH, delta: -1, note: '账错了' });
t('不选件调减 → 200 且带 warnings（不静默）', r.status === 200 && Array.isArray(r.data?.warnings) && r.data.warnings.length > 0,
  JSON.stringify(r.data));
t('不选件调减：库存照减', invQ(trk, WH) === q0 - 1, `实际 ${invQ(trk, WH)}`);
t('🔴 不选件调减：件状态一律不动（绝不替人认领）',
  ['V398-03', 'V398-04', 'V398-05'].every(sn => statusOf(sn)?.status === 'instock'),
  JSON.stringify(['V398-03', 'V398-04', 'V398-05'].map(sn => statusOf(sn)?.status)));

// 2.6 调增：从 lost 找回
q0 = invQ(trk, WH);
r = await call('POST', '/api/inventory/adjust', {
  product_id: trk, warehouse_id: WH, delta: 1, note: '找回一台', serial_nos: ['V398-01'],
});
t('调增 1 台 + 指定 lost 件 → 200', r.status === 200 && r.data?.serials?.done === 1, JSON.stringify(r.data));
t('库存 +1', invQ(trk, WH) === q0 + 1, `实际 ${invQ(trk, WH)}`);
t('找回的件回在库', statusOf('V398-01')?.status === 'instock', JSON.stringify(statusOf('V398-01')));

// 2.7 调增来源必须是 lost/returned：拿在库件冒充找回 → 400
r = await call('POST', '/api/inventory/adjust', {
  product_id: trk, warehouse_id: WH, delta: 1, serial_nos: ['V398-03'],
});
t('🔴 调增却选了在库件 → 400（来源不对）', r.status === 400 && /无法调增找回/.test(String(r.data?.error)), JSON.stringify(r.data));
t('被拒后库存未动', invQ(trk, WH) === q0 + 1);

// 2.8 scrap 不可逆：报废件不能当调增来源
const scrapSn = 'V398-03';
r = await call('POST', '/api/serials/transit', { sn: scrapSn, to: 'scrap', etype: 'scrap', note: '报废' });
t('准备：把一件置报废', r.status === 200, JSON.stringify(r.data));
r = await call('POST', '/api/inventory/adjust', {
  product_id: trk, warehouse_id: WH, delta: 1, serial_nos: [scrapSn], serial_from: 'scrap',
});
t('🔴 报废件不能当调增来源（scrap 不可逆）', r.status === 400, JSON.stringify(r.data));

// 2.9 调减目标状态可指定为 scrap（报废处置，不是丢失）
r = await call('POST', '/api/inventory/adjust', {
  product_id: trk, warehouse_id: WH, delta: -1, note: '报废一台', serial_nos: ['V398-04'], serial_to: 'scrap',
});
t('调减指定 scrap → 200', r.status === 200 && r.data?.serials?.done === 1, JSON.stringify(r.data));
t('件置 scrap（不是 lost）', statusOf('V398-04')?.status === 'scrap', JSON.stringify(statusOf('V398-04')));

// 2.10 不存在的件 / 不属于该商品
r = await call('POST', '/api/inventory/adjust', { product_id: trk, warehouse_id: WH, delta: -1, serial_nos: ['NOPE-X'] });
t('未登记的序列号 → 400 中文提示', r.status === 400 && /未登记/.test(String(r.data?.error)), JSON.stringify(r.data));

// 2.11 盘亏件不可销售（checkSaleSerials 只认 instock；开单是草稿，确认才校验件）
r = await call('POST', '/api/sales', {
  customer_id: null, warehouse_id: WH, items: [{ product_id: trk, qty: 1, price: 600000, serial_nos: ['V398-02'] }],
});
const saleId = r.data?.id;
r = await call('POST', '/api/sales/' + saleId + '/confirm', {});
t('🔴 盘亏件确认出库被拦（不给已经丢的货再卖一遍）',
  r.status >= 400 && !!r.data?.error, JSON.stringify(r.data));

console.log('\n--- 3) 收尾 ---');
t('全程无 5xx / 未抛异常', serverErrors.length === 0, serverErrors.join(' | '));
console.log(`\n通过 ${pass} / 失败 ${fail}`);
process.exit(fail ? 1 : 0);
