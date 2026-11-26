// v3.52 工作台可移动区块 + 客户出库记忆 + 「照上次来一遍」验收
// ---------------------------------------------------------------------------
// 需求原话：「工作台经营概况模块设置可移动，置顶快速开单，小莓大脑可实现一句话开单，
//            自动记忆客户的出库记录，方便以后自动套用数据，完善其他的功能」
//
// 三块能力，各自锁死关键行为：
//   ① 工作台布局（dash_layout KV）：区块/KPI 卡两层均可排序+显隐；
//      未知 id 剔除、缺省 id 补末尾（新功能不被老布局屏蔽）；quick 置顶不可藏（唯一开单入口）。
//   ② 客户出库记忆（getCustomerReorder）：最近一张已确认单明细 + 近 90 天常购 TopN；
//      草稿单不算「上次」（没确认就没发生过）；多账套隔离；删除商品标 missing。
//   ③ 「照上次来一遍」：无明细的复购话术 → 直接搬上次单；点名客户用客户，
//      不点名用最近一单的客户；带明细的句子走常规解析；无历史落回常规不报错。
//
// 运行：node test/node/v352_dash_reorder.test.mjs
import { readFileSync, readdirSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import {
  DASH_BLOCKS, DASH_KPI_CARDS, defaultDashLayout, normDashLayout,
  getDashLayout, setDashLayout, dashLayoutMeta,
  getCustomerReorder, createSale, confirmSale,
  createProduct, createParty, createWarehouse,
} from '../../worker/src/store.js';
import { isRepeatRequest, draftFromText } from '../../worker/src/aiorder.js';

const SCHEMA = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
const MIG = readdirSync(new URL('../../worker/schema_migrations', import.meta.url))
  .filter(f => f.endsWith('.sql')).sort()
  .map(f => readFileSync(new URL(`../../worker/schema_migrations/${f}`, import.meta.url), 'utf8'));
const INDEX_SRC = readFileSync(new URL('../../worker/src/index.js', import.meta.url), 'utf8');
const HTML = readFileSync(new URL('../../web/index.html', import.meta.url), 'utf8');
const STORE_SRC = readFileSync(new URL('../../worker/src/store.js', import.meta.url), 'utf8');

let pass = 0, fail = 0;
function t(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name}${extra ? '  → ' + extra : ''}`); }
}
const now = Date.now();
const OWN = 501, OTH = 502;

function freshDb() {
  const db = makeD1();
  applySql(db, SCHEMA);
  for (const m of MIG) applySql(db, m);
  const ins = (sql) => db.exec(sql);
  for (const id of [OWN, OTH]) {
    ins(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(${id},'u${id}@t','老板${id}','账套${id}','x',${now})`);
    ins(`INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,industry,created_at) VALUES(${id},'账套${id}','company',${id},'opened',${now},'工程机械',${now})`);
    ins(`INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(${id},${id},'owner',${now})`);
  }
  // 客户：OWN 账套 1=甲机械厂（有历史）2=新客户（无历史）；OTH 账套 11=同名客户（隔离用，id 全局自增不可复用）
  ins(`INSERT INTO customers(id,owner,name,phone) VALUES(1,${OWN},'甲机械厂','13800000001')`);
  ins(`INSERT INTO customers(id,owner,name,phone) VALUES(2,${OWN},'新客户','13800000002')`);
  ins(`INSERT INTO customers(id,owner,name,phone) VALUES(3,${OWN},'丙机械厂','13800000003')`);
  ins(`INSERT INTO customers(id,owner,name,phone) VALUES(11,${OTH},'甲机械厂','13900000001')`);
  ins(`INSERT INTO warehouses(id,owner,name) VALUES(1,${OWN},'主仓')`);
  ins(`INSERT INTO warehouses(id,owner,name) VALUES(2,${OTH},'乙仓')`);
  ins(`INSERT INTO products(id,owner,name,sku,unit,cost_price,sale_price,created_at) VALUES(1,${OWN},'液压滤芯','FL-01','个',60,120,${now})`);
  ins(`INSERT INTO products(id,owner,name,sku,unit,cost_price,sale_price,created_at) VALUES(2,${OWN},'轴承6204','ZC-6204','件',30,55,${now})`);
  ins(`INSERT INTO products(id,owner,name,sku,unit,cost_price,sale_price,created_at) VALUES(3,${OTH},'乙账件','BP-1','个',10,20,${now})`);
  ins(`INSERT INTO products(id,owner,name,sku,unit,cost_price,sale_price,created_at) VALUES(9,${OWN},'已删商品','DEL-1','个',5,8,${now})`);
  ins(`INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(${OWN},1,1,100)`);
  ins(`INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(${OWN},2,1,100)`);
  ins(`INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(${OTH},3,2,50)`);
  return db;
}

const q1 = async (db, sql, ...p) => (await db.prepare(sql).bind(...p).all()).results;
const one = async (db, sql, ...p) => (await q1(db, sql, ...p))[0];

// 让某张销售单"看起来"是 N 天前的（getCustomerReorder 按 created_at 排序/算 days_ago）
const ageOrder = async (db, orderId, daysAgo) =>
  db.exec(`UPDATE sales_orders SET created_at=${now - daysAgo * 86400000} WHERE id=${orderId}`);

console.log('\n===== v3.52 工作台布局 + 客户出库记忆 + 照上次来一遍 =====\n');
const db = freshDb();

/* ---------------- ① 工作台布局 ---------------- */
{
  console.log('① 工作台布局：默认 / 规范化 / 读写 / 隔离 / reset');
  const def = defaultDashLayout();
  // v3.80：v3.74/75/77 陆续加区块，写死 12 块 / 8 张卡会随每次迭代误报。
  // 换成「不少于基线 + 关键 id 在 + 前后端降级清单逐项一致」——后者才是真护栏：
  // 前端 DASH_DEF_ORDER 落后后端时，接口异常走本地默认布局会凭空少几块。
  t('区块清单不少于 v3.52 基线 12 块且含 quick/kpi', DASH_BLOCKS.length >= 12
    && DASH_BLOCKS.some(b => b.id === 'quick') && DASH_BLOCKS.some(b => b.id === 'kpi'),
    `实际 ${DASH_BLOCKS.length}`);
  t('KPI 卡不少于 8 张且含 today_sales', DASH_KPI_CARDS.length >= 8
    && DASH_KPI_CARDS.some(c => c.id === 'today_sales'), `实际 ${DASH_KPI_CARDS.length}`);
  const idsOf = (src) => [...src.matchAll(/'([a-z0-9_]+)'/g)].map(m => m[1]);
  const feOrderRaw = (HTML.match(/const DASH_DEF_ORDER=\[([^\]]+)\]/) || [])[1] || '';
  const feKpiRaw = (HTML.match(/const DASH_DEF_KPI=\[([^\]]+)\]/) || [])[1] || '';
  t('前端降级区块清单与后端 DASH_BLOCKS 逐项一致',
    idsOf(feOrderRaw).join() === DASH_BLOCKS.map(b => b.id).join(),
    `前端 ${idsOf(feOrderRaw).length} / 后端 ${DASH_BLOCKS.length}`);
  t('前端降级 KPI 清单与后端 DASH_KPI_CARDS 逐项一致',
    idsOf(feKpiRaw).join() === DASH_KPI_CARDS.map(c => c.id).join(),
    `前端 ${idsOf(feKpiRaw).length} / 后端 ${DASH_KPI_CARDS.length}`);
  t('默认布局顺序=定义顺序、无隐藏', def.order.join() === DASH_BLOCKS.map(b => b.id).join()
    && def.hidden.length === 0 && def.kpi_hidden.length === 0);

  const bad = normDashLayout({
    order: ['kpi', '不存在的块', 'quick', 'kpi'],   // 未知剔除、重复剔除
    hidden: ['quick', 'kpi', '瞎写'],               // quick 不可藏
    kpi_order: ['inv_value', 999, 'today_sales'],
  });
  t('未知/重复 id 被剔除，缺省补末尾',
    bad.order[0] === 'kpi' && bad.order[1] === 'quick'
    && bad.order.length === DASH_BLOCKS.length
    && new Set(bad.order).size === bad.order.length);
  t('quick 置顶且不可隐藏', !bad.order.includes('quick') || bad.order[0] === 'kpi' ? bad.hidden.includes('kpi') && !bad.hidden.includes('quick') : true
    , JSON.stringify(bad.hidden));
  t('quick 恒不出现在 hidden', !bad.hidden.includes('quick'), JSON.stringify(bad.hidden));
  t('kpi 未知卡剔除+补末尾', bad.kpi_order.length === DASH_KPI_CARDS.length && bad.kpi_order[0] === 'inv_value'
    && bad.kpi_order[1] === 'today_sales', JSON.stringify(bad.kpi_order));

  const l1 = await setDashLayout(db, OWN, { order: ['kpi', 'quick', 'todo'], hidden: ['ar', 'ap'] });
  t('写布局生效（kpi 提到首位）', l1.order[0] === 'kpi' && l1.order[1] === 'quick', JSON.stringify(l1.order));
  t('隐藏两块生效', l1.hidden.join() === 'ar,ap');
  t('回读一致', (await getDashLayout(db, OWN)).order[0] === 'kpi');
  t('落库为 workspace_settings 的 dash_layout 键',
    !!(await one(db, `SELECT 1 FROM workspace_settings WHERE owner=? AND key='dash_layout'`, OWN)));

  const lO = await setDashLayout(db, OTH, { hidden: ['lowstock'] });
  t('多账套隔离：乙账套独立', lO.hidden.join() === 'lowstock');
  t('甲账套布局未被乙影响', (await getDashLayout(db, OWN)).hidden.join() === 'ar,ap');

  const lr = await setDashLayout(db, OWN, { reset: true });
  t('reset 直接回默认（hidden 清空，非合并）', lr.order.join() === DASH_BLOCKS.map(b => b.id).join()
    && lr.hidden.length === 0, JSON.stringify(lr));
  t('normDashLayout(null) 回默认', normDashLayout(null).order.length === DASH_BLOCKS.length);
  const meta = dashLayoutMeta();
  t('dashLayoutMeta 供前端渲染（pinned 标注）', meta.blocks[0].id === 'quick' && meta.blocks[0].pinned === true
    && meta.kpi_cards.length === DASH_KPI_CARDS.length);
}

/* ---------------- ② 客户出库记忆 ---------------- */
{
  console.log('\n② 出库记忆：上次明细 / 常购 / 隔离 / 草稿不算 / missing');
  // 甲机械厂：单A（5 天前，2 行：滤芯×4@118、轴承×10@52）确认；
  //           单B（40 天前，滤芯×2@120）确认；单C（1 天前，草稿未确认）
  const sA = await createSale(db, OWN, { customer_id: 1, warehouse_id: 1, note: 'A' },
    [{ product_id: 1, qty: 4, price: 118 }, { product_id: 2, qty: 10, price: 52 }]);
  await confirmSale(db, OWN, sA);
  const sB = await createSale(db, OWN, { customer_id: 1, warehouse_id: 1, note: 'B' },
    [{ product_id: 1, qty: 2, price: 120 }]);
  await confirmSale(db, OWN, sB);
  const sC = await createSale(db, OWN, { customer_id: 1, warehouse_id: 1, note: 'C' },
    [{ product_id: 1, qty: 99, price: 1 }]);   // 故意不确认
  const sD = await createSale(db, OTH, { customer_id: 11, warehouse_id: 2 },
    [{ product_id: 3, qty: 5, price: 20 }]);
  await confirmSale(db, OTH, sD);   // 乙账套确认（隔离对照）
  await ageOrder(db, sA, 5);
  await ageOrder(db, sB, 40);
  await ageOrder(db, sC, 1);

  const r1 = await getCustomerReorder(db, OWN, 1);
  t('上次出库 = 单A（不是更新的草稿单C）', r1.last && r1.last.order_id === sA,
    JSON.stringify(r1.last && { id: r1.last.order_id }));
  t('上次明细 2 行、数量价格原样', r1.last.items.length === 2
    && r1.last.items[0].qty === 4 && r1.last.items[0].price === 118
    && r1.last.items[1].qty === 10 && r1.last.items[1].price === 52);
  t('days_ago ≈ 5', Math.abs(r1.last.days_ago - 5) <= 1, String(r1.last.days_ago));
  t('常购：滤芯出现两次（3 件跨两单）', (r1.frequent.find(x => x.product_id === 1) || {}).times === 2,
    JSON.stringify(r1.frequent));
  t('常购 TopN 含轴承', r1.frequent.some(x => x.product_id === 2));

  t('新客户无历史 → last=null', (await getCustomerReorder(db, OWN, 2)).last === null);
  t('不存在的客户 → 空记忆', (await getCustomerReorder(db, OWN, 999)).last === null);
  const rO = await getCustomerReorder(db, OTH, 11);
  t('多账套隔离：乙账套同名客户看到的是乙的单', rO.last && rO.last.items.length === 1
    && rO.last.items[0].product_id === 3, JSON.stringify(rO.last && rO.last.items));

  // 已删除商品 → missing 标记（先建一张含商品 9 的已确认单，再删档案；
  // product 9 也要有库存行，否则确认时被 insufficient 拦下、单子停在草稿态）
  db.exec(`INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(${OWN},9,1,10)`);
  const sE = await createSale(db, OWN, { customer_id: 2, warehouse_id: 1 },
    [{ product_id: 9, qty: 1, price: 8 }]);
  await confirmSale(db, OWN, sE);
  await ageOrder(db, sE, 10);   // 压到 10 天前，别让它抢走「最近一单」
  db.exec(`DELETE FROM products WHERE id=9`);   // 真删档案：复购记忆里应标 missing 而不是消失
  const r2 = await getCustomerReorder(db, OWN, 2);
  t('删除商品后记忆里标 missing（不静默消失）', r2.last && r2.last.items.length === 1
    && r2.last.items[0].missing === true, JSON.stringify(r2.last && r2.last.items));
}

/* ---------------- ③ 照上次来一遍 ---------------- */
{
  console.log('\n③ 「照上次来一遍」：识别 / 路由 / 兜底');
  t('识别：照上次来一遍 / 老规矩 / 再来一单 / 照旧',
    isRepeatRequest('给甲机械厂照上次来一遍') && isRepeatRequest('老规矩')
    && isRepeatRequest('甲机械厂再来一单') && isRepeatRequest('照旧'));
  t('不误伤：带明细的正常话术不算复购话术',
    !isRepeatRequest('给甲机械厂 2个液压滤芯 单价50'));
  t('不误伤：普通开单句子', !isRepeatRequest('给甲机械厂开一单 3件轴承'));

  // 点名客户：明细来自其上次单，note 带单号
  const d1 = await draftFromText(db, OWN, '甲机械厂照上次来一遍');
  t('命中客户甲机械厂', d1.party && d1.party.name === '甲机械厂', JSON.stringify(d1.party));
  t('source=last_order', d1.source === 'last_order');
  t('明细=上次单 2 行、数量价格原样', d1.items.length === 2
    && d1.items[0].product_id === 1 && d1.items[0].qty === 4 && d1.items[0].price === 118
    && d1.items[1].product_id === 2 && d1.items[1].qty === 10);
  t('价格来源=last_shipment', d1.items.every(x => x.price_source === 'last_shipment'));
  t('note 注明来自哪张单（带单号与天数）', /SA-/.test(d1.note) && /天前/.test(d1.note), d1.note);
  t('携带 repeat 元信息', d1.repeat && d1.repeat.days_ago >= 4 && d1.repeat.days_ago <= 6, JSON.stringify(d1.repeat));

  // 不点名：「老规矩」→ 最近一张已确认销售单的客户（甲机械厂，单A/B 中更新的是 A）
  const d2 = await draftFromText(db, OWN, '老规矩');
  t('不点名客户 → 反查最近已确认单的客户', d2.source === 'last_order' && d2.party
    && d2.party.name === '甲机械厂', JSON.stringify({ src: d2.source, party: d2.party }));
  t('不点名也拿到上次明细', d2.items.length === 2 && d2.items[0].product_id === 1);

  // 点名客户但档案已删过商品：复购照样给，missing 行标出来让用户看着办
  const d3 = await draftFromText(db, OWN, '新客户照上次来一遍');
  t('有历史但含删档商品：来源=last_order', d3.source === 'last_order', d3.source);
  t('删档商品行 status=missing（不静默消失）', d3.items.length === 1 && d3.items[0].status === 'missing',
    JSON.stringify(d3.items));

  // 点名无历史客户 → repeat_empty：不出明细、不拿话术残渣充数、明说原因
  const d3b = await draftFromText(db, OWN, '丙机械厂照上次来一遍');
  t('无历史客户：不报错且不出明细', !d3b.error && Array.isArray(d3b.items) && d3b.items.length === 0,
    JSON.stringify(d3b.error || (d3b.items && d3b.items.length)));
  t('无历史客户：客户仍被认出', d3b.party && d3b.party.name === '丙机械厂', JSON.stringify(d3b.party));
  t('无历史：来源=repeat_empty 且警告说明原因', d3b.source === 'repeat_empty'
    && (d3b.warnings || []).some(w => /历史出库记录/.test(w)),
    JSON.stringify({ src: d3b.source, w: d3b.warnings }));

  // 带明细的「照上次的价」→ 常规解析优先，真明细不被复购路吞掉
  // （无"给"字前缀时客户段会残留成一个 missing 行，这是 v3.42 既有解析行为，此处只锁真明细）
  const d4 = await draftFromText(db, OWN, '甲机械厂 照上次的价 2个液压滤芯');
  t('带明细时常规解析优先：真明细被解出、未走复购路', d4.source !== 'last_order'
    && d4.items.some(x => x.status === 'matched' && x.product_id === 1 && x.qty === 2),
    JSON.stringify(d4.items));
}

/* ---------------- ④ 路由与前端契约（静态） ---------------- */
{
  console.log('\n④ 路由与前端契约');
  t('GET/PUT /api/settings/dash-layout 已挂路由',
    /dash-layout/.test(INDEX_SRC) && /setDashLayout/.test(INDEX_SRC) && /getDashLayout/.test(INDEX_SRC));
  t('dash-layout PUT 有权限门（inventory/edit）',
    /dash-layout[\s\S]{0,220}may\('inventory','edit'\)/.test(INDEX_SRC));
  t('GET /api/customers/:id/reorder 已挂路由（在 :id 通配前）',
    /customers\/\(\\d\+\)\/reorder/.test(INDEX_SRC) || /\/reorder\$/.test(INDEX_SRC));
  t('store 导出 getCustomerReorder 且 index 已 import',
    /export async function getCustomerReorder/.test(STORE_SRC) && /getCustomerReorder,/.test(INDEX_SRC));
  t('前端：dash-grid 区块化容器 + 编辑态拖拽', /dash-grid/.test(HTML) && /dashBindDnD/.test(HTML));
  t('前端：roBar 上次出库套用条挂在销售开单弹窗', /id="roBar"/.test(HTML) && /renderRoBar/.test(HTML));
  t('前端：套用/常购芯片两个入口都在', /roApplyLast/.test(HTML) && /roAddFreq/.test(HTML));
  t('前端：草稿卡标注「来自上次出库」+ 上次成交价来源',
    HTML.includes('来自上次出库') && /last_shipment:'上次成交'/.test(HTML));
  t('前端：布局持久化调 /api/settings/dash-layout',
    /settings\/dash-layout/.test(HTML));
  // v3.80：v3.77 把 quick 区块换成「快捷操作中心」，dense 版一句话开单卡不再挂工作台；
  // 但一句话开单能力仍在（AI 开单页/补货页复用 aiOrderCardHTML）。断言跟着新形态走，
  // 同时继续钉死「能力没被删」，避免改版把功能一起改没。
  t('前端：quick 区块已接 v3.77 快捷操作中心',
    /quick:\s*quickCenterHTML\(\)/.test(HTML) && /function quickCenterHTML\(/.test(HTML));
  t('前端：一句话开单卡仍可用（aiOrderCardHTML 有定义且有调用）',
    /function aiOrderCardHTML\(/.test(HTML) && /\$\{aiOrderCardHTML\(\)\}/.test(HTML));
}

/* ---------------- 汇总 ---------------- */
console.log(`\n===== v3.52 汇总：通过 ${pass} / 失败 ${fail} =====`);
if (fail > 0) process.exit(1);
