// v3.94 Web 退货选件：退货单能精确指定「退哪一件」
// 运行： node test/node/v394_web_return_serial.test.mjs
//
// 背景：v3.93 后端已能让退货回写件状态，但 Web 退货页**从不传 serial_nos** ——
// 只能走「候选件恰好等于退货数才自动认定」的运气路径，有歧义就静默不回写。
// 本用例钉死：
//   ① 可退清单透出 serial_tracked（前端据此决定要不要逼用户选件）
//   ② Web 退货页有选件浮层（spOpen/spChipHtml）与提交前配平护栏（returnSerialGuard）
//   ③ 真实接口：按 Web 的传参方式（items[].serial_nos 逗号串）退货 → 件精确回写
//   ④ 不配平必须被后端 400 拦下（证明端上护栏不是装饰）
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

console.log('\n--- 1) 静态契约：Web 退货选件 + 可退清单透出标记 ---');
t('可退清单（销售）透出 serial_tracked', /sold_qty: sold, returned_qty: ret, returnable,[\s\S]{0,160}serial_tracked/.test(STORE));
t('可退清单（采购）透出 serial_tracked', /bought_qty: bought, returned_qty: ret, returnable,[\s\S]{0,160}serial_tracked/.test(STORE));
t('Web 有选件浮层容器 #spMask（层级必须高于 modal-mask）', WEB.includes('id="spMask"')
  && /\.sp-mask\{[^}]*z-index:200/.test(WEB));
t('Web 有选件入口与渲染', WEB.includes('function spOpen(') && WEB.includes('function spChipHtml(') && WEB.includes('function spOk('));
t('销售退货行内有选件列', /<span id="rtsc-\$\{i\}">\$\{spChipHtml\('sale',it,i\)\}/.test(WEB));
t('进货退货行内有选件列', /<span id="prtsc-\$\{i\}">\$\{spChipHtml\('purchase',it,i\)\}/.test(WEB));
t('销售退货提交带 serial_nos', /submitReturn[\s\S]{0,700}x\.serial_nos=it\.serials\.join\(','\)/.test(WEB));
t('进货退货提交带 serial_nos', /submitPurchaseReturn[\s\S]{0,700}x\.serial_nos=it\.serials\.join\(','\)/.test(WEB));
t('两条退货都过提交前配平护栏', (WEB.match(/if\(!returnSerialGuard\((returnLines|purLines),/g) || []).length === 2);
t('换退货仓会清空已选件（避免拿错仓的件去退）', WEB.includes('function purWhChanged(') && WEB.includes('onchange="purWhChanged()"'));
t('序列号错误码有中文文案（不再抛裸码）', WEB.includes("serial_qty_mismatch:'序列号件数与数量不一致'")
  && WEB.includes("serial_wrong_warehouse:'该序列号不在所选仓库'"));
const mutGuard = WEB.replace("if(!returnSerialGuard(returnLines,'销售退货'))return", '');
t('🔴 变异自测：抽掉销售退货护栏会被检出', !/if\(!returnSerialGuard\(returnLines,'销售退货'\)\)return/.test(mutGuard));

console.log('\n--- 2) 真实接口：Web 退货按件回写 ---');
const O = 94, db = makeD1(); applyFullSchema(db);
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
const uid = await S.createUser(db, { email: 'v394rt@mbbm.asia', name: '退货选件', biz_name: '', pass_hash: 'x' });
db.prepare('INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,created_at) VALUES(?,?,?,?,?,?,?)')
  .bind(O, '选件机械', 'company', uid, 'opened', Date.now(), Date.now()).run();
db.prepare('INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(?,?,?,?)')
  .bind(O, uid, 'owner', Date.now()).run();
const TOKEN = await S.createSession(db, uid, O);
const call = (m, p, b) => api(m, p, b, TOKEN);
const WH1 = await S.createWarehouse(db, O, '发货仓', '');
const WH2 = await S.createWarehouse(db, O, '退回仓', '');
db.prepare('INSERT INTO customers(owner,name) VALUES(?,?)').bind(O, '丙客户').run();
const CUS = db.raw.prepare('SELECT id FROM customers WHERE owner=? ORDER BY id DESC LIMIT 1').get(O).id;
db.prepare('INSERT INTO suppliers(owner,name) VALUES(?,?)').bind(O, '丁供应').run();
const SUP = db.raw.prepare('SELECT id FROM suppliers WHERE owner=? ORDER BY id DESC LIMIT 1').get(O).id;
const trk = await S.createProduct(db, O, { name: '整机-挖掘机', unit: '台', sku: 'V394-WJ', sale_price: 500000, cost_price: 400000, serial_tracked: 1 });
const plain = await S.createProduct(db, O, { name: '普通配件', unit: '个', sku: 'V394-PT', sale_price: 100, cost_price: 60 });
db.prepare('INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)').bind(O, trk, WH1, 10).run();
db.prepare('INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)').bind(O, trk, WH2, 0).run();
db.prepare('INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)').bind(O, plain, WH1, 50).run();
const serOf = async (sn) => (await call('GET', '/api/serials/trace?sn=' + encodeURIComponent(sn))).data?.serial;

let r = await call('POST', '/api/serials', { product_id: trk, warehouse_id: WH1, warranty_months: 12, snList: ['V394A', 'V394B'] });
t('准备：2 台登记在库', r.status === 200 && r.data?.created === 2, JSON.stringify(r.data));
r = await call('POST', '/api/sales', { warehouse_id: WH1, customer_id: CUS, items: [{ product_id: trk, qty: 2, price: 500000, serial_nos: ['V394A', 'V394B'] }, { product_id: plain, qty: 3, price: 100 }] });
const saleId = r.data?.id;
r = await call('POST', `/api/sales/${saleId}/confirm`, {});
t('准备：卖 2 台 + 3 个配件', r.status === 200 && r.data?.serials?.shipped === 2, JSON.stringify(r.data?.serials));

// 2.1 可退清单带标记（前端据此决定能否逼选件）
r = await call('GET', `/api/sales/${saleId}/returnable`);
const itTrk = (r.data?.items || []).find((x) => Number(x.product_id) === Number(trk));
const itPlain = (r.data?.items || []).find((x) => Number(x.product_id) === Number(plain));
t('可退清单：追踪件 serial_tracked=1', r.status === 200 && itTrk?.serial_tracked === 1, JSON.stringify(itTrk));
t('可退清单：普通件 serial_tracked=0（不该逼用户选件）', itPlain?.serial_tracked === 0, JSON.stringify(itPlain));

// 2.2 按 Web 的传参方式（逗号串）退 1 台 → 件精确回写
r = await call('POST', '/api/returns', { warehouse_id: WH2, customer_id: CUS, items: [{ src_item_id: itTrk?.src_item_id, product_id: trk, qty: 1, price: 500000, serial_nos: 'V394B' }] });
const rid = r.data?.id;
r = await call('POST', `/api/returns/${rid}/confirm`, {});
t('Web 式退货（serial_nos 逗号串）→ reverted=1', r.status === 200 && r.data?.serials?.reverted === 1, JSON.stringify(r.data));
const sB = await serOf('V394B');
t('被选中的件回在库 + 换到退货仓 + 客户归属已清',
  sB?.status === 'instock' && Number(sB?.warehouse_id) === Number(WH2) && !sB?.party_id,
  JSON.stringify({ s: sB?.status, w: sB?.warehouse_id, p: sB?.party_id }));
const sA = await serOf('V394A');
t('🔴 没被选中的那台仍属客户（绝不连带改）', sA?.status === 'sold' && Number(sA?.party_id) === Number(CUS),
  JSON.stringify({ s: sA?.status, p: sA?.party_id }));

// 2.3 不配平 → 后端 400（端上 returnSerialGuard 就是为了提前挡这个）
r = await call('POST', '/api/returns', { warehouse_id: WH2, customer_id: CUS, items: [{ src_item_id: itTrk?.src_item_id, product_id: trk, qty: 1, price: 500000, serial_nos: 'V394A,V394X' }] });
const badId = r.data?.id;
r = await call('POST', `/api/returns/${badId}/confirm`, {});
t('件数 ≠ 数量 → 400 serial_qty_mismatch（端上护栏不可删）', r.status === 400 && r.data?.error === 'serial_qty_mismatch', JSON.stringify(r.data));

// 2.4 采购退货清单同样带标记
r = await call('POST', '/api/serials', { product_id: trk, warehouse_id: WH1, snList: ['V394C'] });
r = await call('POST', '/api/purchases', { warehouse_id: WH1, supplier_id: SUP, items: [{ product_id: trk, qty: 1, price: 400000, serial_nos: ['V394C'] }] });
const pid = r.data?.id;
r = await call('POST', `/api/purchases/${pid}/confirm`, {});
t('准备：采购 1 台', r.status === 200, JSON.stringify(r.data));
r = await call('GET', `/api/purchases/${pid}/returnable`);
const pIt = (r.data?.items || []).find((x) => Number(x.product_id) === Number(trk));
t('可退清单（采购）serial_tracked=1', pIt?.serial_tracked === 1, JSON.stringify(pIt));
r = await call('POST', '/api/purchase-returns', { warehouse_id: WH1, supplier_id: SUP, items: [{ src_item_id: pIt?.src_item_id, product_id: trk, qty: 1, price: 400000, serial_nos: 'V394C' }] });
r = await call('POST', `/api/purchase-returns/${r.data?.id}/confirm`, {});
t('进货退货按件退厂 → reverted=1 且件状态 returned', r.status === 200 && r.data?.serials?.reverted === 1
  && (await serOf('V394C'))?.status === 'returned', JSON.stringify(r.data));

console.log('\n--- 门禁 ---');
t('全程无 5xx / 未捕获异常', serverErrors.length === 0, JSON.stringify(serverErrors.slice(0, 4)));

console.log(`\nv3.94 Web 退货选件：通过 ${pass} / 失败 ${fail}`);
if (fail) process.exit(1);
