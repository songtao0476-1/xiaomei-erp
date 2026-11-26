// v3.82 小程序业务单据四页（采购 / 退货 / 调拨 / 售后工单）真实接口契约
// 运行： node test/node/v382_weapp_docs.test.mjs
//
// v357 只做静态契约（路径存在、事件已定义、标签闭合）。本用例走真实 worker.fetch
// 造出五类单据后调列表接口，逐字段核对页面 JS 读取的响应结构：
//   · 正向：页面声明要读的关键字段，接口必须给
//   · 反向：页面 JS 里出现的每一个 x.<field>，必须能在该页调用的所有接口响应里找到
// 防止后端字段改名 / JOIN 别名调整后小程序静默显示空白（历史多次踩坑）。
import { readFileSync, existsSync } from 'node:fs';
import { makeD1, applyFullSchema } from './d1.mjs';
import * as S from '../../worker/src/store.js';
import worker from '../../worker/src/index.js';

let pass = 0, fail = 0;
const t = (n, c, extra = '') => {
  if (c) { pass++; console.log(`  ✅ ${n}`); }
  else { fail++; console.log(`  ❌ ${n} ${String(extra).slice(0, 300)}`); }
};
const read = p => readFileSync(new URL(p, import.meta.url), 'utf8');
const rowsOf = d => Array.isArray(d) ? d : (d?.rows || []);

const appJson = JSON.parse(read('../../weapp/app.json'));
const homeWxml = read('../../weapp/pages/home/home.wxml');
const homeJs = read('../../weapp/pages/home/home.js');
const PAGES = ['purchase', 'returns', 'transfers', 'services'];
// v3.88：purchase/returns/transfers 的明细行事件处理器委托给共享模块 utils/tradeCreate.js
// （经 Object.assign 并入 Page），校验事件定义时需一并纳入，否则误报未定义。
const EDITOR = read('../../weapp/utils/tradeCreate.js');
const JS = Object.fromEntries(PAGES.map(p => [p, read(`../../weapp/pages/${p}/${p}.js`) + '\n' + EDITOR]));
const WXML = Object.fromEntries(PAGES.map(p => [p, read(`../../weapp/pages/${p}/${p}.wxml`)]));

console.log('\n--- 1) 注册 / 四件套 / 首页入口（静态）---');
t('app.json 共 16 页（不写死总数，>= 16 防后续加页误报）', appJson.pages.length >= 16, String(appJson.pages.length));
for (const p of PAGES) {
  t(`app.json 注册 pages/${p}/${p}`, appJson.pages.includes(`pages/${p}/${p}`));
  t(`${p} 四件套齐全（js/wxml/wxss/json）`,
    ['js', 'wxml', 'wxss', 'json'].every(ext => existsSync(new URL(`../../weapp/pages/${p}/${p}.${ext}`, import.meta.url))));
  t(`${p} 复用 common.wxss`, WXML[p].includes('class="pg"') && read(`../../weapp/pages/${p}/${p}.wxss`).includes('common.wxss'));
}
for (const [fn, page] of [['goPurchase', 'purchase'], ['goReturns', 'returns'], ['goTransfers', 'transfers'], ['goServices', 'services']]) {
  t(`首页 ${fn} 入口（wxml + js 双边）`,
    homeWxml.includes(`bindtap="${fn}"`) && new RegExp(`${fn}\\s*\\(`).test(homeJs) && homeJs.includes(`/pages/${page}/${page}`));
}
for (const p of PAGES) {
  const handlers = [...WXML[p].matchAll(/bind(?:tap|change|input|confirm)="([A-Za-z_$][\w$]*)"/g)].map(m => m[1]);
  const missing = handlers.filter(h => !(new RegExp(`\\b${h}\\s*\\(`)).test(JS[p]));
  t(`${p} 所有 wxml 事件处理器在 js 中已定义`, missing.length === 0, JSON.stringify(missing));
  t(`${p} 具备筛选/详情/关闭处理`, ['onFilter', 'onDetail', 'closeDetail', 'noop'].every(h => new RegExp(`\\b${h}\\s*\\(`).test(JS[p])));
}
t('退货页具备销售/采购双 tab 切换', /\bonKind\s*\(/.test(JS.returns) && JS.returns.includes('/api/purchase-returns') && JS.returns.includes('/api/returns'));
t('调拨页额外取仓库字典做名称映射', JS.transfers.includes('/api/warehouses'));

console.log('\n--- 2) 造数 + 真实接口字段核对 ---');
const O = 77, db = makeD1();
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
    if (res.status >= 500) serverErrors.push(`${method} ${path} -> ${res.status}`);
    return { status: res.status, data };
  } catch (e) {
    serverErrors.push(`${method} ${path} -> THROW ${String(e && e.message || e).slice(0, 120)}`);
    return { status: 599, data: { throw: String(e && e.message || e) } };
  }
}
const uid = await S.createUser(db, { email: 'v382weapp@mbbm.asia', name: '小程序契约', biz_name: '', pass_hash: 'x' });
db.prepare('INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,created_at) VALUES(?,?,?,?,?,?,?)')
  .bind(O, '契约机械', 'company', uid, 'opened', Date.now(), Date.now()).run();
db.prepare('INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(?,?,?,?)')
  .bind(O, uid, 'owner', Date.now()).run();
const TOKEN = await S.createSession(db, uid, O);
const call = (m, p, b) => api(m, p, b, TOKEN);

const wid = await S.createWarehouse(db, O, '总仓', '');
const wid2 = await S.createWarehouse(db, O, '分仓', '');
const p1 = await S.createProduct(db, O, { name: '液压滤芯', unit: '个', sku: 'HF-10', sale_price: 50, cost_price: 30 });
const cid = await S.createParty(db, 'customers', O, { name: '甲机械厂', phone: '13800000000' });
const sid = await S.createParty(db, 'suppliers', O, { name: '乙配件', phone: '13900000000' });
for (const w of [wid, wid2]) {
  await db.prepare('INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)').bind(O, p1, w, 100).run();
}

const item = { product_id: p1, qty: 2, price: 30 };
let r = await call('POST', '/api/purchases', { warehouse_id: wid, supplier_id: sid, note: '契约采购', items: [item] });
t('造数：采购单创建成功', r.status === 200 && Number(r.data?.id) > 0, JSON.stringify(r.data));
r = await call('POST', '/api/returns', { warehouse_id: wid, customer_id: cid, reason: '质量问题', items: [{ ...item, price: 50 }] });
t('造数：销售退货创建成功', r.status === 200 && !r.data?.error, JSON.stringify(r.data));
r = await call('POST', '/api/purchase-returns', { warehouse_id: wid, supplier_id: sid, reason: '来料不良', items: [item] });
t('造数：采购退货创建成功', r.status === 200 && !r.data?.error, JSON.stringify(r.data));
r = await call('POST', '/api/transfers', { from_wh: wid, to_wh: wid2, note: '契约调拨', items: [{ product_id: p1, qty: 3 }] });
t('造数：调拨单创建成功', r.status === 200 && Number(r.data?.id) > 0, JSON.stringify(r.data));
r = await call('POST', '/api/service-orders', { customer_id: cid, warehouse_id: wid, fault_desc: '液压异常', tech: '张师傅', items: [] });
t('造数：售后工单创建成功', r.status === 200 && !r.data?.error, JSON.stringify(r.data));
r = await call('POST', '/api/service-orders', { customer_id: cid, fault_desc: '缺仓库' });
t('🔴 工单缺仓库返回 400 业务错误（此前 NOT NULL 冒泡成 500）', r.status === 400 && r.data?.error === 'warehouse_required', JSON.stringify(r.data));

const responses = {};
for (const path of ['/api/purchases?status=&page=1&pageSize=30', '/api/returns?status=&page=1&pageSize=30',
  '/api/purchase-returns?status=&page=1&pageSize=30', '/api/transfers?status=&page=1&pageSize=30',
  '/api/warehouses', '/api/service-orders?status=&page=1&pageSize=20']) {
  const res = await call('GET', path);
  responses[path] = res;
  t(`接口可用 ${path.split('?')[0]}`, res.status === 200 && !res.data?.error, JSON.stringify(res.data).slice(0, 160));
}
t('五类单据列表均有数据', [
  '/api/purchases?status=&page=1&pageSize=30', '/api/returns?status=&page=1&pageSize=30',
  '/api/purchase-returns?status=&page=1&pageSize=30', '/api/transfers?status=&page=1&pageSize=30',
  '/api/service-orders?status=&page=1&pageSize=20',
].every(p => rowsOf(responses[p].data).length > 0));

// 每个页面：把它调用的所有列表接口的首行合并成字段全集，再反查 JS 里的 x.<field>
const PAGE_PATHS = {
  purchase: ['/api/purchases?status=&page=1&pageSize=30'],
  returns: ['/api/returns?status=&page=1&pageSize=30', '/api/purchase-returns?status=&page=1&pageSize=30'],
  transfers: ['/api/transfers?status=&page=1&pageSize=30', '/api/warehouses'],
  services: ['/api/service-orders?status=&page=1&pageSize=20'],
};
const KEY_FIELDS = {
  purchase: ['code', 'supplier_name', 'warehouse_name', 'total', 'status', 'created_at'],
  returns: ['code', 'customer_name', 'supplier_name', 'warehouse_name', 'total', 'status', 'source_code'],
  transfers: ['code', 'from_wh', 'to_wh', 'items_qty', 'status', 'created_at', 'id', 'name'],
  services: ['code', 'customer_name', 'fault_desc', 'tech', 'total', 'status', 'created_at'],
};
for (const p of PAGES) {
  const union = {};
  for (const path of PAGE_PATHS[p]) Object.assign(union, rowsOf(responses[path].data)[0] || {});
  for (const f of KEY_FIELDS[p]) {
    t(`${p}：接口提供关键字段 ${f}`, f in union && JS[p].includes(`x.${f}`), `字段=${f} 响应有=${f in union} JS引用=${JS[p].includes(`x.${f}`)}`);
  }
  // 只取 rows.map((x) => ({...})) 映射段里的 x.<field>：reduce/forEach 里的 x 是页面自己的对象，不算接口字段
  const start = JS[p].indexOf('rows.map((x) => ({');
  const end = JS[p].indexOf('}));', start);
  const mapSeg = start >= 0 && end > start ? JS[p].slice(start, end) : '';
  const refs = [...new Set([...mapSeg.matchAll(/\bx\.([A-Za-z_][\w$]*)/g)].map(m => m[1]))];
  t(`${p} 映射段可提取（用例自身有效性）`, refs.length > 0, String(refs.length));
  const ghost = refs.filter(f => !(f in union));
  t(`🔴 ${p}：页面未读取任何接口不给的字段（防静默空白）`, ghost.length === 0, JSON.stringify({ ghost, unionKeys: Object.keys(union).slice(0, 24) }));
}

console.log('\n--- 3) 状态筛选按真实状态值生效 ---');
const purchaseAll = rowsOf(responses['/api/purchases?status=&page=1&pageSize=30'].data);
const st = purchaseAll[0]?.status || 'draft';
r = await call('GET', '/api/purchases?status=' + st + '&page=1&pageSize=30');
t('采购单按状态筛选返回同状态记录', r.status === 200 && rowsOf(r.data).every(x => x.status === st), JSON.stringify(r.data).slice(0, 180));
r = await call('GET', '/api/purchases?status=__none__&page=1&pageSize=30');
t('不存在的状态返回空列表（不报错）', r.status === 200 && rowsOf(r.data).length === 0, JSON.stringify(r.data).slice(0, 160));
r = await call('GET', '/api/service-orders?status=progress&page=1&pageSize=20');
t('工单状态筛选接口可用', r.status === 200 && !r.data?.error, JSON.stringify(r.data).slice(0, 160));
r = await call('GET', '/api/warehouses');
t('仓库字典含 id/name 供调拨页映射', r.status === 200 && rowsOf(r.data).length === 2 && rowsOf(r.data).every(x => x.id && x.name), JSON.stringify(r.data).slice(0, 200));

console.log('\n--- 4) 状态筛选值与后端真实状态对齐 ---');
const STATUS_CASES = [
  ['purchase', '/api/purchases?status=&page=1&pageSize=30'],
  ['returns', '/api/returns?status=&page=1&pageSize=30'],
  ['transfers', '/api/transfers?status=&page=1&pageSize=30'],
  ['services', '/api/service-orders?status=&page=1&pageSize=20'],
];
for (const [page, path] of STATUS_CASES) {
  const st = rowsOf(responses[path].data)[0]?.status || '';
  const tabs = [...WXML[page].matchAll(/data-v="([a-z_]+)"/g)].map(m => m[1]);
  t(`🔴 ${page} 实际状态 ${st} 在页面筛选项中（防筛选恒空）`, !!st && tabs.includes(st), JSON.stringify({ st, tabs }));
  const labels = [...JS[page].matchAll(/^\s*([a-z_]+):\s*'/gm)].map(m => m[1]);
  t(`${page} 状态映射覆盖实际状态 ${st}`, JS[page].includes(st + ": '"), JSON.stringify(labels.slice(0, 12)));
}
r = await call('GET', '/api/service-orders?status=open&page=1&pageSize=20');
t('🔴 工单「待处理」按后端 open 筛选有数据（页面一度误用 pending）', r.status === 200 && rowsOf(r.data).length > 0, JSON.stringify(r.data).slice(0, 200));

console.log('\n--- 门禁 ---');
t('全程无 5xx / 未捕获异常', serverErrors.length === 0, JSON.stringify(serverErrors.slice(0, 4)));

console.log(`\nv3.82 小程序业务单据四页契约：通过 ${pass} / 失败 ${fail}`);
if (fail) process.exit(1);
