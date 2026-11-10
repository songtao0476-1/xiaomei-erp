// v3.100 组装/拆卸整机件联动：耗用旧件 → consumed，产出新件 → 登记 instock
// 运行： node test/node/v3100_assemble_serial.test.mjs
//
// 修的真缺陷：confirmAssembleOrder 只按 BOM 改 inventory + stock_logs，
// product_serials 一行不动 —— 组装把子件耗用掉，那些件还挂「在库」能被再卖一次；
// 产出的父件账上多 N 台，却一件整机都选不出来（开单直接卡住）。
//
// 🔴 与 v3.98 库存调整同纪律：**一律不自动认领**。BOM 只说明「用了几台」，
//    不说明「用了哪几台」，替人选件会把真在库的机器误置为已耗用。
// 本用例钉死：
//   ① 纯读规划在改库存**之前**，不合法 400 且库存与件一分不动
//   ② 方向语义：组装父件=产出/子件=耗用，拆卸反过来
//   ③ 未选件只告警照常过账（不阻断单据、不猜件）
//   ④ 路由原样透出 serials/warnings（白名单 {ok:true} 是第四次同类 bug）
//   ⑤ Web 前端强制选满、四端字典同步、其余确认回执不再被吞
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
const STORE = read('../../worker/src/store.js');
const IDX = read('../../worker/src/index.js');
const WEB = read('../../web/index.html');
const SCHEMA = read('../../worker/schema.sql');
const MIG = read('../../worker/schema_migrations/043_assemble_serial_nos.sql');
const WXS = read('../../weapp/utils/dict.wxs');
const WXSER = read('../../weapp/pages/serials/serials.js');
const ANDROID = read('../../android/app/src/main/java/com/xiaomei/erp/ScreenSerial.java');

console.log('\n--- 1) 静态契约：状态机 / 两段式 / 迁移 / 路由回执 ---');
t('状态机新增 consumed（已耗用）且 instock 可跃迁到它',
  /consumed:\s*'已耗用'/.test(STORE)
  && /instock:\s*\[[^\]]*'consumed'\]/.test(STORE));
t('consumed 只能回在库或报废（不可直接销售）',
  /consumed:\s*\['instock', 'scrap'\]/.test(STORE));
t('新增 etype consume（耗用）', /consume: '耗用'/.test(STORE));
t('不复用 installed / scrap 承担耗用语义（注释写明理由）',
  /不复用 installed/.test(STORE) && /污染报废统计/.test(STORE));

const CONFIRM_FN = STORE.slice(STORE.indexOf('export async function confirmAssembleOrder'), STORE.indexOf('export async function addIncome'));
t('🔴 规划在库存批之前、执行在库存批之后',
  CONFIRM_FN.indexOf('planAssembleSerials') > 0
  && CONFIRM_FN.indexOf('await db.batch(stmts)') > CONFIRM_FN.indexOf('planAssembleSerials')
  && CONFIRM_FN.indexOf('commitAssembleSerials') > CONFIRM_FN.indexOf('await db.batch(stmts)'),
  JSON.stringify({ plan: CONFIRM_FN.indexOf('planAssembleSerials'), batch: CONFIRM_FN.indexOf('await db.batch(stmts)'), commit: CONFIRM_FN.indexOf('commitAssembleSerials') }));
t('plan 出错立即返回（库存一分不动）', /if \(splan\.error\) return splan;/.test(CONFIRM_FN));
t('确认结果透出 serials 与 warnings', /serials: \{ consumed: sres\.consumed/.test(CONFIRM_FN) && /warnings: warnings\.length/.test(CONFIRM_FN));

const ASM_ROUTE = IDX.slice(IDX.indexOf("p.match(/^\\/api\\/assemble-orders\\/(\\d+)\\/confirm$/"), IDX.indexOf('// ---- 日常收支'));
t('🔴 确认路由原样 json(r)，不再用 {ok:true} 白名单吞回执',
  /return json\(r\);/.test(ASM_ROUTE) && !/return json\(\{ ok: true \}\)/.test(ASM_ROUTE), ASM_ROUTE.slice(0, 400));
t('组装错误码后端给中文（三端不各维护映射）',
  /serial_not_instock: '该序列号不是在库状态/.test(IDX) && /serial_exists: '产出的序列号已存在/.test(IDX));
// 变异自测：把路由改回白名单必须能被上面那条断言抓到
const mutatedRoute = ASM_ROUTE.replace('return json(r);', 'return json({ ok: true });');
t('变异自测：白名单回归会被静态断言抓到',
  !(/return json\(r\);/.test(mutatedRoute) && !/return json\(\{ ok: true \}\)/.test(mutatedRoute)));

const PLAN_FN = STORE.slice(STORE.indexOf('export async function planAssembleSerials'), STORE.indexOf('export async function commitAssembleSerials'));
t('🔴 不自动认领：未选件走 warnings 分支，不按候选数硬认',
  /if \(!list\.length\) \{[\s\S]{0,900}?warnings\.push\(r\.mode === 'consume'/.test(PLAN_FN)
  && !/cands\.length === n/.test(PLAN_FN) && !/have === n/.test(PLAN_FN));
t('方向语义：组装父件产出/子件耗用，拆卸反过来',
  /mode: isA \? 'produce' : 'consume'/.test(PLAN_FN) && /mode: isA \? 'consume' : 'produce'/.test(PLAN_FN));
t('耗用件校验：存在/商品/在库/串仓',
  /serial_not_found/.test(PLAN_FN) && /serial_wrong_product/.test(PLAN_FN)
  && /serial_not_instock/.test(PLAN_FN) && /serial_wrong_warehouse/.test(PLAN_FN));
t('产出件校验：不能与已有 SN 撞号 + 非追踪件传件明确报错',
  /serial_exists/.test(PLAN_FN) && /serial_not_tracked/.test(PLAN_FN));
t('执行阶段耗用走 serialTransit(consumed/consume)、产出走 registerSerials',
  /to: 'consumed', etype: 'consume'/.test(STORE) && /registerSerials\(db, owner, \{[\s\S]{0,200}?snList: \[s\.sn\]/.test(STORE));

t('迁移 043 给两表加列（逗号分隔，不是 JSON）',
  /ALTER TABLE assemble_orders ADD COLUMN parent_serial_nos TEXT;/.test(MIG)
  && /ALTER TABLE assemble_items ADD COLUMN serial_nos TEXT;/.test(MIG)
  && /不要存 JSON/.test(MIG));
t('schema.sql 同步两列',
  /parent_serial_nos TEXT/.test(SCHEMA) && /serial_nos TEXT\s+-- v3\.100/.test(SCHEMA));
t('落库用 normSerialList（数组/逗号串统一）', /normSerialList\(d\.parent_serial_nos\)/.test(STORE) && /normSerialList\(it\.serial_nos\)/.test(STORE));
t('回读统一 normSerialList（防 JSON 假 SN）',
  /o\.parent_serial_nos = normSerialList\(o\.parent_serial_nos\)/.test(STORE) && /it\.serial_nos = normSerialList\(it\.serial_nos\)/.test(STORE));
t('详情透出 serial_tracked 给前端决定要不要显示选件入口',
  /pp\.serial_tracked AS parent_serial_tracked/.test(STORE) && /p\.serial_tracked\s*FROM assemble_items/.test(STORE));

console.log('\n--- 2) 前端与四端字典 ---');
t('Web 组装表单有整机件区块 + 选件弹层（z-index 200）',
  /id="asmSerialBox"/.test(WEB) && /box\.id='asmSnMask'/.test(WEB) && /z-index:200/.test(WEB));
t('Web 耗用从在库件选、产出手输新 SN（不混用）',
  /r\.mode==='consume'\?'从在库件选':'录入新件 SN'/.test(WEB) && /serials\/available\?product_id=/.test(WEB));
t('Web 换商品/换父件清空旧选件', /asmParentSns=\[\]/.test(WEB) && /换商品清空旧选件/.test(WEB));
t('Web 保存前强制追踪件选满', /尚未选满整机件/.test(WEB) && /asmSnsOf\(r\.key\)\.length!==Math\.round\(r\.qty\)/.test(WEB));
t('Web 确认弹层显示整机件核对 + 未选满提示', /整机件核对/.test(WEB) && /不会自动猜件/.test(WEB));
t('Web 确认结果接 receiptWarn（不吞告警）', /const w=receiptWarn\(r\);\s*\/\/ v3\.100/.test(WEB));
t('Web 详情页展示父件/子件 SN', /父件整机件（/.test(WEB) && /it\.serial_nos\|\|\[\]\)\.join/.test(WEB));
t('补齐其余确认回执：一步式退货 / 进货退货 / 借用创建 / 借用归还',
  /const w=receiptWarn\(cf\);/.test(WEB)
  && (WEB.match(/receiptWarn\(cf\)/g) || []).length === 2
  && /v3\.100：告警统一交给 receiptWarn/.test(WEB)
  && /v3\.100：unverified 由 receiptWarn/.test(WEB));

t('小程序 dict.wxs 状态与顺序同步 consumed',
  /consumed: '已耗用'/.test(WXS) && /'lost', 'consumed', 'scrap'/.test(WXS));
t('小程序 serials.js 状态机镜像同步 consumed',
  /consumed: '已耗用'/.test(WXSER) && /instock: \[[^\]]*'consumed'\]/.test(WXSER)
  && /consumed: \['instock','scrap'\]/.test(WXSER));
t('安卓 STATUS_DEFS / allowedNext / KPI 全部同步 consumed',
  /\{"consumed",\s*"已耗用"\}/.test(ANDROID)
  && /"lent", "lost", "consumed"/.test(ANDROID)
  && /case "consumed":\s*return new String\[\]\{"instock", "scrap"\}/.test(ANDROID)
  && /"已耗用"/.test(ANDROID) && /distInt\(dist, "consumed"\)/.test(ANDROID));

console.log('\n--- 3) 真实接口：组装 / 拆卸 / 拒绝 / 不猜件 ---');
const O = 100, db = makeD1(); applyFullSchema(db);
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
const uid = await S.createUser(db, { email: 'v3100rt@mbbm.asia', name: '组装件', biz_name: '', pass_hash: 'x' });
db.prepare('INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,created_at) VALUES(?,?,?,?,?,?,?)')
  .bind(O, 'BOM 机械', 'company', uid, 'opened', Date.now(), Date.now()).run();
db.prepare('INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(?,?,?,?)')
  .bind(O, uid, 'owner', Date.now()).run();
const TOKEN = await S.createSession(db, uid, O);
const call = (m, p, b) => api(m, p, b, TOKEN);
const WH = await S.createWarehouse(db, O, 'BOM 仓', '');
const WH2 = await S.createWarehouse(db, O, '别的仓', '');
const parent = await S.createProduct(db, O, { name: '整机-装载机', unit: '台', sku: 'V3100-P', sale_price: 600000, cost_price: 300000, serial_tracked: 1 });
const child = await S.createProduct(db, O, { name: '整机-发动机总成', unit: '台', sku: 'V3100-C', sale_price: 80000, cost_price: 50000, serial_tracked: 1 });
const plain = await S.createProduct(db, O, { name: '螺栓', unit: '个', sku: 'V3100-LS', sale_price: 2, cost_price: 1 });
const inv = (pid, wh, q) => db.prepare('INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)').bind(O, pid, wh, q).run();
inv(child, WH, 10); inv(plain, WH, 100); inv(parent, WH, 0);
const invQ = (pid, w) => Number(db.raw.prepare('SELECT qty FROM inventory WHERE owner=? AND product_id=? AND warehouse_id=?').get(O, pid, w)?.qty || 0);
const statusOf = (sn) => db.raw.prepare('SELECT status, warehouse_id, product_id FROM product_serials WHERE owner=? AND sn=?').get(O, sn);
const evCount = (sn, etype) => Number(db.raw.prepare('SELECT COUNT(*) AS n FROM serial_events e JOIN product_serials s ON s.id=e.serial_id WHERE s.owner=? AND s.sn=? AND e.etype=?').get(O, sn, etype)?.n || 0);
const snExists = (sn) => !!statusOf(sn);

let r = await call('POST', '/api/serials', { product_id: child, warehouse_id: WH, warranty_months: 12, snList: ['C-01', 'C-02', 'C-03', 'C-04', 'C-05'] });
t('准备：5 台子件登记在库', r.status === 200 && r.data?.created === 5, JSON.stringify(r.data));
r = await call('POST', '/api/serials', { product_id: parent, warehouse_id: WH2, snList: ['PX-OTHER'] });
t('准备：另一仓有 1 台父件（用于串仓拦截）', r.status === 200 && r.data?.created === 1, JSON.stringify(r.data));

const mkAsm = (over = {}) => ({
  type: 'assemble', warehouse_id: WH, parent_product_id: parent, parent_qty: 2,
  note: 'v3100 测试', items: [{ product_id: child, qty: 2 }, { product_id: plain, qty: 4 }], ...over,
});
const create = async (b) => {
  const x = await call('POST', '/api/assemble-orders', b);
  return { ...x, id: x.data?.id };
};
const confirm = (id) => call('POST', `/api/assemble-orders/${id}/confirm`, {});

// 3.1 数量不符 → 400，库存与件一分不动
let a = await create(mkAsm({ parent_serial_nos: ['P-01', 'P-02'], items: [{ product_id: child, qty: 2, serial_nos: ['C-01'] }, { product_id: plain, qty: 4 }] }));
t('准备：建组装草稿（选件数量不足）', a.status === 200 && a.id > 0, JSON.stringify(a.data));
let q0 = invQ(child, WH), p0 = invQ(parent, WH);
r = await confirm(a.id);
t('🔴 选 1 件却耗用 2 台 → 400（不猜、不凑）', r.status === 400 && r.data?.error === 'serial_qty_mismatch', JSON.stringify(r.data));
t('🔴 被拒后库存未动', invQ(child, WH) === q0 && invQ(parent, WH) === p0, `${invQ(child, WH)}/${invQ(parent, WH)}`);
t('🔴 被拒后件仍在库', statusOf('C-01')?.status === 'instock' && !snExists('P-01'));
t('🔴 被拒后单据仍是草稿（可修正后重试）',
  db.raw.prepare('SELECT status FROM assemble_orders WHERE id=?').get(a.id)?.status === 'draft');

// 3.2 产出 SN 与已有件撞号 → 400
a = await create(mkAsm({ parent_serial_nos: ['C-01', 'P-02'], items: [{ product_id: child, qty: 2, serial_nos: ['C-01', 'C-02'] }, { product_id: plain, qty: 4 }] }));
r = await confirm(a.id);
t('产出的新件与已有 SN 撞号 → 400', r.status === 400 && r.data?.error === 'serial_exists', JSON.stringify(r.data));

// 3.3 非追踪件传件 → 400
a = await create(mkAsm({ parent_serial_nos: ['P-01', 'P-02'], items: [{ product_id: child, qty: 2, serial_nos: ['C-01', 'C-02'] }, { product_id: plain, qty: 4, serial_nos: ['LS-1'] }] }));
r = await confirm(a.id);
t('非追踪件传整机件 → 400 明确报错（不沉默忽略）', r.status === 400 && r.data?.error === 'serial_not_tracked', JSON.stringify(r.data));

// 3.4 组装正向：耗用 2 台子件 → consumed，产出 2 台父件 → 登记在库
a = await create(mkAsm({ parent_serial_nos: ['P-01', 'P-02'], items: [{ product_id: child, qty: 2, serial_nos: ['C-01', 'C-02'] }, { product_id: plain, qty: 4 }] }));
t('准备：建组装草稿（选满）', a.status === 200 && a.id > 0, JSON.stringify(a.data));
r = await call('GET', '/api/assemble-orders/' + a.id);
t('🔴 详情回读 parent_serial_nos 是数组（不是 JSON 假 SN）',
  Array.isArray(r.data?.parent_serial_nos) && r.data.parent_serial_nos.join(',') === 'P-01,P-02', JSON.stringify(r.data?.parent_serial_nos));
t('🔴 详情回读子件 serial_nos 是数组 + 透出 serial_tracked',
  Array.isArray(r.data?.items?.[0]?.serial_nos) && r.data.items[0].serial_nos.join(',') === 'C-01,C-02'
  && Number(r.data.items[0].serial_tracked) === 1, JSON.stringify(r.data?.items?.[0]));
q0 = invQ(child, WH); p0 = invQ(parent, WH);
r = await confirm(a.id);
t('组装确认成功且回执带 serials', r.status === 200 && r.data?.ok === true && r.data?.serials?.consumed === 2 && r.data?.serials?.registered === 2, JSON.stringify(r.data));
t('🔴 耗用件 → consumed（不是仍挂在库）', statusOf('C-01')?.status === 'consumed' && statusOf('C-02')?.status === 'consumed',
  JSON.stringify([statusOf('C-01'), statusOf('C-02')]));
t('🔴 产出件 → 登记在库（账上有货、件也选得出）',
  statusOf('P-01')?.status === 'instock' && Number(statusOf('P-01')?.product_id) === parent && !snExists('P-03'),
  JSON.stringify(statusOf('P-01')));
t('写 serial_events(consume) 可追溯', evCount('C-01', 'consume') === 1, String(evCount('C-01', 'consume')));
t('库存按 BOM 变化（子件 -2 / 螺栓 -4 / 父件 +2）',
  invQ(child, WH) === q0 - 2 && invQ(plain, WH) === 96 && invQ(parent, WH) === p0 + 2,
  `${invQ(child, WH)}/${invQ(plain, WH)}/${invQ(parent, WH)}`);
t('回执无 warnings（选满时不误报）', !r.data?.warnings, JSON.stringify(r.data?.warnings));
t('重复确认被拒', (await confirm(a.id)).status === 400);

// 3.5 耗用件卖不出去（checkSaleSerials 只认 instock），走确认才校验
r = await call('POST', '/api/sales', {
  customer_id: null, warehouse_id: WH,
  items: [{ product_id: child, qty: 1, price: 80000, serial_nos: ['C-01'] }],
});
const sid = r.data?.id;
r = await call('POST', '/api/sales/' + sid + '/confirm', {});
t('🔴 已耗用件确认出库被拦（不会卖第二遍）', r.status >= 400 && !!r.data?.error, JSON.stringify(r.data));

// 3.6 串仓：件在 WH2，单据仓是 WH
a = await create(mkAsm({ parent_qty: 1, parent_serial_nos: ['P-09'], items: [{ product_id: child, qty: 1, serial_nos: ['C-03'] }] }));
db.raw.prepare('UPDATE product_serials SET warehouse_id=? WHERE owner=? AND sn=?').run(WH2, O, 'C-03');
r = await confirm(a.id);
t('串仓件 → 400（先归位再耗用）', r.status === 400 && r.data?.error === 'serial_wrong_warehouse', JSON.stringify(r.data));
t('串仓被拒后件状态未变', statusOf('C-03')?.status === 'instock');
db.raw.prepare('UPDATE product_serials SET warehouse_id=? WHERE owner=? AND sn=?').run(WH, O, 'C-03');

// 3.7 未选件 → 只告警，照常过账（不阻断、不猜件）
a = await create(mkAsm({ parent_qty: 1, items: [{ product_id: child, qty: 1 }] }));
q0 = invQ(child, WH); p0 = invQ(parent, WH);
r = await confirm(a.id);
t('🔴 未选件照常过账（缺口不阻断单据）', r.status === 200 && r.data?.ok === true, JSON.stringify(r.data));
t('🔴 未选件必须回 warnings（不静默）', Array.isArray(r.data?.warnings) && r.data.warnings.length >= 2, JSON.stringify(r.data?.warnings));
t('🔴 未选件不自动认领（没有件被置 consumed）',
  statusOf('C-04')?.status === 'instock' && statusOf('C-05')?.status === 'instock');
t('未选件时库存仍按 BOM 变化', invQ(child, WH) === q0 - 1 && invQ(parent, WH) === p0 + 1);

// 3.8 拆卸：父件被耗用 → consumed，子件产出 → 登记在库
a = await create({
  type: 'disassemble', warehouse_id: WH, parent_product_id: parent, parent_qty: 2,
  parent_serial_nos: ['P-01', 'P-02'], items: [{ product_id: child, qty: 2, serial_nos: ['C-11', 'C-12'] }],
});
t('准备：建拆卸草稿', a.status === 200 && a.id > 0, JSON.stringify(a.data));
r = await confirm(a.id);
t('拆卸确认成功且方向正确（耗用 2 / 登记 2）',
  r.status === 200 && r.data?.serials?.consumed === 2 && r.data?.serials?.registered === 2, JSON.stringify(r.data));
t('🔴 被拆的父件 → consumed', statusOf('P-01')?.status === 'consumed' && statusOf('P-02')?.status === 'consumed');
t('🔴 拆出的子件 → 登记在库', statusOf('C-11')?.status === 'instock' && statusOf('C-12')?.status === 'instock');
t('写 serial_events(consume) 覆盖拆卸', evCount('P-01', 'consume') === 1);

// 3.9 耗用件可以手工改回在库（BOM 录错可纠正），报废仍是终态
r = await call('POST', '/api/serials/transit', { sn: 'P-01', to: 'instock', note: 'BOM 录错纠正' });
t('consumed → instock 允许（可纠正）', r.status === 200 && statusOf('P-01')?.status === 'instock', JSON.stringify(r.data));
r = await call('POST', '/api/serials/transit', { sn: 'C-01', to: 'sold', note: '不该允许' });
t('🔴 consumed 不能直接 sold（状态机拦住）', r.status === 400, JSON.stringify(r.data));

t('全程无 5xx / 未捕获异常', serverErrors.length === 0, serverErrors.join(' | '));

console.log(`\n=== v3100: ${pass} 通过 / ${fail} 失败 ===\n`);
if (fail) process.exit(1);
