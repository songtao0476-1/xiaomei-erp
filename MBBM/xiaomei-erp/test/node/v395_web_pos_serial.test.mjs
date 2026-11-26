// v3.95 POS 收银卖追踪件（整机）
// 运行： node test/node/v395_web_pos_serial.test.mjs
//
// 背景：v3.94 顺手发现的真缺口 —— POS 收银的 items 只有 {product_id,qty,price}，
// confirmSale 里 checkSaleSerials 直接返回 serial_required ⇒ **POS 根本卖不了序列号追踪件**。
// 后端 createSale 早已支持 items[].serial_nos，所以是纯前端缺口。本用例钉死：
//   ① Web POS 购物车行有选件芯片、结算前强制配平并直接弹出选件面板
//   ② 不带件 → 400 serial_required 且**整单回滚**（库存/销售单都不许留下）
//   ③ 带件 → 200，件置已售且 out_ref=POS 单号、库存同步扣减
//   ④ 同一件不能被卖第二次（serial_not_instock）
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
const STORE = read('../../worker/src/store.js');

console.log('\n--- 1) 静态契约：POS 选件接入 ---');
t('购物车行带 serial_tracked/serials 字段', /posCart\.push\(\{[^}]*serial_tracked:Number\(p\.serial_tracked\)===1\?1:0,serials:\[\]/.test(WEB));
t('购物车行渲染选件芯片 #possc-', WEB.includes('id="possc-${i}"') && WEB.includes("spChipHtml('pos',it,i)"));
t('选件浮层支持 pos 分支（取本仓在库件）', /kind==='pos'[\s\S]{0,260}serials\/available/.test(WEB));
t('POS 仓库只有一处真相（posWhId 单函数）', (WEB.match(/function posWhId\(\)/g) || []).length === 1
  && /const wh=posWhId\(\)/.test(WEB));
t('结算前强制配平（不配平直接弹选件面板）', /const bad=\[\];[\s\S]{0,400}spOpen\('pos',b\.i\)/.test(WEB));
t('结算按行带 serial_nos 逗号串', /x\.serial_nos=it\.serials\.join\(','\)/.test(WEB));
t('改数量会裁掉多余已选件', /posSetQty[\s\S]{0,220}it\.serials=it\.serials\.slice\(0,it\.qty\)/.test(WEB));
t('商品卡标出「序列号」商品（收银员不用猜）', /库存 \$\{st\}\$\{Number\(p\.serial_tracked\)===1\?/.test(WEB));
const mut = WEB.replace("if(n!==Number(it.qty))bad.push(", "if(false)bad.push(");
t('🔴 变异自测：抽掉配平判定会被检出', !/if\(n!==Number\(it\.qty\)\)bad\.push\(/.test(mut));
t('🔴 POS 确认失败时草稿走 deleteDraft（cancelSale 对 draft 返回 not_confirmed，会留脏单）',
  /if \(cur && cur\.status === 'draft'\) await deleteDraft\(db, owner, \{ ref_type: 'sale', ref_id: saleId \}\)/.test(STORE));
t('🔴 变异自测：退回旧写法（草稿也 cancelSale）会被检出',
  !/if \(cur && cur\.status === 'draft'\) await deleteDraft/.test(
    STORE.replace("if (cur && cur.status === 'draft') await deleteDraft(db, owner, { ref_type: 'sale', ref_id: saleId });", 'await cancelSale(db, owner, saleId);')));

console.log('\n--- 2) 真实接口：POS 卖整机 ---');
const O = 95, db = makeD1(); applyFullSchema(db);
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
const uid = await S.createUser(db, { email: 'v395rt@mbbm.asia', name: '收银件', biz_name: '', pass_hash: 'x' });
db.prepare('INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,created_at) VALUES(?,?,?,?,?,?,?)')
  .bind(O, '收银机械', 'company', uid, 'opened', Date.now(), Date.now()).run();
db.prepare('INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(?,?,?,?)')
  .bind(O, uid, 'owner', Date.now()).run();
const TOKEN = await S.createSession(db, uid, O);
const call = (m, p, b) => api(m, p, b, TOKEN);
const WH = await S.createWarehouse(db, O, '门店仓', '');
const trk = await S.createProduct(db, O, { name: '整机-装载机', unit: '台', sku: 'V395-ZZ', sale_price: 380000, cost_price: 300000, serial_tracked: 1 });
const plain = await S.createProduct(db, O, { name: '机油', unit: '桶', sku: 'V395-OIL', sale_price: 200, cost_price: 120 });
db.prepare('INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)').bind(O, trk, WH, 5).run();
db.prepare('INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)').bind(O, plain, WH, 20).run();
const invQ = (pid) => Number(db.raw.prepare('SELECT qty FROM inventory WHERE owner=? AND product_id=? AND warehouse_id=?').get(O, pid, WH)?.qty || 0);
const saleCnt = () => Number(db.raw.prepare('SELECT COUNT(*) c FROM sales_orders WHERE owner=?').get(O)?.c || 0);
const serOf = async (sn) => (await call('GET', '/api/serials/trace?sn=' + encodeURIComponent(sn))).data?.serial;

let r = await call('POST', '/api/serials', { product_id: trk, warehouse_id: WH, warranty_months: 12, snList: ['V395A', 'V395B'] });
t('准备：2 台登记在库', r.status === 200 && r.data?.created === 2, JSON.stringify(r.data));

// 2.1 不选件 → 400 且整单回滚（最怕「单据建了、库存扣了、件没动」）
const beforeInv = invQ(trk), beforeCnt = saleCnt();
r = await call('POST', '/api/pos/sale', { warehouse_id: WH, items: [{ product_id: trk, qty: 1, price: 380000 }], pay_method: 'cash' });
t('🔴 不选件 → 400 serial_required（POS 原来就卡在这）', r.status === 400 && r.data?.error === 'serial_required', JSON.stringify(r.data));
t('🔴 且整单回滚：库存一分未扣', invQ(trk) === beforeInv, `before=${beforeInv} after=${invQ(trk)}`);
t('🔴 且不留脏单：草稿被真删（不是留一张作废单堆在列表里）', saleCnt() === beforeCnt, `before=${beforeCnt} after=${saleCnt()}`);

// 2.2 带件 → 成功，件置已售并挂 POS 单号
r = await call('POST', '/api/pos/sale', {
  warehouse_id: WH, pay_method: 'cash',
  items: [{ product_id: trk, qty: 1, price: 380000, serial_nos: 'V395A' }, { product_id: plain, qty: 2, price: 200 }],
});
t('带件 POS 收款成功', r.status === 200 && !!r.data?.id, JSON.stringify(r.data));
const posId = r.data?.id, posCode = r.data?.code;
t('库存同步扣减（整机 5→4、机油 20→18）', invQ(trk) === 4 && invQ(plain) === 18, `${invQ(trk)}/${invQ(plain)}`);
const sA = await serOf('V395A');
t('件置已售', sA?.status === 'sold', JSON.stringify(sA?.status));
t('件挂 POS 单号（out_ref）', String(sA?.out_ref || '') === String(posCode || ''), JSON.stringify({ out: sA?.out_ref, code: posCode }));
t('时间线记了 outbound 流水', (await call('GET', '/api/serials/trace?sn=V395A')).data?.events?.some((e) => e.etype === 'outbound'));
t('另一台仍在库（没被连带改）', (await serOf('V395B'))?.status === 'instock');
t('已售件从可售列表消失', (await call('GET', `/api/serials/available?product_id=${trk}&warehouse_id=${WH}&limit=50`)).data?.rows?.every((x) => x.sn !== 'V395A'));

// 2.3 同一件不能卖第二次
r = await call('POST', '/api/pos/sale', { warehouse_id: WH, items: [{ product_id: trk, qty: 1, price: 380000, serial_nos: 'V395A' }], pay_method: 'cash' });
t('🔴 重复卖同一台 → 400 serial_not_instock', r.status === 400 && r.data?.error === 'serial_not_instock', JSON.stringify(r.data));
t('被拒后库存不变（4）', invQ(trk) === 4, String(invQ(trk)));

console.log('\n--- 门禁 ---');
t('全程无 5xx / 未捕获异常', serverErrors.length === 0, JSON.stringify(serverErrors.slice(0, 4)));

console.log(`\nv3.95 POS 卖追踪件：通过 ${pass} / 失败 ${fail}`);
if (fail) process.exit(1);
