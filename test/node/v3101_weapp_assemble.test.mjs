// v3.101 小程序组装/拆卸单：把 v3.100 的整机件联动能力带到移动端
// 运行： node test/node/v3101_weapp_assemble.test.mjs
//
// 缺口：v3.100 做完后端 + Web 选件后，小程序/安卓都没有组装拆卸屏 ——
// 手机端只能干看着，或者 API 直调走「不选件只告警」路径，件状态永远不回写。
// 本用例钉死：
//   ① 方向语义：组装父件产出/子件耗用，拆卸反过来（与后端 planAssembleSerials、Web asmSerialRows 三处一致）
//   ② 耗用只从本仓在库件勾、产出只手输新 SN，两种模式不混用
//   ③ 换类型/换仓清空旧选件、界面强制选满、非追踪件不传 serial_nos
//   ④ 确认回执接 receiptWarn（后端 warnings 不能被「已确认」盖掉）
//   ⑤ 真实 fetch：小程序实际会发的 payload 能被后端正确落库/回读/过账
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { makeD1, applyFullSchema } from './d1.mjs';
import * as S from '../../worker/src/store.js';
import worker from '../../worker/src/index.js';

let pass = 0, fail = 0;
const t = (n, c, extra = '') => {
  if (c) { pass++; console.log(`  ✅ ${n}`); }
  else { fail++; console.log(`  ❌ ${n} ${String(extra).slice(0, 300)}`); }
};
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const require = createRequire(import.meta.url);
const wxUtil = require('../../weapp/utils/util.js');

const APP = JSON.parse(read('../../weapp/app.json'));
const PAGE_JSON = JSON.parse(read('../../weapp/pages/assemble/assemble.json'));
const JS = read('../../weapp/pages/assemble/assemble.js');
const WXML = read('../../weapp/pages/assemble/assemble.wxml');
const WXSS = read('../../weapp/pages/assemble/assemble.wxss');
const HOME_JS = read('../../weapp/pages/home/home.js');
const HOME_WXML = read('../../weapp/pages/home/home.wxml');

console.log('\n--- 1) 页面注册与入口 ---');
t('app.json 注册 pages/assemble/assemble', APP.pages.indexOf('pages/assemble/assemble') >= 0, JSON.stringify(APP.pages));
t('四件套齐全（js/wxml/wxss/json）', JS.length > 2000 && WXML.length > 1000 && WXSS.length > 1000 && !!PAGE_JSON.navigationBarTitleText);
t('首页 goAssemble 用 navigateTo（非 tabBar 页）',
  /goAssemble\(\) \{ wx\.navigateTo\(\{ url: '\/pages\/assemble\/assemble' \}\); \}/.test(HOME_JS));
t('首页有可点的组装拆卸入口', /bindtap="goAssemble"/.test(HOME_WXML) && /组装拆卸/.test(HOME_WXML));
t('页面标题是组装 / 拆卸', /组装/.test(PAGE_JSON.navigationBarTitleText) && /拆卸/.test(PAGE_JSON.navigationBarTitleText));

console.log('\n--- 2) 方向语义（真实执行模块里的 snMode，不只看字符串） ---');
const modeSrc = JS.match(/function snMode\(type, key\) \{[\s\S]*?\n\}/);
const normSrc = JS.match(/function normSns\(text\) \{[\s\S]*?\n\}/);
t('能取出 snMode / normSns 源码', !!modeSrc && !!normSrc);
const snMode = modeSrc ? new Function(modeSrc[0] + '\nreturn snMode;')() : () => 'missing';
const normSns = normSrc ? new Function(normSrc[0] + '\nreturn normSns;')() : () => [];
t('组装：父件产出 / 子件耗用',
  snMode('assemble', 'parent') === 'produce' && snMode('assemble', '0') === 'consume');
t('拆卸：父件耗用 / 子件产出',
  snMode('disassemble', 'parent') === 'consume' && snMode('disassemble', '0') === 'produce');
t('变异自测：把组装分支反过来会被测出', (() => {
  const bad = modeSrc[0].replace("return isParent ? 'produce' : 'consume';", "return isParent ? 'consume' : 'produce';");
  const fn = new Function(bad + '\nreturn snMode;')();
  return fn('assemble', 'parent') === 'consume' && snMode('assemble', 'parent') === 'produce';
})());
t('SN 规范化与后端同口径：大写 / 多分隔符 / 去重',
  JSON.stringify(normSns(' a-1, a-2；A-1\n a-3  ')) === JSON.stringify(['A-1', 'A-2', 'A-3']),
  JSON.stringify(normSns(' a-1, a-2；A-1\n a-3  ')));
t('openSn 用 snMode 决定弹层模式', /const mode = snMode\(this\.data\.type, key\);/.test(JS));
t('组装/拆卸方向文案写在界面上（避免按父件/子件列名猜）',
  /type==='assemble'\?'产出新件':'耗用旧件'/.test(WXML)
  && /type==='assemble'\?'耗用旧件':'产出新件'/.test(WXML));
t('切换类型会改写提示文案', /snTip: type === 'assemble'/.test(JS));

console.log('\n--- 3) 选件交互：不混用 / 不猜件 / 不串仓 ---');
t('耗用只查本仓在库件（status=instock + product_id + warehouse_id）',
  /\/api\/serials\/available\?product_id=' \+ pid \+ '&warehouse_id=' \+ wh\.id \+ '&status=instock&limit=200'/.test(JS));
t('产出绝不允许选在库件（注释写明会撞号）', /产出绝不允许选在库件（必撞号）/.test(JS));
t('耗用走勾选列表 / 产出走手输 textarea',
  /wx:if="\{\{snMode==='produce'\}\}"/.test(WXML) && /<textarea/.test(WXML)
  && /<scroll-view wx:else/.test(WXML) && /class="sitem \{\{item\.on\?'on':''\}\}"/.test(WXML));
t('每行 on 标记由 JS 预计算（wxml 不用不可靠的 indexOf）',
  /on: sns\.indexOf\(x\.sn\) >= 0/.test(JS) && /Object\.assign\(\{\}, x, \{ on: sel\.indexOf\(x\.sn\) >= 0 \}\)/.test(JS));
t('选满才允许确定（耗用）', /if \(sel\.length !== need\) \{ wx\.showModal/.test(JS));
t('选满才允许确定（产出，且重复去重后要重新计数）',
  /if \(arr\.length !== need\) \{[\s\S]{0,240}?重复或格式不对会自动去重/.test(JS));
t('保存前 serialShort 阻断（界面强制选满，后端兼容 API 直调）',
  /if \(this\.data\.serialShort > 0\) \{[\s\S]{0,220}?整机件未配平/.test(JS));
t('recalc 预计算 showSn / serialOk / hasTracked（wxml 不做复杂表达式）',
  /showSn/.test(JS) && /hasTracked/.test(JS) && /wx:if="\{\{hasTracked\}\}"/.test(WXML) && /wx:if="\{\{l\.showSn\}\}"/.test(WXML));
t('非追踪件不显示整机件入口', /const showSn = !!\(l\.tracked && l\.product_id && need > 0\)/.test(JS));
t('父件未填数量时不显示「需 件」的空选件行',
  /const parentShowSn = !!\(this\.data\.parentTracked && pq > 0\)/.test(JS)
  && /wx:if="\{\{parentShowSn\}\}"/.test(WXML));
t('提交时只有追踪件带 serial_nos', /if \(l\.tracked\) it\.serial_nos = l\.sns \|\| \[\];/.test(JS)
  && /if \(this\.data\.parentTracked\) body\.parent_serial_nos/.test(JS));
t('提交字段名与后端契约一致', /parent_product_id: parent\.id, parent_qty: pq/.test(JS)
  && /type: this\.data\.type, warehouse_id: wh\.id/.test(JS));
t('前端先挡父件作为子件 / 子件重复（少一次白跑的 400）',
  /父件不能同时作为子件/.test(JS) && /子件商品不能重复/.test(JS));
const TYPE_FN = JS.slice(JS.indexOf('onTypeChange(e) {'), JS.indexOf('onWhChange(e) {'));
const WH_FN = JS.slice(JS.indexOf('onWhChange(e) {'), JS.indexOf('onParentChange(e) {'));
t('换类型与换仓都清空旧选件（方向/仓变了旧件必错）',
  /this\.clearAllSns\(\);/.test(TYPE_FN) && /this\.clearAllSns\(\);/.test(WH_FN),
  JSON.stringify({ typeFn: TYPE_FN.slice(-120), whFn: WH_FN.slice(-120) }));
t('变异自测：删掉换类型的 clearAllSns 调用会被抓到', (() => {
  const bad = TYPE_FN.replace('    this.clearAllSns();\n', '');
  return !/this\.clearAllSns\(\);/.test(bad) && /this\.clearAllSns\(\);/.test(TYPE_FN);
})());
t('扫码写入：耗用只认候选清单里的件', /该件不在本仓在库清单里/.test(JS) && /wx\.scanCode/.test(JS));

console.log('\n--- 4) 详情 / 确认 / 回执 ---');
t('列表带 type/status 过滤（接口真实支持这两个参数）',
  /\/api\/assemble-orders\?status=' \+ this\.data\.filter \+ '&type=' \+ this\.data\.typeFilter/.test(JS));
t('详情展示父件与子件各自的整机件 + 方向标签',
  /parentSnText/.test(WXML) && /item\.snText/.test(WXML) && /parentSnLabel/.test(JS) && /snLabel/.test(JS));
t('详情按 parent_serial_tracked / serial_tracked 决定是否展示',
  /Number\(d\.parent_serial_tracked\) === 1/.test(JS) && /Number\(it\.serial_tracked\) === 1/.test(JS));
t('确认不可逆：先二次弹窗再发请求', /title: '确认过账'/.test(JS) && /操作不可撤销/.test(JS));
t('确认回执接 receiptWarn（不吞 warnings / serials.warnings）',
  /const \{ ensureLogin, toast, receiptWarn \} = require\('\.\.\/\.\.\/utils\/util\.js'\)/.test(JS)
  && /const warn = receiptWarn\(r\);/.test(JS) && /⚠ ' \+ warn/.test(JS));
const SUBMIT_FN = JS.slice(JS.indexOf('async onSubmit()'));
t('保存只建草稿，不偷偷过账（过账在详情里单独确认）',
  /api\.post\('\/api\/assemble-orders', body\)/.test(SUBMIT_FN) && !/\/confirm/.test(SUBMIT_FN));
t('草稿可删除（仅 draft 显示按钮）', /api\.del\('\/api\/assemble-orders\/'/.test(JS)
  && /wx:if="\{\{detail\.status==='draft'\}\}"/.test(WXML));

console.log('\n--- 5) 真实接口：小程序会发的 payload 与它依赖的回读契约 ---');
const O = 101, db = makeD1(); applyFullSchema(db);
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
const uid = await S.createUser(db, { email: 'v3101rt@mbbm.asia', name: '小程序组装', biz_name: '', pass_hash: 'x' });
db.prepare('INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,created_at) VALUES(?,?,?,?,?,?,?)')
  .bind(O, 'BOM 机械', 'company', uid, 'opened', Date.now(), Date.now()).run();
db.prepare('INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(?,?,?,?)')
  .bind(O, uid, 'owner', Date.now()).run();
const TOKEN = await S.createSession(db, uid, O);
const call = (m, p, b) => api(m, p, b, TOKEN);
const WH = await S.createWarehouse(db, O, '手机 BOM 仓', '');
const parent = await S.createProduct(db, O, { name: '整机-装载机', unit: '台', sku: 'V3101-P', sale_price: 600000, cost_price: 300000, serial_tracked: 1 });
const child = await S.createProduct(db, O, { name: '整机-发动机总成', unit: '台', sku: 'V3101-C', sale_price: 80000, cost_price: 50000, serial_tracked: 1 });
const plain = await S.createProduct(db, O, { name: '螺栓', unit: '个', sku: 'V3101-LS', sale_price: 2, cost_price: 1 });
const inv = (pid, q) => db.prepare('INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)').bind(O, pid, WH, q).run();
inv(child, 10); inv(plain, 100); inv(parent, 0);
const statusOf = (sn) => db.raw.prepare('SELECT status, product_id FROM product_serials WHERE owner=? AND sn=?').get(O, sn);

let r = await call('POST', '/api/serials', { product_id: child, warehouse_id: WH, snList: ['W-01', 'W-02', 'W-03'] });
t('准备：3 台子件登记在库', r.status === 200 && r.data?.created === 3, JSON.stringify(r.data));
r = await call('GET', '/api/serials/available?product_id=' + child + '&warehouse_id=' + WH + '&status=instock&limit=200');
t('🔴 选件接口返回小程序要的 sn / warehouse_name',
  r.status === 200 && r.data?.rows?.length === 3 && !!r.data.rows[0].sn && 'warehouse_name' in r.data.rows[0],
  JSON.stringify(r.data?.rows?.[0]));

// 模拟小程序组装页 onSubmit 构造的 body（产出手输 / 耗用勾选 / 非追踪件不传）
const wxPayload = {
  type: 'assemble', warehouse_id: WH, parent_product_id: parent, parent_qty: 2, note: '手机端组装',
  parent_serial_nos: ['NEW-01', 'NEW-02'],
  items: [{ product_id: child, qty: 2, serial_nos: ['W-01', 'W-02'] }, { product_id: plain, qty: 4 }],
};
r = await call('POST', '/api/assemble-orders', wxPayload);
const oid = r.data?.id;
t('小程序 payload 落库成功（草稿）', r.status === 200 && oid > 0, JSON.stringify(r.data));
r = await call('GET', '/api/assemble-orders?status=draft&type=assemble&page=1&pageSize=30');
t('列表按 status=draft & type=assemble 能查到该单',
  r.status === 200 && (r.data?.rows || []).some((x) => x.id === oid), JSON.stringify(r.data?.rows?.length));
r = await call('GET', '/api/assemble-orders/' + oid);
t('🔴 详情回读 parent_serial_nos 是数组（小程序 join 依赖）',
  Array.isArray(r.data?.parent_serial_nos) && r.data.parent_serial_nos.join(',') === 'NEW-01,NEW-02',
  JSON.stringify(r.data?.parent_serial_nos));
t('🔴 详情回读子件 serial_nos 是数组 + 透出 serial_tracked',
  Array.isArray(r.data?.items?.[0]?.serial_nos) && r.data.items[0].serial_nos.join(',') === 'W-01,W-02'
  && Number(r.data.items[0].serial_tracked) === 1, JSON.stringify(r.data?.items?.[0]));
t('详情透出 parent_serial_tracked（小程序判断是否展示父件整机件）',
  Number(r.data?.parent_serial_tracked) === 1, String(r.data?.parent_serial_tracked));
t('非追踪件回读为空数组（不会渲染出假的整机件入口）',
  Array.isArray(r.data?.items?.[1]?.serial_nos) && r.data.items[1].serial_nos.length === 0);

r = await call('POST', `/api/assemble-orders/${oid}/confirm`, {});
t('确认过账成功，回执带 serials', r.status === 200 && r.data?.serials?.consumed === 2 && r.data?.serials?.registered === 2,
  JSON.stringify(r.data));
t('耗用件 → consumed / 产出件 → 在库',
  statusOf('W-01')?.status === 'consumed' && statusOf('W-02')?.status === 'consumed'
  && statusOf('NEW-01')?.status === 'instock');
t('选满时回执无 warnings，receiptWarn 不误报',
  !r.data?.warnings && wxUtil.receiptWarn(r.data) === null, JSON.stringify(r.data?.warnings));

// 拆卸：小程序切换 type 后构造的 payload（方向反过来）
const wxPayload2 = {
  type: 'disassemble', warehouse_id: WH, parent_product_id: parent, parent_qty: 1, note: '手机端拆卸',
  parent_serial_nos: ['NEW-01'], items: [{ product_id: child, qty: 1, serial_nos: ['W-04'] }],
};
r = await call('POST', '/api/assemble-orders', wxPayload2);
t('拆卸草稿落库成功', r.status === 200 && r.data?.id > 0, JSON.stringify(r.data));
r = await call('POST', `/api/assemble-orders/${r.data.id}/confirm`, {});
t('🔴 拆卸方向正确（父件被耗用 / 子件拆出在库）',
  r.status === 200 && statusOf('NEW-01')?.status === 'consumed' && statusOf('W-04')?.status === 'instock',
  JSON.stringify(r.data));

// API 直调不选件：后端只告警，小程序 receiptWarn 必须能把告警翻成中文
r = await call('POST', '/api/assemble-orders', {
  type: 'assemble', warehouse_id: WH, parent_product_id: parent, parent_qty: 1,
  items: [{ product_id: child, qty: 1 }],
});
const noSnId = r.data?.id;
r = await call('POST', `/api/assemble-orders/${noSnId}/confirm`, {});
t('未选件照常过账但回 warnings（不阻断单据）', r.status === 200 && Array.isArray(r.data?.warnings) && r.data.warnings.length > 0,
  JSON.stringify(r.data?.warnings));
t('🔴 receiptWarn 真的能吃出组装回执里的告警（不会只 toast「已确认」）',
  typeof wxUtil.receiptWarn(r.data) === 'string' && wxUtil.receiptWarn(r.data).length > 0,
  JSON.stringify(wxUtil.receiptWarn(r.data)));
t('未选件不自动认领（第 3 台仍在库）', statusOf('W-03')?.status === 'instock');

// 小程序详情里的「删除草稿」按钮
r = await call('POST', '/api/assemble-orders', {
  type: 'assemble', warehouse_id: WH, parent_product_id: parent, parent_qty: 1, items: [{ product_id: plain, qty: 1 }],
});
const delId = r.data?.id;
r = await call('DELETE', '/api/assemble-orders/' + delId);
t('删除草稿接口可用（小程序有按钮）', r.status === 200 && r.data?.ok === true, JSON.stringify(r.data));
r = await call('GET', '/api/assemble-orders/' + delId);
t('删除后详情 404', r.status === 404, String(r.status));

t('无 5xx / 异常抛出', serverErrors.length === 0, JSON.stringify(serverErrors));

console.log(`\n通过 ${pass} / 失败 ${fail}`);
if (fail) process.exitCode = 1;
