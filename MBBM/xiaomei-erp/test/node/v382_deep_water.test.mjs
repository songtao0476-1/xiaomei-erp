// v3.82 深水区端到端回归（迁移 031~039 的分支路径）
// 运行： node test/node/v382_deep_water.test.mjs
//
// v3.81 已把 031~039 的**主路径**接进真实 worker.fetch 回归，本用例补主路径之外的分支：
//   A 032 POS 结算（券/积分/储值金额链）· 借入借出 · 多条码
//   B 034 智能配货状态机 · 客户专属价删除 · 促销匹配
//   C 037 回收站 purge / 草稿删除 / 模板删除
//   D 038 补货建议→转采购 · 成本 · 编号规则 · 打印模板/设置（KV 双编码）
//   E 039 目标拆解分配 · 报价比价 · 多月预测金额口径
//   F 035 商品启停 · 信用额度写入 · 超限拦截 · 账龄
//
// 本轮第一次跑就炸出并修复（全部写进下方断言，防止回归）：
//   · setPartyCreditLimit / agingBuckets 两个 store 函数漏 import → 3 个接口 ReferenceError
//     （v3.81 补过同批 8 个，仍漏 2 个；故加「import 完整性」静态护栏 + 变异自测）
//   · v3.74 商品启停整条链路不可用：updateProduct 白名单无 enabled、GET 不传筛选参数、
//     前端下拉画了却从不读值 → 停用按钮 / 筛选 / 写入三处一次补齐
//   · POS 零售当场交货却没写 shipped_at → 被 pickingCandidates 当「待配货」二次出库
//   · 草稿/模板/回收站删除失败仍回 HTTP 200 {error} → 前端「假绿」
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
const rowsOf = d => Array.isArray(d) ? d : (d?.rows || d?.list || []);
const read = rel => readFileSync(new URL('../../' + rel, import.meta.url), 'utf8');

const O = 77;
clearSqlDiagnostics();
const db = makeD1();
applyFullSchema(db);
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
    serverErrors.push(`${method} ${path} -> THROW ${String(e && e.message || e).slice(0, 160)}`);
    return { status: 599, data: { throw: String(e && e.message || e) } };
  }
}

const uid = await S.createUser(db, { email: 'v382@mbbm.asia', name: '深水回归', biz_name: '', pass_hash: 'x' });
db.prepare('INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,created_at) VALUES(?,?,?,?,?,?,?)')
  .bind(O, '深水机械', 'company', uid, 'opened', Date.now(), Date.now()).run();
db.prepare('INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(?,?,?,?)')
  .bind(O, uid, 'owner', Date.now()).run();
const TOKEN = await S.createSession(db, uid, O);
const call = (m, p, b) => api(m, p, b, TOKEN);

const wid = await S.createWarehouse(db, O, '总仓', '');
const wid2 = await S.createWarehouse(db, O, '分仓', '');
const p1 = await S.createProduct(db, O, { name: '液压滤芯', unit: '个', spec: 'HF-10', sku: 'HF-10', sale_price: 50, cost_price: 30 });
const p2 = await S.createProduct(db, O, { name: '轴承6204', unit: '件', sku: 'BR-6204', sale_price: 10, cost_price: 4 });
const cid = await S.createParty(db, 'customers', O, { name: '甲机械厂', phone: '13800000000' });
const sid = await S.createParty(db, 'suppliers', O, { name: '乙配件', phone: '13900000000' });
for (const [pid, q] of [[p1, 200], [p2, 200]]) {
  for (const w of [wid, wid2]) {
    await db.prepare('INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?) ON CONFLICT(owner,product_id,warehouse_id) DO UPDATE SET qty=qty+?')
      .bind(O, pid, w, q, q).run();
  }
}
const stock = pid => db.q('SELECT qty FROM inventory WHERE owner=? AND product_id=? AND warehouse_id=?', O, pid, wid)[0]?.qty;
let r;

console.log('\n--- 0) 安装路径 + import 完整性护栏 ---');
t('完整安装路径无「非幂等 SQL 错误」', sqlDiagnostics().length === 0, JSON.stringify(sqlDiagnostics().slice(0, 2)));
r = await api('GET', '/api/settings/system', undefined, '');
t('未登录访问业务接口 → 401', r.status === 401, JSON.stringify(r.data));

const IDX = read('worker/src/index.js');
const STORE = read('worker/src/store.js');
const HTML = read('web/index.html');
const storeExports = new Set([...STORE.matchAll(/export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g)].map(m => m[1]));
function missingImports(src) {
  const lines = src.split('\n');
  const head = lines.slice(0, 200).join('\n');   // 全量 import 块在 130 行内
  const miss = new Set();
  for (let i = 200; i < lines.length; i++) {
    for (const m of lines[i].matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\s*\(/g)) {
      const n = m[1];
      if (storeExports.has(n) && !(new RegExp('\\b' + n + '\\b')).test(head)) miss.add(n);
    }
  }
  return [...miss];
}
t('index.js 调用到的 store 函数全部已 import（防 v3.74/v3.81 漏 import 复发）',
  missingImports(IDX).length === 0, JSON.stringify(missingImports(IDX)));
t('护栏变异自测：人为删掉 import 名应被检出', (() => {
  const broken = IDX.replace('setPartyCreditLimit, agingBuckets,', '');
  return broken !== IDX && missingImports(broken).includes('setPartyCreditLimit');
})());

console.log('\n--- A) 032 会员 / POS 金额链 / 借入借出 / 多条码 ---');
r = await call('POST', '/api/members', { name: '王五', phone: '13600000000', level: '金卡' });
const mid = r.data?.id;
t('建会员返回有效 id', ok(r) && Number(mid) > 0, JSON.stringify(r.data));
r = await call('POST', '/api/members/recharge', { member_id: mid, amount: 300 });
t('储值 300 到账', ok(r) && Number(r.data?.balance) === 300, JSON.stringify(r.data));
r = await call('POST', '/api/members/adjust-points', { member_id: mid, change: 5000 });
t('积分 5000 到账', ok(r) && Number(r.data?.points) === 5000, JSON.stringify(r.data));
r = await call('POST', '/api/coupons', { member_id: mid, value: 20, threshold: 100 });
const cpid = r.data?.id;
t('发券（满 100 减 20）', ok(r) && Number(cpid) > 0, JSON.stringify(r.data));
r = await call('GET', '/api/products/by-code?code=HF-10');
t('按商品编码查询命中', ok(r) && Number(r.data?.product?.id) === p1, JSON.stringify(r.data).slice(0, 160));
r = await call('GET', '/api/products/by-code?code=NOT-EXIST');
t('不存在的编码不误命中', !r.data?.product, JSON.stringify(r.data).slice(0, 120));

const pos1 = await call('POST', '/api/pos/sale', { warehouse_id: wid, items: [{ product_id: p1, qty: 2, price: 50 }] });
t('POS 纯现金：小计/实收 100', ok(pos1) && Number(pos1.data?.subtotal) === 100 && Number(pos1.data?.payable) === 100, JSON.stringify(pos1.data));
t('POS 纯现金：积分按实收发放 100', Number(pos1.data?.points_earned) === 100, JSON.stringify(pos1.data));
const pos2 = await call('POST', '/api/pos/sale', {
  warehouse_id: wid, member_id: mid, coupon_id: cpid, points_use: 1000, balance_use: 30,
  items: [{ product_id: p1, qty: 2, price: 50 }, { product_id: p2, qty: 3, price: 10 }],
});
const d2 = pos2.data || {};
t('POS 组合支付：小计 130', ok(pos2) && Number(d2.subtotal) === 130, JSON.stringify(d2));
t('POS 组合支付：券 -20 / 积分 -10 / 储值 -30 / 实收 70',
  Number(d2.coupon_discount) === 20 && Number(d2.points_discount) === 10 &&
  Number(d2.balance_paid) === 30 && Number(d2.payable) === 70, JSON.stringify(d2));
t('POS 组合支付：折扣合计 30 且积分按实收 70 发放',
  Number(d2.discount_value) === 30 && Number(d2.points_earned) === 70, JSON.stringify(d2));
const mem = db.q('SELECT balance,points FROM members WHERE id=? AND owner=?', mid, O)[0];
t('会员余额回读 270（300-储值30）', Number(mem?.balance) === 270, JSON.stringify(mem));
t('会员积分回读 4070（5000-用1000+赚70）', Number(mem?.points) === 4070, JSON.stringify(mem));
t('券状态已核销 used', db.q('SELECT status FROM coupons WHERE id=?', cpid)[0]?.status === 'used');
r = await call('GET', `/api/pos/sale/${d2.id}/print`);
t('POS 打印数据可读且单据号一致', ok(r) && r.data?.code === d2.code, JSON.stringify(r.data).slice(0, 180));
r = await call('POST', `/api/coupons/${cpid}/void`);
t('已核销券重复作废被拒（不是静默二次核销）', r.status === 400 && r.data?.error === 'not_active', JSON.stringify(r.data));
const posShipped = db.q("SELECT COUNT(*) c FROM sales_orders WHERE owner=? AND id IN (?,?) AND shipped_at IS NOT NULL", O, pos1.data?.id, d2.id)[0].c;
t('🔴 POS 单确认后即标记已出库（否则会被配货单二次出库）', Number(posShipped) === 2, String(posShipped));

const p1Before = Number(stock(p1));
r = await call('POST', '/api/borrows', { kind: 'out', warehouse_id: wid, party_name: '张三', items: [{ product_id: p1, qty: 3 }] });
const boId = r.data?.id;
t('借出建单成功', ok(r) && Number(r.data?.total_qty) === 3, JSON.stringify(r.data));
t('借出即时扣减库存 3', Number(stock(p1)) === p1Before - 3, `${p1Before} -> ${stock(p1)}`);
r = await call('GET', '/api/borrows?kind=out');
t('借出列表带明细', ok(r) && rowsOf(r.data).length === 1 && rowsOf(r.data)[0].items?.length === 1, JSON.stringify(r.data).slice(0, 200));
r = await call('POST', `/api/borrows/${boId}/return`, { items: [{ product_id: p1, qty: 2 }] });
t('🔴 借出部分归还 2 件成功且单据保持 open', ok(r) && Number(r.data?.returned_qty) === 2 && r.data?.closed === false, JSON.stringify(r.data));
t('归还后库存回补 2', Number(stock(p1)) === p1Before - 1, `${p1Before} -> ${stock(p1)}`);
r = await call('DELETE', `/api/borrows/${boId}`);
t('已部分归还的单不允许作废（防库存冲销错乱）', r.status === 400 && r.data?.error === 'partially_returned', JSON.stringify(r.data));
const p2Before = Number(stock(p2));
r = await call('POST', '/api/borrows', { kind: 'in', warehouse_id: wid, items: [{ product_id: p2, qty: 5 }] });
const biId = r.data?.id;
t('借入即时增加库存 5', Number(stock(p2)) === p2Before + 5, `${p2Before} -> ${stock(p2)}`);
r = await call('DELETE', `/api/borrows/${biId}`);
t('借入单作废反向冲销库存', ok(r) && Number(stock(p2)) === p2Before, `${stock(p2)} vs ${p2Before}`);

console.log('\n--- B) 034 配货状态机 / 专属价 / 促销 ---');
const sale = await call('POST', '/api/sales', { customer_id: cid, warehouse_id: wid, items: [{ product_id: p1, qty: 2, price: 50 }, { product_id: p2, qty: 3, price: 10 }] });
const saleId = sale.data?.id;
r = await call('POST', `/api/sales/${saleId}/confirm`, {});
t('普通销售单确认成功', ok(r), JSON.stringify(r.data));
r = await call('GET', '/api/picking/candidates');
const candCodes = (r.data?.orders || []).map(o => o.code);
t('🔴 配货候选只含普通销售单，POS 单已被排除', ok(r) && (r.data?.orders || []).length === 1 && r.data.orders[0].id === saleId, JSON.stringify(candCodes));
t('配货候选明细按商品聚合（2 品 5 件）', (r.data?.items || []).length === 2 && (r.data?.items || []).reduce((n, x) => n + Number(x.qty), 0) === 5, JSON.stringify(r.data?.items));

r = await call('POST', '/api/promotions', { name: '满百减十', promo_type: 'reduction', threshold: 100, discount_val: 10, status: 'active' });
t('新建满减促销', ok(r), JSON.stringify(r.data));
r = await call('GET', `/api/promotions/match?customer_id=${cid}&total=200`);
t('促销匹配：满 200 命中且优惠 10', ok(r) && rowsOf(r.data).length === 1 && Number(rowsOf(r.data)[0].benefit) === 10, JSON.stringify(r.data));
r = await call('GET', `/api/promotions/match?customer_id=${cid}&total=50`);
t('促销匹配：未达门槛不命中', ok(r) && rowsOf(r.data).length === 0, JSON.stringify(r.data));
const promoId = db.q('SELECT id FROM promotions WHERE owner=? ORDER BY id DESC LIMIT 1', O)[0]?.id;
r = await call('DELETE', `/api/promotions/${promoId}`, undefined);
t('促销删除成功', ok(r), JSON.stringify(r.data));
r = await call('GET', `/api/promotions/match?customer_id=${cid}&total=200`);
t('删除后促销不再命中', ok(r) && rowsOf(r.data).length === 0, JSON.stringify(r.data));

r = await call('POST', '/api/customer-prices', { customer_id: cid, rows: [{ product_id: p1, price: 45 }] });
t('客户专属价写入', ok(r) && Number(r.data?.count) === 1, JSON.stringify(r.data));
r = await call('GET', `/api/customer-prices?customer_id=${cid}`);
const cpId = r.data?.rows?.[0]?.id;
t('专属价列表回读 product_code（031 sku 列）', ok(r) && r.data?.rows?.[0]?.product_code === 'HF-10', JSON.stringify(r.data).slice(0, 200));
r = await call('DELETE', `/api/customer-prices/${cpId}`);
t('专属价删除成功', ok(r), JSON.stringify(r.data));
r = await call('GET', `/api/customer-prices?customer_id=${cid}`);
t('删除后列表为空', ok(r) && Number(r.data?.total) === 0, JSON.stringify(r.data));

const pk = await call('POST', '/api/pickings', { warehouse_id: wid, sale_ids: [saleId], note: '回归' });
const pkId = pk.data?.id;
t('生成配货单', ok(pk) && Number(pkId) > 0, JSON.stringify(pk.data));
r = await call('GET', '/api/pickings');
t('配货单明细 2 品 5 件且状态 draft', ok(r) && r.data?.rows?.[0]?.item_kinds === 2 && r.data?.rows?.[0]?.item_qty === 5 && r.data?.rows?.[0]?.status === 'draft', JSON.stringify(r.data).slice(0, 220));
r = await call('POST', `/api/pickings/${pkId}/confirm`);
t('配货确认批量出库 1 张单', ok(r) && Number(r.data?.shipped) === 1, JSON.stringify(r.data));
t('确认后销售单 shipped_at 已写入', db.q('SELECT shipped_at FROM sales_orders WHERE id=?', saleId)[0]?.shipped_at > 0);
r = await call('POST', `/api/pickings/${pkId}/confirm`);
t('重复配货确认被拒', r.status === 400 && r.data?.error === 'already', JSON.stringify(r.data));
r = await call('POST', `/api/pickings/${pkId}/cancel`);
t('已出库配货单不可取消', r.status === 400 && r.data?.error === 'already_shipped', JSON.stringify(r.data));
r = await call('POST', '/api/pickings', { warehouse_id: wid, sale_ids: [saleId] });
t('同一销售单不可重复配货', r.status === 400, JSON.stringify(r.data));
const sale2 = await call('POST', '/api/sales', { customer_id: cid, warehouse_id: wid, items: [{ product_id: p2, qty: 1, price: 10 }] });
await call('POST', `/api/sales/${sale2.data?.id}/confirm`, {});
const pk2 = await call('POST', '/api/pickings', { warehouse_id: wid, sale_ids: [sale2.data?.id] });
r = await call('POST', `/api/pickings/${pk2.data?.id}/cancel`);
t('草稿配货单可取消', ok(r), JSON.stringify(r.data));
t('取消后状态落库 cancelled', db.q('SELECT status FROM picking_orders WHERE id=?', pk2.data?.id)[0]?.status === 'cancelled');

console.log('\n--- C) 037 模板 / 草稿 / 回收站（失败不得假绿）---');
r = await call('POST', '/api/doc-templates', { name: '常用销售单', ref_type: 'sale', content: { customer_id: cid, items: [] } });
t('保存常用单据模板', ok(r), JSON.stringify(r.data));
r = await call('GET', '/api/doc-templates');
const tplId = rowsOf(r.data)[0]?.id;
t('模板列表可读', ok(r) && Number(tplId) > 0, JSON.stringify(r.data).slice(0, 180));
r = await call('POST', '/api/doc-templates/delete', { id: tplId });
t('模板删除成功', ok(r), JSON.stringify(r.data));
r = await call('GET', '/api/doc-templates');
t('模板删除后列表为空（deleteDocTemplate 本身幂等）', ok(r) && rowsOf(r.data).length === 0, JSON.stringify(r.data));
r = await call('POST', '/api/recycle/restore', { type: 'sale', id: saleId });
t('🔴 恢复未删除单据返回 400 not_found（不是 200 假绿）', r.status === 400 && r.data?.error === 'not_found', JSON.stringify(r.data));
r = await call('POST', '/api/drafts/delete', { ref_type: 'sale', ref_id: saleId });
t('🔴 删除非草稿单据返回 400 not_draft（不是 200 假绿）', r.status === 400 && r.data?.error === 'not_draft', JSON.stringify(r.data));
r = await call('POST', '/api/recycle/purge', { type: 'sale', id: saleId });
t('🔴 清空未删除单据返回 400 not_found（不是 200 假绿）', r.status === 400 && r.data?.error === 'not_found', JSON.stringify(r.data));

const p3 = await S.createProduct(db, O, { name: '待删配件', unit: '个', sku: 'DEL-1', sale_price: 1, cost_price: 1 });
r = await call('DELETE', `/api/products/${p3}`);
t('软删商品进入回收站', ok(r) && r.data?.soft === true, JSON.stringify(r.data));
r = await call('GET', '/api/recycle?type=product');
t('回收站列出已删商品', ok(r) && rowsOf(r.data).some(x => x.id === p3), JSON.stringify(r.data).slice(0, 200));
r = await call('POST', '/api/recycle/restore', { type: 'product', id: p3 });
t('从回收站恢复', ok(r), JSON.stringify(r.data));
t('恢复后 deleted_at 已清空', db.q('SELECT deleted_at FROM products WHERE id=?', p3)[0]?.deleted_at == null);
await call('DELETE', `/api/products/${p3}`);
r = await call('POST', '/api/recycle/purge', { type: 'product', id: p3 });
t('彻底删除未被引用的商品', ok(r), JSON.stringify(r.data));
t('彻底删除后物理行消失', db.q('SELECT id FROM products WHERE id=?', p3).length === 0);

console.log('\n--- D) 038 补货 / 成本 / 编号规则 / 打印设置 ---');
r = await call('GET', `/api/ai/reorder?warehouse_id=${wid}`);
t('单仓补货建议可读', ok(r) && Array.isArray(r.data?.rows), JSON.stringify(r.data).slice(0, 160));
r = await call('GET', '/api/ai/reorder/all');
t('全仓补货建议按仓分组', ok(r) && rowsOf(r.data).length === 2 && rowsOf(r.data)[0].warehouse_name, JSON.stringify(r.data).slice(0, 200));
r = await call('POST', '/api/purchases/from-reorder', { items: [{ warehouse_id: wid, product_id: p1, qty: 5, price: 30, supplier_id: sid }] });
t('补货建议一键转采购草稿', ok(r) && r.data?.created?.length === 1 && r.data.created[0].code, JSON.stringify(r.data));
r = await call('POST', '/api/purchases/from-reorder', { items: [{ warehouse_id: 99999, product_id: p1, qty: 5 }] });
t('补货转采购：非法仓库被拒', r.status === 400 && r.data?.error === 'bad_warehouse', JSON.stringify(r.data));
r = await call('POST', '/api/purchases/from-reorder', { items: [{ warehouse_id: wid, product_id: 99999, qty: 5 }] });
t('补货转采购：非法商品被拒', r.status === 400 && r.data?.error === 'bad_product', JSON.stringify(r.data));
r = await call('POST', '/api/costs/recompute', {});
t('成本重算可读', ok(r), JSON.stringify(r.data));
r = await call('GET', '/api/costing/summary');
t('成本核算汇总金额非负且分仓可读', ok(r) && Number(r.data?.total) >= 0 && Array.isArray(r.data?.byWh), JSON.stringify(r.data).slice(0, 200));
r = await call('GET', '/api/costing/changes');
t('成本变动流水可读', ok(r) && Array.isArray(rowsOf(r.data)), JSON.stringify(r.data).slice(0, 160));
r = await call('POST', '/api/settings/doc-rules', { doc_type: 'sale', prefix: 'V382', date_format: 'YYYYMMDD', seq_digits: 4, include_wh: 0 });
t('保存销售单编号规则', ok(r), JSON.stringify(r.data));
r = await call('GET', '/api/settings/doc-rules');
const saleRule = (r.data?.rules || []).find(x => x.doc_type === 'sale');
t('编号规则回读 configured=true 且前缀生效', ok(r) && saleRule?.configured === true && saleRule?.prefix === 'V382', JSON.stringify(saleRule));
t('下一号预览按新前缀生成', (r.data?.preview || []).some(x => x.doc_type === 'sale' && String(x.next_code || '').startsWith('V382')), JSON.stringify(r.data?.preview).slice(0, 200));
r = await call('POST', '/api/settings/doc-rules', { doc_type: 'nope', prefix: 'X' });
t('非法单据类型被拒', r.status === 400 && r.data?.error === 'bad_doc_type', JSON.stringify(r.data));
r = await call('POST', '/api/print-templates', { config: { paper: 'A4', showLogo: true } });
t('打印模板写入', ok(r), JSON.stringify(r.data));
r = await call('GET', '/api/print-templates');
t('🔴 打印模板回读是对象（防 v3.81 KV 双层 JSON 复发）', ok(r) && r.data?.config?.paper === 'A4' && r.data?.config?.showLogo === true, JSON.stringify(r.data));
r = await call('PUT', '/api/settings/print', { value: { template: 'compact' } });
t('打印设置写入', ok(r), JSON.stringify(r.data));
r = await call('GET', '/api/settings/print');
t('打印设置回读是对象而非字符索引', ok(r) && r.data?.value?.template === 'compact', JSON.stringify(r.data));
r = await call('GET', '/api/print-tasks?status=');
t('打印任务列表可读', ok(r) && Array.isArray(r.data?.rows), JSON.stringify(r.data).slice(0, 160));

console.log('\n--- E) 039 目标拆解 / 报价比价 / 多月预测 ---');
r = await call('GET', '/api/goals/split?ym=2026-11');
t('目标拆解可读（weeks/assign）', ok(r) && Array.isArray(r.data?.weeks) && Array.isArray(r.data?.assign), JSON.stringify(r.data).slice(0, 180));
r = await call('GET', '/api/goals/split/suggest?ym=2026-11');
t('周权重建议返回 5 周且权重合计 100', ok(r) && r.data?.weeks?.length === 5 && Math.abs(r.data.weeks.reduce((n, x) => n + Number(x.weight), 0) - 100) < 0.5, JSON.stringify(r.data).slice(0, 220));
r = await call('POST', '/api/goals/split/weeks', { ym: '2026-11', rows: [{ week_no: 1, weight: 20 }, { week_no: 2, weight: 20 }, { week_no: 3, weight: 20 }, { week_no: 4, weight: 20 }, { week_no: 5, weight: 20 }] });
t('周目标保存', ok(r), JSON.stringify(r.data));
r = await call('POST', '/api/goals/split/assign', { ym: '2026-11', rows: [{ emp_id: uid, emp_name: '深水回归', amount: 5000 }] });
t('员工目标分配保存（emp_id 口径）', ok(r), JSON.stringify(r.data));
r = await call('GET', '/api/goals/staff-progress?ym=2026-11');
t('员工目标进度含分配额度', ok(r) && rowsOf(r.data).some(x => Number(x.target) === 5000), JSON.stringify(r.data).slice(0, 200));
r = await call('POST', '/api/supplier-quotes', { supplier_id: sid, product_id: p1, price: 28, valid_from: 1, valid_until: 9999999999999 });
t('供应商报价写入', ok(r) && Number(r.data?.id) > 0, JSON.stringify(r.data));
r = await call('GET', `/api/supplier-quotes?mode=compare&product_id=${p1}`);
t('报价比价返回 rows 且标记最低价', ok(r) && (r.data?.rows || []).length >= 1 && r.data.rows[0].is_min !== undefined, JSON.stringify(r.data).slice(0, 200));
r = await call('GET', `/api/supplier-quotes/best-map?ids=${p1}`);
t('最优价映射按商品 id 返回', ok(r) && r.data?.map?.[p1]?.price === 28, JSON.stringify(r.data).slice(0, 200));
r = await call('GET', '/api/ai/sales-forecast?months=12');
t('多月预测返回 12 月历史 + 3 月预测', ok(r) && Array.isArray(r.data?.history) && r.data?.forecast?.length === 3, JSON.stringify(r.data).slice(0, 200));
t('预测历史金额 = 单据单头金额（不按明细行数放大）', (() => {
  const real = db.q("SELECT COALESCE(SUM(total),0) s FROM sales_orders WHERE owner=?", O)[0].s;
  const hist = (r.data?.history || []).reduce((n, x) => n + Number(x.amount || 0), 0);
  return Math.abs(Number(real) - hist) < 0.01;
})(), `库内单头合计 ${db.q("SELECT COALESCE(SUM(total),0) s FROM sales_orders WHERE owner=?", O)[0].s} / 预测历史 ${JSON.stringify(r.data?.history)}`);

console.log('\n--- F) 035 商品启停 / 信用额度 / 账龄 / 超限拦截 ---');
r = await call('PUT', `/api/products/${p1}`, { enabled: 0, name: '液压滤芯' });
t('🔴 停用商品写入成功（此前被白名单静默丢弃）', ok(r), JSON.stringify(r.data));
t('停用后 DB enabled=0', Number(db.q('SELECT enabled FROM products WHERE id=?', p1)[0]?.enabled) === 0);
r = await call('GET', '/api/products?enabled=inactive');
t('🔴 仅停用筛选只返回该商品（此前恒返回全部）', ok(r) && r.data?.rows?.length === 1 && r.data.rows[0].id === p1, JSON.stringify(r.data?.rows?.map(x => x.id)));
r = await call('GET', '/api/products?enabled=active');
t('仅启用筛选不含已停用商品', ok(r) && !(r.data?.rows || []).some(x => x.id === p1), JSON.stringify(r.data?.rows?.map(x => x.id)));
r = await call('PUT', `/api/products/${p1}`, { enabled: 1 });
t('重新启用写入成功', ok(r) && Number(db.q('SELECT enabled FROM products WHERE id=?', p1)[0]?.enabled) === 1, JSON.stringify(r.data));
t('前端 renderProducts 已把筛选值传入 API', /const pf=String\(\$\('#prodsFilter'\)\?\.value\|\|''\)/.test(HTML) && /&enabled='\+encodeURIComponent\(pf\)/.test(HTML));
t('前端提供启停按钮与处理函数', /toggleProductEnabled\(\$\{p\.id\}/.test(HTML) && /async function toggleProductEnabled\(/.test(HTML));

r = await call('POST', `/api/customers/${cid}/credit-limit`, { limit: 100 });
t('🔴 客户信用额度写入（此前 ReferenceError）', ok(r), JSON.stringify(r.data));
t('客户额度落库 100', Number(db.q('SELECT credit_limit FROM customers WHERE id=?', cid)[0]?.credit_limit) === 100);
r = await call('POST', `/api/suppliers/${sid}/credit-limit`, { limit: 50 });
t('🔴 供应商信用额度写入（此前 ReferenceError）', ok(r), JSON.stringify(r.data));
r = await call('POST', `/api/customers/${cid}/credit-days`, { days: 30 });
t('客户账期写入', ok(r) && Number(r.data?.days) === 30, JSON.stringify(r.data));
r = await call('GET', '/api/finance/aging');
t('🔴 应收应付账龄接口可读（此前 ReferenceError）', ok(r), JSON.stringify(r.data).slice(0, 200));
r = await call('GET', '/api/credits/overview?kind=customer');
t('信用概览含额度与使用率', ok(r) && rowsOf(r.data).some(x => Number(x.credit_limit) === 100 && x.usage !== undefined), JSON.stringify(r.data).slice(0, 200));
const big = await call('POST', '/api/sales', { customer_id: cid, warehouse_id: wid, items: [{ product_id: p1, qty: 20, price: 50 }] });
r = await call('POST', `/api/sales/${big.data?.id}/confirm`, {});
t('🔴 超额订单确认被 credit_exceeded 拦截（额度写入一通，风控才真正生效）',
  r.status === 400 && r.data?.error === 'credit_exceeded', JSON.stringify(r.data));
r = await call('POST', `/api/customers/${cid}/credit-limit`, { limit: 0 });
t('额度置 0 = 取消限额', ok(r) && Number(db.q('SELECT credit_limit FROM customers WHERE id=?', cid)[0]?.credit_limit) === 0, JSON.stringify(r.data));
r = await call('POST', `/api/sales/${big.data?.id}/confirm`, {});
t('取消限额后同一单可正常确认', ok(r), JSON.stringify(r.data));

console.log('\n--- 全程门禁 ---');
t('全程无 5xx / 未捕获异常', serverErrors.length === 0, JSON.stringify(serverErrors.slice(0, 4)));
t('完整安装路径始终无非幂等 SQL 错误', sqlDiagnostics().length === 0, JSON.stringify(sqlDiagnostics().slice(0, 2)));

console.log(`\nv3.82 深水区回归：通过 ${pass} / 失败 ${fail}`);
if (fail) process.exit(1);
