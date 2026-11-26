// v3.90 小程序销售开单序列号选件：行内选件 → 单据携带 serial_nos → confirm 逐件出库
// 运行： node test/node/v390_weapp_sale_serial.test.mjs
//
// v3.87 在小程序开单页把序列号追踪件「一律拦到 Web/安卓」；v3.90 改为行内选件：
// 按本仓可售件勾选、件数必须与数量一致、随单提交 serial_nos，confirm 端 checkSaleSerials 校验。
// 本用例：
//   · 真实 worker.fetch 证明「带 serial_nos 的销售单能确认并让序列号变已售」
//   · 反例：不带 serial_nos 仍被后端 serial_required 拦截（证明拦的是数据缺失，不是页面硬挡）
//   · 静态护栏：页面已接入 /api/serials/available、提交行携带 serial_nos、不再有硬拦截文案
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

const WORDER = read('../../weapp/pages/order/order.js');
const WXML = read('../../weapp/pages/order/order.wxml');

console.log('\n--- 1) 静态契约：行内选件已接入、硬拦截已移除 ---');
t('拉取本仓可售序列号 /api/serials/available', WORDER.includes('/api/serials/available'));
t('具备 openSerials / toggleSerial / confirmSerials', ['openSerials', 'toggleSerial', 'confirmSerials', 'closeSerials'].every(h => new RegExp(`\\b${h}\\s*\\(`).test(WORDER)));
t('提交行携带 serial_nos', /it\.serial_nos = l\.serials\.join/.test(WORDER));
t('提交前校验 serialPending > 0', /this\.data\.serialPending > 0/.test(WORDER));
t('🔴 已移除「请在网页端或安卓端完成开单」硬拦截', !WORDER.includes('请在网页端或安卓端完成开单'));
const handlers = [...WXML.matchAll(/bind(?:tap|change|input|confirm)="([A-Za-z_$][\w$]*)"/g)].map(m => m[1]);
const missing = handlers.filter(h => !(new RegExp(`\\b${h}\\s*\\(`)).test(WORDER));
t('order.wxml 所有事件处理器在 js 已定义', missing.length === 0, JSON.stringify(missing));
t('WXML 展示选件入口与已选/需选', WXML.includes('openSerials') && WXML.includes('serial_short'));

console.log('\n--- 2) 真实接口：选件销售单能确认，缺件被拦 ---');
const O = 90, db = makeD1(); applyFullSchema(db);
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
const uid = await S.createUser(db, { email: 'v390serial@mbbm.asia', name: '序列号销售', biz_name: '', pass_hash: 'x' });
db.prepare('INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,created_at) VALUES(?,?,?,?,?,?,?)')
  .bind(O, '选件机械', 'company', uid, 'opened', Date.now(), Date.now()).run();
db.prepare('INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(?,?,?,?)')
  .bind(O, uid, 'owner', Date.now()).run();
const TOKEN = await S.createSession(db, uid, O);
const call = (m, p, b) => api(m, p, b, TOKEN);
const wid = await S.createWarehouse(db, O, '总仓', '');
const pid = await S.createProduct(db, O, { name: '履带式挖机', unit: '台', sku: 'EX-90', sale_price: 8000, cost_price: 6000 });
db.prepare('UPDATE products SET serial_tracked=1 WHERE id=?').bind(pid).run();
db.prepare('INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)').bind(O, pid, wid, 5).run();
const reg = await S.registerSerials(db, O, { productId: pid, warehouseId: wid, snList: ['V390-A', 'V390-B'] }, '测试');
t('造数：登记 2 个在库序列号', reg.created === 2, JSON.stringify(reg));

let r = await call('GET', '/api/serials/available?product_id=' + pid + '&warehouse_id=' + wid);
t('可售序列号接口返回在库件', r.status === 200 && (r.data?.rows || []).some(x => x.sn === 'V390-A'), JSON.stringify(r.data).slice(0, 200));

// 带 serial_nos 的销售单：能确认，且件变已售
r = await call('POST', '/api/sales', { warehouse_id: wid, items: [{ product_id: pid, qty: 1, price: 8000, serial_nos: 'V390-A' }] });
t('带 serial_nos 的销售单创建成功', r.status === 200 && Number(r.data?.id) > 0, JSON.stringify(r.data));
const okId = r.data?.id;
r = await call('POST', '/api/sales/' + okId + '/confirm', {});
t('带 serial_nos 的销售单确认出库成功', r.status === 200 && !r.data?.error, JSON.stringify(r.data));
r = await call('GET', '/api/serials/trace?sn=' + encodeURIComponent('V390-A'));
t('🔴 序列号件已售出（status=sold）', r.status === 200 && r.data?.serial?.status === 'sold', JSON.stringify(r.data?.serial?.status));

// 反例：同一追踪商品不带 serial_nos → confirm 必被 serial_required 拦（证明后端在验数据）
r = await call('POST', '/api/sales', { warehouse_id: wid, items: [{ product_id: pid, qty: 1, price: 8000 }] });
const badId = r.data?.id;
t('缺件销售单可创建（草稿）', r.status === 200 && Number(badId) > 0, JSON.stringify(r.data));
r = await call('POST', '/api/sales/' + badId + '/confirm', {});
t('🔴 缺 serial_nos 的确认被 serial_required 拦', r.status === 400 && r.data?.error === 'serial_required', JSON.stringify(r.data));

console.log('\n--- 门禁 ---');
t('全程无 5xx / 未捕获异常', serverErrors.length === 0, JSON.stringify(serverErrors.slice(0, 4)));

console.log(`\nv3.90 小程序销售开单序列号选件：通过 ${pass} / 失败 ${fail}`);
if (fail) process.exit(1);
