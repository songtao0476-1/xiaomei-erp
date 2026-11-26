// v3.89 小程序序列号写闭环（登记 + 状态变更）真实接口 + 静态契约
// 运行： node test/node/v389_weapp_serial_write.test.mjs
//
// 微信小程序序列号页此前只有「只读追溯」（stats/list/trace/warranty），
// 写半环（登记 / 状态变更）在安卓端 v1.9.6 已闭合，weapp 一直缺。本用例：
//   · 真实 worker.fetch 走 登记→追溯→变更→回退→非法拦截 全链路（零生产造数）
//   · 静态契约：页面 SERIAL_FLOWS 必须镜像后端允许跃迁（含变异自测，防漂移）
//   · wxml 所有事件处理器必须在 js 已定义（防手滑漏写）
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

const SERIAL_JS = read('../../weapp/pages/serials/serials.js');
const SERIAL_WXML = read('../../weapp/pages/serials/serials.wxml');

console.log('\n--- 1) 静态契约：写操作入口与状态机镜像 ---');
for (const h of ['openReg', 'closeReg', 'submitReg', 'onProdChange', 'onWhChange', 'onRegSwitch',
  'onRegField', 'regScan', 'openTransit', 'openTransitFromDetail', 'closeTransit', 'onTrField',
  'trScan', 'trLookup', 'onTrTarget', 'submitTransit']) {
  t(`serials.js 定义处理 ${h}`, new RegExp(`\\b${h}\\s*\\(`).test(SERIAL_JS));
}
const handlers = [...SERIAL_WXML.matchAll(/bind(?:tap|change|input|confirm)="([A-Za-z_$][\w$]*)"/g)].map(m => m[1]);
const missing = handlers.filter(h => !(new RegExp(`\\b${h}\\s*\\(`)).test(SERIAL_JS));
t('serials.wxml 所有事件处理器在 js 已定义', missing.length === 0, JSON.stringify(missing));

// SERIAL_FLOWS 镜像后端（后端 SERIAL_FLOWS 未导出，按 store.js 真相硬编码 + 变异自测）
const EXPECT_FLOWS = {
  '': ['instock'], instock: ['sold', 'installed', 'service', 'scrap', 'returned', 'lent', 'lost', 'consumed'],
  sold: ['instock', 'returned', 'installed', 'service', 'scrap'], installed: ['service', 'scrap'],
  service: ['instock', 'installed', 'scrap'], lent: ['instock', 'returned', 'scrap'],
  returned: ['instock', 'scrap'], lost: ['instock', 'scrap'],
  consumed: ['instock', 'scrap'], scrap: [],
};
function parseFlows(src) {
  const i = src.indexOf('const SERIAL_FLOWS');
  const j = src.indexOf('{', i);
  let depth = 0, end = -1;
  for (let k = j; k < src.length; k++) { if (src[k] === '{') depth++; else if (src[k] === '}') { depth--; if (depth === 0) { end = k; break; } } }
  return new Function('return ' + src.slice(j, end + 1))();
}
const pageFlows = parseFlows(SERIAL_JS);
const ksz = Object.keys(EXPECT_FLOWS).sort().join(',');
t('serials.js SERIAL_FLOWS 覆盖全部状态', Object.keys(pageFlows).sort().join(',') === ksz, Object.keys(pageFlows).sort().join(','));
let flowsOk = true;
for (const k of Object.keys(EXPECT_FLOWS)) {
  if ((pageFlows[k] || []).slice().sort().join(',') !== EXPECT_FLOWS[k].slice().sort().join(',')) flowsOk = false;
}
t('serials.js SERIAL_FLOWS 与后端允许跃迁完全一致', flowsOk, JSON.stringify(pageFlows));
// 变异自测：若后端某跃迁被改，页面必须跟着改，否则此断言应失败
// 🔴 变异串必须包含最新项，否则 replace 匹配不到 = 空操作 = 假绿（v3.97 踩过一次）
const mutated = SERIAL_JS.replace("instock: ['sold','installed','service','scrap','returned','lent','lost','consumed']", "instock: ['sold','installed','service','scrap','returned','lent','lost']");
const mutatedFlows = parseFlows(mutated);
let mutOk = true;
for (const k of Object.keys(EXPECT_FLOWS)) {
  if ((mutatedFlows[k] || []).slice().sort().join(',') !== EXPECT_FLOWS[k].slice().sort().join(',')) mutOk = false;
}
t('🔴 变异自测：页面 SERIAL_FLOWS 与后端漂移会被本用例捕获', !mutOk);

console.log('\n--- 2) 真实接口：登记 + 变更 ---');
const O = 89, db = makeD1(); applyFullSchema(db);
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
    serverErrors.push(`${method} ${path} -> THROW ${String(e && e.message || e).slice(0, 120)}`);
    return { status: 599, data: { throw: String(e && e.message || e) } };
  }
}
const uid = await S.createUser(db, { email: 'v389serial@mbbm.asia', name: '序列号写', biz_name: '', pass_hash: 'x' });
db.prepare('INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,created_at) VALUES(?,?,?,?,?,?,?)')
  .bind(O, '序列号机械', 'company', uid, 'opened', Date.now(), Date.now()).run();
db.prepare('INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(?,?,?,?)')
  .bind(O, uid, 'owner', Date.now()).run();
const TOKEN = await S.createSession(db, uid, O);
const call = (m, p, b) => api(m, p, b, TOKEN);
const wid = await S.createWarehouse(db, O, '总仓', '');
const pid = await S.createProduct(db, O, { name: '挖掘机属具', unit: '台', sku: 'EX-ATT', sale_price: 2000, cost_price: 1500 });

let r = await call('POST', '/api/serials', { product_id: pid, warehouse_id: wid, warranty_months: 12, snList: ['V389A001', 'V389A002'] });
t('登记序列号成功（created=2）', r.status === 200 && r.data?.created === 2 && !r.data?.error, JSON.stringify(r.data));
r = await call('POST', '/api/serials', { product_id: pid, warehouse_id: wid, snList: ['V389A001'] });
t('重复登记被跳过（skipped=1, created=0）', r.status === 200 && r.data?.skipped?.length === 1 && r.data?.created === 0, JSON.stringify(r.data));
r = await call('POST', '/api/serials', { warehouse_id: wid, snList: ['X1'] });
t('登记缺商品返回业务错误', r.status === 400 && r.data?.error === '缺少商品', JSON.stringify(r.data));
r = await call('GET', '/api/serials/trace?sn=' + encodeURIComponent('V389A001'));
t('追溯登记件状态=在库', r.status === 200 && r.data?.serial?.status === 'instock', JSON.stringify(r.data?.serial?.status));
r = await call('POST', '/api/serials/transit', { sn: 'V389A001', to: 'sold', ref: 'SO-TEST-1' });
t('状态变更 instock→sold 成功', r.status === 200 && r.data?.ok === 1 && r.data?.from === 'instock' && r.data?.to === 'sold', JSON.stringify(r.data));
r = await call('GET', '/api/serials/trace?sn=' + encodeURIComponent('V389A001'));
t('变更后状态=已售', r.status === 200 && r.data?.serial?.status === 'sold', JSON.stringify(r.data?.serial?.status));
r = await call('POST', '/api/serials/transit', { sn: 'V389A001', to: 'instock', ref: 'SR-TEST-1' });
t('状态回退 sold→instock 成功', r.status === 200 && r.data?.to === 'instock', JSON.stringify(r.data));
r = await call('POST', '/api/serials/transit', { sn: 'V389A002', to: 'instock' });
t('🔴 非法跃迁（instock→instock）被拒', r.status === 400 && r.data?.error, JSON.stringify(r.data));
r = await call('POST', '/api/serials/transit', { sn: 'V389A002', to: 'foo' });
t('🔴 目标状态不合法被拒', r.status === 400 && r.data?.error === '目标状态不合法', JSON.stringify(r.data));
r = await call('POST', '/api/serials/transit', { sn: 'NOPE999', to: 'sold' });
t('🔴 变更不存在序列号被拒', r.status === 400 && r.data?.error, JSON.stringify(r.data));

console.log('\n--- 门禁 ---');
t('全程无 5xx / 未捕获异常', serverErrors.length === 0, JSON.stringify(serverErrors.slice(0, 4)));

console.log(`\nv3.89 小程序序列号写闭环：通过 ${pass} / 失败 ${fail}`);
if (fail) process.exit(1);
