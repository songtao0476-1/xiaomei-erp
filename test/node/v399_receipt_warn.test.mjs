// v3.99 确认类回执体检：后端算好的 warnings 必须能被每一端看见
// 运行： node test/node/v399_receipt_warn.test.mjs
//
// 修的真缺陷（横切）：后端在确认类接口里认真算了一堆「不阻断单据但必须让人知道」的提示
//   —— 件未回写、件未随货迁仓、退货候选有歧义、借出件是系统代选……
// 而端上过去普遍 `postNoBody(...)` 把回执整包丢掉，界面只显示「已确认 / 已入库」。
// 后果是账做了、件没动，用户以为都处理好了，那台机器还能被卖第二次。
// v3.98 修安卓库存调整时就是这个坑；本版把四端**所有确认点**统一接上回执体检。
//
// 本用例钉死：
//   ① 四端各有统一的 receiptWarn 实现（不是各页各写一份拼装逻辑）
//   ② Web / 小程序 / 安卓 的确认点都真的调用它（抽掉任意一处必须报红）
//   ③ 后端确实会回 warnings（真实 fetch：退货候选有歧义 → serials.warnings）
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
const WEB = read('../../web/index.html');
const WX_UTIL = read('../../weapp/utils/util.js');
const WX_ORDER = read('../../weapp/pages/order/order.js');
const WX_PUR = read('../../weapp/pages/purchase/purchase.js');
const AD = '../../android/app/src/main/java/com/xiaomei/erp/';
const A_API = read(AD + 'Api.java');
const A_ORDER = read(AD + 'ScreenOrder.java');
const A_PUR = read(AD + 'ScreenPurchase.java');
const A_RET = read(AD + 'ScreenReturns.java');
const A_INV = read(AD + 'ScreenInventory.java');
const A_AI = read(AD + 'ScreenAiOrder.java');

console.log('\n--- 1) 四端统一实现（不各页各写一份） ---');
t('Web 有 receiptWarn', /function receiptWarn\(r\)\{/.test(WEB));
t('小程序 util.js 有 receiptWarn 且导出', /function receiptWarn\(r\)/.test(WX_UTIL)
  && /module\.exports\s*=\s*\{[^}]*receiptWarn/.test(WX_UTIL));
t('安卓 Api 有 receiptWarn（public static）', /public static String receiptWarn\(JSONObject r\)/.test(A_API));
t('三端都兼容结构化告警码（serial_auto_picked 等）',
  /serial_auto_picked/.test(WEB) && /serial_auto_picked/.test(WX_UTIL) && /serial_auto_picked/.test(A_API));
t('三端都读 serials.shortage / serials.warnings（嵌套位置）',
  /ser\.shortage|seruals\.shortage/.test(WX_UTIL) && /optInt\("shortage"/.test(A_API)
  && /ser\.shortage/.test(WEB));

console.log('\n--- 2) 确认点必须真的调用（否则等于没接） ---');
t('Web 调拨确认带 receiptWarn', /post\('\/api\/transfers\/'\+id\+'\/confirm'\)[^\n]*receiptWarn|const r=await post\('\/api\/transfers\/'\+id\+'\/confirm'\);const w=receiptWarn\(r\)/.test(WEB));
t('Web 退货确认（列表直达）带 receiptWarn', /const r=await post\('\/api\/returns\/'\+id\+'\/confirm'\);const w=receiptWarn\(r\)/.test(WEB));
t('Web 进货退货确认带 receiptWarn', /const r=await post\('\/api\/purchase-returns\/'\+id\+'\/confirm'\);const w=receiptWarn\(r\)/.test(WEB));
t('Web 销售/采购确认带 receiptWarn', /const cw=receiptWarn\(r\)/.test(WEB));
t('小程序销售页读 confirm 回执并提示', /let cf = null;[\s\S]{0,900}?receiptWarn\(cf\)/.test(WX_ORDER));
t('小程序采购页把告警拼进成功提示', /const warn = receiptWarn\(r && r\.confirm\)/.test(WX_PUR));
t('安卓销售开单：回执告警进成功弹层', /Api\.receiptWarn\(Api\.postNoBody\(h, "\/api\/sales\/" \+ sid \+ "\/confirm"\)\)/.test(A_ORDER)
  && /showSubmitSuccess\(sid, warn\)/.test(A_ORDER) && /final String warn\)/.test(A_ORDER));
t('安卓采购确认带 receiptWarn', /Api\.receiptWarn\(Api\.postNoBody\(h, "\/api\/purchases\/" \+ id \+ "\/" \+ a\)\)/.test(A_PUR));
t('安卓退货确认带 receiptWarn', /Api\.receiptWarn\(Api\.postNoBody\(h, url\)\)/.test(A_RET));
t('安卓调拨确认带 receiptWarn', /Api\.receiptWarn\(Api\.postNoBody\(h, "\/api\/transfers\/" \+ id \+ "\/" \+ act\)\)/.test(A_INV));
t('安卓盘点过账带 receiptWarn', /Api\.receiptWarn\(Api\.post\(h, "\/api\/stocktakes\/" \+ id \+ "\/" \+ act, b\)\)/.test(A_INV));
t('安卓 AI 开单确认带 receiptWarn', /Api\.receiptWarn\(pur/.test(A_AI));
t('🔴 变异自测：抽掉安卓退货那处 receiptWarn 会被捕获',
  !/Api\.receiptWarn\(Api\.postNoBody\(h, url\)\)/.test(A_RET.replace('Api.receiptWarn(Api.postNoBody(h, url))', 'Api.postNoBody(h, url)')));
t('🔴 变异自测：抽掉小程序采购那处会被捕获',
  !/const warn = receiptWarn\(r && r\.confirm\)/.test(WX_PUR.replace('const warn = receiptWarn(r && r.confirm);', '')));

console.log('\n--- 3) 后端确实会回 warnings（真实 fetch） ---');
const O = 99, db = makeD1(); applyFullSchema(db);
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
const uid = await S.createUser(db, { email: 'v399rt@mbbm.asia', name: '回执', biz_name: '', pass_hash: 'x' });
db.prepare('INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,created_at) VALUES(?,?,?,?,?,?,?)')
  .bind(O, '回执机械', 'company', uid, 'opened', Date.now(), Date.now()).run();
db.prepare('INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(?,?,?,?)')
  .bind(O, uid, 'owner', Date.now()).run();
const TOKEN = await S.createSession(db, uid, O);
const call = (m, p, b) => api(m, p, b, TOKEN);
const WH1 = await S.createWarehouse(db, O, '发货仓', '');
const WH2 = await S.createWarehouse(db, O, '退回仓', '');
db.prepare('INSERT INTO customers(owner,name) VALUES(?,?)').bind(O, '甲客户').run();
const CUS = db.raw.prepare('SELECT id FROM customers WHERE owner=? ORDER BY id DESC LIMIT 1').get(O).id;
const trk = await S.createProduct(db, O, { name: '整机-装载机', unit: '台', sku: 'V399-ZZ', sale_price: 300000, cost_price: 240000, serial_tracked: 1 });
db.prepare('INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)').bind(O, trk, WH1, 3).run();
db.prepare('INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)').bind(O, trk, WH2, 0).run();

let r = await call('POST', '/api/serials', { product_id: trk, warehouse_id: WH1, warranty_months: 12, snList: ['V399A', 'V399B', 'V399C'] });
t('准备：3 台登记在库', r.status === 200 && r.data?.created === 3, JSON.stringify(r.data));
r = await call('POST', '/api/sales', { warehouse_id: WH1, customer_id: CUS, items: [{ product_id: trk, qty: 3, price: 300000, serial_nos: ['V399A', 'V399B', 'V399C'] }] });
r = await call('POST', `/api/sales/${r.data?.id}/confirm`, {});
t('准备：3 台已售出', r.status === 200 && r.data?.serials?.shipped === 3, JSON.stringify(r.data?.serials));

// 退 2 台但不指定件：客户名下有 3 件已售件 → 候选 3 ≠ 2 → 后端不猜，只告警
r = await call('POST', '/api/returns', { warehouse_id: WH2, customer_id: CUS, items: [{ product_id: trk, qty: 2, price: 300000 }] });
const rid = r.data?.id;
r = await call('POST', `/api/returns/${rid}/confirm`, {});
t('退货确认 200（告警不阻断单据）', r.status === 200, JSON.stringify(r.data));
const warns = (r.data?.serials?.warnings) || [];
t('🔴 后端确实回了 warnings（歧义不猜件）', Array.isArray(warns) && warns.length > 0, JSON.stringify(r.data?.serials));
t('🔴 告警文案指明「未指定序列号 / 无法唯一认定」',
  warns.some((w) => String(w).includes('未指定序列号')), JSON.stringify(warns));
t('路由把 serials 原样透出（端上才有东西可读）',
  r.data?.serials && typeof r.data.serials === 'object', JSON.stringify(Object.keys(r.data || {})));

console.log('\n--- 4) 收尾 ---');
t('全程无 5xx / 未抛异常', serverErrors.length === 0, serverErrors.join(' | '));
console.log(`\n通过 ${pass} / 失败 ${fail}`);
process.exit(fail ? 1 : 0);
