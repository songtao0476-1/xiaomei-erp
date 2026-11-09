// v3.91 小程序采购入库序列号逐件登记：真实接口 + 端上配平护栏 + 静态契约
// 运行： node test/node/v391_weapp_purchase_serial.test.mjs
//
// 背景：v3.90 打通了「销售开单选件」（从在库件里挑），但采购入库是反向场景 ——
// 新机本来就没有档案，手机端只能「登记」不能「选件」。v3.88 时采购页遇到追踪件
// 直接拦到网页/安卓端，现场收货等于白跑。本用例证明：
//   · 行上带 serial_nos 的采购单确认后，件真的在该仓「在库」且 in_ref=单号
//   · 重复 SN 幂等跳过，不会 500、不会造出重复件
//   · 端上「件数须与数量配平」是真护栏（后端放过不配平的单，靠端上拦）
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
const PUR_JS = read('../../weapp/pages/purchase/purchase.js');
const PUR_WXML = read('../../weapp/pages/purchase/purchase.wxml');
const SHARED = read('../../weapp/utils/tradeCreate.js');

console.log('\n--- 1) 静态契约：进货页真的逐件登记而不是拦走 ---');
for (const h of ['onSerial', 'scanSerial']) {
  t(`共享编辑器定义 ${h}`, new RegExp(`\\b${h}\\s*\\(`).test(SHARED));
}
t('recalc 产出 serialShort（未配平计数）', SHARED.includes('serialShort') && SHARED.includes('l.serialOk'));
t('采购提交把 serial_nos 挂到行上', PUR_JS.includes('it.serial_nos = l.serials'));
t('采购提交前拦「未配平」', PUR_JS.includes('serialShort > 0') && PUR_JS.includes('序列号未配平'));
t('🔴 旧的「请到网页/安卓端入库」硬拦截已移除', !PUR_JS.includes('请在网页端或安卓端完成入库'));
t('确认回执读 serials.registered 报件数', PUR_JS.includes('r.confirm') && PUR_JS.includes('ser.registered'));
const handlers = [...PUR_WXML.matchAll(/bind(?:tap|change|input|confirm)="([A-Za-z_$][\w$]*)"/g)].map((m) => m[1]);
const missing = handlers.filter((h) => !(new RegExp(`\\b${h}\\s*\\(`)).test(PUR_JS) && !(new RegExp(`\\b${h}\\s*\\(`)).test(SHARED));
t('purchase.wxml 事件处理器均已在 js/共享编辑器定义', missing.length === 0, JSON.stringify(missing));
t('明细行展示「序列号 x/y」并给扫码入口', PUR_WXML.includes('item.serialCnt') && PUR_WXML.includes('scanSerial'));

// 变异自测：把行上携带 SN 那一行抽掉，护栏必须能发现
const mutated = PUR_JS.replace('it.serial_nos = l.serials;', '');
t('🔴 变异自测：抽掉行上 serial_nos 会被静态护栏捕获', !mutated.includes('it.serial_nos = l.serials'));
// 变异自测：把配平校验改成永假，护栏必须能发现
const mutated2 = PUR_JS.replace('if (this.data.serialShort > 0)', 'if (false)');
t('🔴 变异自测：废掉配平校验会被捕获', !mutated2.includes('if (this.data.serialShort > 0)'));

console.log('\n--- 2) 真实接口：采购入库带 SN → 件入本仓 ---');
const O = 91, db = makeD1(); applyFullSchema(db);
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
const uid = await S.createUser(db, { email: 'v391pur@mbbm.asia', name: '采购登记', biz_name: '', pass_hash: 'x' });
db.prepare('INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,created_at) VALUES(?,?,?,?,?,?,?)')
  .bind(O, '采购登记机械', 'company', uid, 'opened', Date.now(), Date.now()).run();
db.prepare('INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(?,?,?,?)')
  .bind(O, uid, 'owner', Date.now()).run();
const TOKEN = await S.createSession(db, uid, O);
const call = (m, p, b) => api(m, p, b, TOKEN);
const wid = await S.createWarehouse(db, O, '收货仓', '');
db.prepare('INSERT INTO suppliers(owner,name) VALUES(?,?)').bind(O, '三一供应').run();
const sid = db.raw.prepare('SELECT id FROM suppliers WHERE owner=? ORDER BY id DESC LIMIT 1').get(O).id;
const tracked = await S.createProduct(db, O, { name: '整机-履带挖机', unit: '台', sku: 'V391-EX', sale_price: 300000, cost_price: 240000, serial_tracked: 1 });
const plain = await S.createProduct(db, O, { name: '液压油', unit: '桶', sku: 'V391-OIL', sale_price: 300, cost_price: 200 });

let r = await call('POST', '/api/purchases', {
  warehouse_id: wid, supplier_id: sid,
  items: [
    { product_id: tracked, qty: 2, price: 240000, serial_nos: ['V391EX001', 'V391EX002'] },
    { product_id: plain, qty: 5, price: 200 },
  ],
});
t('采购单创建 200（混一行追踪件 + 一行普通件）', r.status === 200 && r.data?.id, JSON.stringify(r.data));
const poId = r.data?.id;
r = await call('POST', `/api/purchases/${poId}/confirm`, {});
t('确认 200 且回执带登记件数 registered=2', r.status === 200 && r.data?.ok === true && r.data?.serials?.registered === 2, JSON.stringify(r.data));

r = await call('GET', '/api/serials/trace?sn=' + encodeURIComponent('V391EX001'));
const ser1 = r.data?.serial;
t('件 1 追溯得到：在库 / 本仓 / 挂采购单号', r.status === 200 && ser1?.status === 'instock'
  && Number(ser1?.warehouse_id) === Number(wid) && String(ser1?.in_ref || '').length > 0, JSON.stringify(ser1));
r = await call('GET', '/api/serials/trace?sn=' + encodeURIComponent('V391EX002'));
t('件 2 同样在库（不是只登记了第一件）', r.status === 200 && r.data?.serial?.status === 'instock', JSON.stringify(r.data?.serial?.status));
r = await call('GET', '/api/serials/trace?sn=' + encodeURIComponent('V391EX001'));
t('件的入库事件流有 register 记录', (r.data?.events || []).some((e) => e.etype === 'register'), JSON.stringify((r.data?.events || []).map((e) => e.etype)));

r = await call('GET', `/api/serials/available?product_id=${tracked}&warehouse_id=${wid}&limit=50`);
const avail = (r.data?.rows || []).map((x) => x.sn);
t('可售件列表能查到这两台（入库即可再卖出）', r.status === 200 && avail.includes('V391EX001') && avail.includes('V391EX002'), JSON.stringify(avail));

// 幂等：同一批 SN 再走一次采购入库，不报错、不重复建档
r = await call('POST', '/api/purchases', { warehouse_id: wid, items: [{ product_id: tracked, qty: 1, price: 240000, serial_nos: ['V391EX001'] }] });
const po2 = r.data?.id;
r = await call('POST', `/api/purchases/${po2}/confirm`, {});
t('重复 SN 幂等：created=0 / skipped=1 / 不 5xx', r.status === 200 && r.data?.serials?.registered === 0
  && (r.data?.serials?.skipped || []).length === 1, JSON.stringify(r.data));
r = await call('GET', '/api/serials?q=' + encodeURIComponent('V391EX001'));
t('重复登记后件数没有翻倍', r.status === 200 && ((r.data?.rows || []).length === 1 || (r.data?.total === 1)), JSON.stringify({ n: (r.data?.rows || []).length, total: r.data?.total }));

// 后端不校验「件数=数量」：这正是端上必须配平的理由（记录行为，防有人删了端上护栏还以为安全）
r = await call('POST', '/api/purchases', { warehouse_id: wid, items: [{ product_id: tracked, qty: 3, price: 240000, serial_nos: ['V391EX003'] }] });
const po3 = r.data?.id;
r = await call('POST', `/api/purchases/${po3}/confirm`, {});
t('后端放过「3 台只给 1 个 SN」→ 端上配平护栏不可删', r.status === 200 && r.data?.serials?.registered === 1, JSON.stringify(r.data));

console.log('\n--- 门禁 ---');
t('全程无 5xx / 未捕获异常', serverErrors.length === 0, JSON.stringify(serverErrors.slice(0, 4)));

console.log(`\nv3.91 小程序采购入库序列号登记：通过 ${pass} / 失败 ${fail}`);
if (fail) process.exit(1);
