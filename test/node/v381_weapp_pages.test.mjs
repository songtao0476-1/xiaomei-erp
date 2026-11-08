// v3.81 小程序新增三页（审批 / 消息 / 待办预警）真实接口契约
// 运行： node test/node/v381_weapp_pages.test.mjs
//
// v357 是**静态**契约（路径存在、事件已定义、标签闭合），证明不了「页面读的字段接口真会给」。
// 本用例走真实 worker.fetch 造数 + 调接口，逐字段核对三个新页 JS 中读取的响应结构，
// 防止后端字段改名 / 包裹层变化后小程序静默显示空白。
import { readFileSync } from 'node:fs';
import { makeD1, applyFullSchema } from './d1.mjs';
import * as S from '../../worker/src/store.js';
import worker from '../../worker/src/index.js';

let pass = 0, fail = 0;
const t = (n, c, extra = '') => {
  if (c) { pass++; console.log(`  ✅ ${n}`); }
  else { fail++; console.log(`  ❌ ${n} ${String(extra).slice(0, 300)}`); }
};
const read = p => readFileSync(new URL(p, import.meta.url), 'utf8');
const has = (o, keys) => o && typeof o === 'object' && keys.every(k => k in o);

const appJson = JSON.parse(read('../../weapp/app.json'));
const homeWxml = read('../../weapp/pages/home/home.wxml');
const homeJs = read('../../weapp/pages/home/home.js');
const apprJs = read('../../weapp/pages/approvals/approvals.js');
const msgJs = read('../../weapp/pages/messages/messages.js');
const todoJs = read('../../weapp/pages/todos/todos.js');

console.log('\n--- 注册与入口（静态）---');
for (const p of ['pages/approvals/approvals', 'pages/messages/messages', 'pages/todos/todos']) {
  t(`app.json 注册 ${p}`, appJson.pages.includes(p));
}
t('app.json 页数 ≥ 12（新增三页已注册；不写死总数，避免后续加页误报）',
  appJson.pages.length >= 12, String(appJson.pages.length));
for (const [fn, page] of [['goApprovals', 'approvals'], ['goMessages', 'messages'], ['goTodos', 'todos']]) {
  t(`首页有 ${fn} 入口（wxml + js 双边）`,
    homeWxml.includes(`bindtap="${fn}"`) && new RegExp(`${fn}\\s*\\(`).test(homeJs) && homeJs.includes(`/pages/${page}/${page}`));
}

console.log('\n--- 造数：真实账套 + 销售单 + 审批流 + 消息 ---');
const O = 77, db = makeD1();
applyFullSchema(db);
const env = { DB: db, ASSETS: { fetch: async () => new Response('nf', { status: 404 }) }, AI: null, AI_MODEL: '', AI_FALLBACK: '' };
async function api(method, path, payload, token) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = 'Bearer ' + token;
  try {
    const res = await worker.fetch(new Request('https://erp.mbbm.asia' + path, {
      method, headers, body: payload !== undefined ? JSON.stringify(payload) : undefined,
    }), env);
    let data = null; try { data = await res.json(); } catch (e) { /* 非 JSON */ }
    return { status: res.status, data };
  } catch (e) { return { status: 599, data: { throw: String(e && e.message || e) } }; }
}
const uid = await S.createUser(db, { email: 'weapp@mbbm.asia', name: '小程序回归', biz_name: '', pass_hash: 'x' });
db.prepare('INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,created_at) VALUES(?,?,?,?,?,?,?)')
  .bind(O, '小程序机械', 'company', uid, 'opened', Date.now(), Date.now()).run();
db.prepare('INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(?,?,?,?)')
  .bind(O, uid, 'owner', Date.now()).run();
const TOKEN = await S.createSession(db, uid, O);
const call = (m, p, b) => api(m, p, b, TOKEN);
const wid = await S.createWarehouse(db, O, '总仓', '');
const p1 = await S.createProduct(db, O, { name: '液压滤芯', unit: '个', sku: 'HF-10', sale_price: 50, cost_price: 30 });
const cid = await S.createParty(db, 'customers', O, { name: '甲机械厂' });
let r = await call('POST', '/api/sales', { customer_id: cid, warehouse_id: wid, items: [{ product_id: p1, qty: 2, price: 50 }] });
const saleId = r.data?.id;
t('造出销售单（草稿态，用于待办与审批）', r.status === 200 && Number(saleId) > 0, JSON.stringify(r.data));
r = await call('POST', '/api/approvals/submit', { ref_type: 'sale', ref_id: saleId, operator_name: '小程序' });
t('提交审批成功（审批流 + 自动消息）', r.status === 200 && r.data?.ok === true, JSON.stringify(r.data));
await S.createMessage(db, O, { type: 'system', title: '库存预警', body: '液压滤芯低于安全库存' });

console.log('\n--- 审批页：/api/approvals 系列 ---');
r = await call('GET', '/api/approvals?status=pending&page=1&pageSize=30');
const flow = (r.data?.rows || [])[0];
t('审批列表 200 且含 rows/total', r.status === 200 && Array.isArray(r.data?.rows) && 'total' in r.data, JSON.stringify(r.data).slice(0, 220));
t('审批行含页面读取的字段（id/ref_type/ref_id/status/submitter_name/created_at）',
  has(flow, ['id', 'ref_type', 'ref_id', 'status', 'submitter_name', 'created_at']), JSON.stringify(flow));
t('审批行 doc 含 code/party_name/total（页面展示单据信息）',
  has(flow?.doc, ['code', 'party_name', 'total']), JSON.stringify(flow?.doc));
t('审批页 JS 确实读取 doc.code / doc.total', /x\.doc && x\.doc\.code/.test(apprJs) && /x\.doc && x\.doc\.total/.test(apprJs));
r = await call('GET', '/api/approvals/count');
t('待审批计数返回 n（页面红点）', r.status === 200 && typeof r.data?.n === 'number', JSON.stringify(r.data));
r = await call('GET', `/api/approvals/logs?ref_type=sale&ref_id=${saleId}`);
t('审批日志含 action/operator_name/note/created_at', r.status === 200
  && has((r.data?.rows || [])[0], ['action', 'operator_name', 'note', 'created_at']), JSON.stringify(r.data).slice(0, 220));
r = await call('POST', '/api/approvals/review', { id: flow?.id, approve: true, note: '移动端通过' });
t('审批页「通过」调用的复核接口真实可用', r.status === 200 && r.data?.ok === true, JSON.stringify(r.data));

console.log('\n--- 消息页：/api/messages 系列 ---');
r = await call('GET', '/api/messages?page=1&pageSize=30');
const msg = (r.data?.rows || [])[0];
t('消息列表 200 且含 rows/total', r.status === 200 && Array.isArray(r.data?.rows) && 'total' in r.data, JSON.stringify(r.data).slice(0, 220));
t('消息行含页面读取的字段（id/title/body/type/created_at/is_read）',
  has(msg, ['id', 'title', 'body', 'type', 'created_at', 'is_read']), JSON.stringify(msg));
t('消息页 JS 确实读取这些字段', /x\.title/.test(msgJs) && /x\.body/.test(msgJs) && /x\.is_read/.test(msgJs));
r = await call('GET', '/api/messages/unread');
t('未读数返回 n', r.status === 200 && typeof r.data?.n === 'number', JSON.stringify(r.data));
r = await call('GET', '/api/messages?page=1&pageSize=30&unread_only=1');
t('仅未读筛选生效', r.status === 200 && (r.data?.rows || []).every(x => Number(x.is_read) === 0), JSON.stringify(r.data).slice(0, 200));
r = await call('POST', '/api/messages/read', { id: msg?.id });
t('单条标记已读接口可用', r.status === 200, JSON.stringify(r.data));
r = await call('POST', '/api/messages/read-all', {});
t('全部标记已读接口可用', r.status === 200, JSON.stringify(r.data));
r = await call('GET', '/api/messages/unread');
t('标记后未读数归零', r.status === 200 && Number(r.data?.n) === 0, JSON.stringify(r.data));

console.log('\n--- 待办预警页：/api/reports/todos + /api/alert-center ---');
r = await call('GET', '/api/reports/todos?today=2026-11-09');
const td = r.data || {};
t('待办汇总含 day/total/amount/amount_text/urgent/items',
  has(td, ['day', 'total', 'amount', 'amount_text', 'urgent', 'items']), JSON.stringify(td).slice(0, 260));
const item = (td.items || [])[0];
t('待办项含页面读取的字段（key/label/count/amount/level/page/hint）',
  has(item, ['key', 'label', 'count', 'amount', 'level', 'page', 'hint']), JSON.stringify(item));
t('待办页 JS 确实读取 items / amount_text / urgent', /r && r\.items/.test(todoJs) && /r\.amount_text/.test(todoJs) && /r\.urgent/.test(todoJs));
r = await call('GET', '/api/alert-center');
const counts = r.data?.counts || {};
t('预警中心 counts 含页面十类键', r.status === 200
  && ['low_stock', 'high_stock', 'slow', 'ar_overdue', 'ap_overdue', 'ar_due_soon', 'ap_due_soon', 'credit', 'member_sleep', 'promo_end']
    .every(k => k in counts), JSON.stringify(counts));
t('待办页 JS 确实按 counts 取预警数', /counts\[x\.key\]/.test(todoJs));

console.log('\n--- 三页调用的接口路径全部可在后端命中 ---');
const idx = read('../../worker/src/index.js');
for (const p of ['/api/approvals', '/api/approvals/count', '/api/approvals/logs', '/api/approvals/review',
  '/api/messages', '/api/messages/unread', '/api/messages/read', '/api/messages/read-all',
  '/api/reports/todos', '/api/alert-center']) {
  t(`后端存在路由 ${p}`, idx.includes(`'${p}'`));
}

console.log(`\n===== v3.81 小程序新页接口契约：通过 ${pass} / 失败 ${fail} =====`);
if (fail) process.exit(1);
