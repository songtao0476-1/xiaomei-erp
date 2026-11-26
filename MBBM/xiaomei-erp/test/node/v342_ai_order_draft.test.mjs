// v3.42「AI 一句话开单」：解析层 + 实体匹配层 + 草稿落库层
// 运行：node --experimental-sqlite test/node/v342_ai_order_draft.test.mjs
import { readFileSync, readdirSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import { createProduct, createParty, createWarehouse, getSale, getSaleItems, getPurchase } from '../../worker/src/store.js';
import {
  cnNum, detectOrderType, parseOrderText, parseItemSegment, scoreProduct,
  matchEntities, commitAiOrder, draftFromText,
} from '../../worker/src/aiorder.js';

const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
let pass = 0, fail = 0;
function t(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} ${extra}`); }
}

async function main() {
  const db = makeD1();
  applySql(db, schema);
  const migDir = new URL('../../worker/schema_migrations/', import.meta.url);
  for (const f of readdirSync(migDir).filter((x) => x.endsWith('.sql')).sort()) applySql(db, readFileSync(new URL(f, migDir), 'utf8'));

  const now = Date.now();
  db.exec(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(101,'u101@t','松涛','小莓ERP','x',${now})`);
  db.exec(`INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,industry,created_at) VALUES(101,'小莓ERP','company',101,'opened',${now},'批发零售',${now})`);
  db.exec(`INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(101,101,'owner',${now})`);

  const wh = await createWarehouse(db, 101, '总仓');
  await createWarehouse(db, 101, '城东网点');

  const pFilter = await createProduct(db, 101, { name: '液压滤芯', sku: 'L-001', spec: 'Φ60', unit: '个', cost_price: 30, sale_price: 60 });
  const pBearing1 = await createProduct(db, 101, { name: '轴承6204', sku: 'Z-6204', unit: '件', cost_price: 18, sale_price: 35 });
  const pBearing2 = await createProduct(db, 101, { name: '轴承6205', sku: 'Z-6205', unit: '件', cost_price: 22, sale_price: 42 });
  const pOil = await createProduct(db, 101, { name: '液压油46#', sku: 'O-46', unit: '箱', cost_price: 260, sale_price: 380 });
  const cZhang = await createParty(db, 'customers', 101, { name: '张三机械厂' });
  const sHua = await createParty(db, 'suppliers', 101, { name: '华兴液压' });

  /* ============ [1] 中文数字与类型识别 ============ */
  console.log('\n[1] 中文数字 / 单据类型识别');
  t('cnNum 两 → 2', cnNum('两') === 2);
  t('cnNum 十五 → 15', cnNum('十五') === 15);
  t('cnNum 二十 → 20', cnNum('二十') === 20);
  t('cnNum 3.5 → 3.5（阿拉伯原样）', cnNum('3.5') === 3.5);
  t('cnNum 乱码 → null', cnNum('abc') === null);
  t('type: 向华兴采购 → purchase', detectOrderType('向华兴液压采购一批滤芯') === 'purchase');
  t('type: 给我进一批货 → purchase', detectOrderType('给我进一批滤芯') === 'purchase');
  t('type: 给张三开一单 → sale', detectOrderType('给张三机械厂开一单') === 'sale');
  t('type: 默认 sale', detectOrderType('2个滤芯 单价50') === 'sale');

  /* ============ [2] 文本解析（纯函数） ============ */
  console.log('\n[2] 开单文本解析');
  let r = parseOrderText('给张三机械厂开一单：2个滤芯，单价50；4件轴承6204');
  t('销售句：类型 sale', r.type === 'sale');
  t('销售句：客户名抽取', r.party_name === '张三机械厂', JSON.stringify(r.party_name));
  t('销售句：两行明细', r.items.length === 2, JSON.stringify(r.items));
  t('销售句：首行 滤芯×2 @50', r.items[0] && r.items[0].name === '滤芯' && r.items[0].qty === 2 && r.items[0].price === 50, JSON.stringify(r.items[0]));
  t('销售句：次行 轴承6204×4 无价', r.items[1] && r.items[1].name === '轴承6204' && r.items[1].qty === 4 && r.items[1].price === null, JSON.stringify(r.items[1]));

  r = parseOrderText('向华兴液压采购：十箱 液压油46# 每箱380元');
  t('采购句：类型 purchase', r.type === 'purchase');
  t('采购句：供应商名抽取', r.party_name === '华兴液压', JSON.stringify(r.party_name));
  t('采购句：中文数量「十箱」→ 10', r.items[0] && r.items[0].qty === 10, JSON.stringify(r.items[0]));
  t('采购句：单价 380 且不污染商品名', r.items[0] && r.items[0].price === 380 && r.items[0].name === '液压油46#', JSON.stringify(r.items[0]));

  r = parseOrderText('张三机械厂要货：两件 轴承6204 x3 液压滤芯');
  t('口语「要货」可识别客户', r.party_name === '张三机械厂', JSON.stringify(r.party_name));
  t('中文数量「两件」→ 2', r.items[0] && r.items[0].qty === 2, JSON.stringify(r.items[0]));
  t('乘法式「x3」→ 3', r.items[1] && r.items[1].qty === 3, JSON.stringify(r.items[1]));

  r = parseOrderText('2个滤芯，单价50');
  t('「单价50」回填到前一行', r.items.length === 1 && r.items[0].qty === 2 && r.items[0].price === 50, JSON.stringify(r.items));

  r = parseOrderText('随便说点什么');
  t('自由文本不抛错，原样作为待匹配项交匹配层判 missing', r.items.length === 1 && r.items[0].name === '随便说点什么');
  t('空文本给出 warnings 且不抛错', parseOrderText('   ').warnings.includes('输入为空'));

  t('单段解析：名字前的序号被剥离', parseItemSegment('1. 滤芯 2个').name === '滤芯');
  t('scoreProduct：条码优先于名称包含', scoreProduct({ barcode: 'X1', name: '轴承' }, 'X1') > scoreProduct({ barcode: '', name: '轴承X1' }, 'X1'));

  /* ============ [3] 实体匹配 ============ */
  console.log('\n[3] 实体匹配（商品 / 往来单位 / 仓库）');
  const m = await matchEntities(db, 101, { ...parseOrderText('给张三机械厂开一单：2个液压滤芯 4件轴承6204'), raw_text: '给张三机械厂开一单：2个液压滤芯 4件轴承6204' });
  t('客户命中真实 id', m.party && m.party.id === cZhang, JSON.stringify(m.party));
  t('默认仓库命中总仓', m.warehouse && m.warehouse.id === wh, JSON.stringify(m.warehouse));
  t('「液压滤芯」全名命中', m.items[0] && m.items[0].product_id === pFilter && m.items[0].status === 'matched', JSON.stringify(m.items[0]));
  t('「轴承6204」精确命中', m.items[1] && m.items[1].product_id === pBearing1, JSON.stringify(m.items[1]));
  t('未给价 → 回落商品售价 60', m.items[0] && m.items[0].price === 60 && m.items[0].price_source === 'sale_price', JSON.stringify(m.items[0]));
  t('用户给价优先（50 不被售价覆盖）', (await matchEntities(db, 101, { ...parseOrderText('2个液压滤芯 单价50'), raw_text: '' })).items[0].price === 50);

  const m2 = await matchEntities(db, 101, { ...parseOrderText('2个轴承'), raw_text: '' });
  t('同名多品 → ambiguous 并给候选', m2.items[0].status === 'ambiguous' && m2.items[0].candidates.length >= 2, JSON.stringify(m2.items[0]));
  t('ambiguous 不计入已匹配', m2.unresolved.length === 1);

  const m3 = await matchEntities(db, 101, { ...parseOrderText('2个不存在的神秘配件'), raw_text: '' });
  t('无候选 → missing', m3.items[0].status === 'missing', JSON.stringify(m3.items[0]));
  t('未匹配明细分流到 unresolved', m3.unresolved.length === 1);

  const m4 = await matchEntities(db, 101, { ...parseOrderText('向华兴液压采购 3箱液压油46#'), raw_text: '向华兴液压采购 3箱液压油46#' });
  t('采购单走供应商表', m4.party && m4.party.id === sHua, JSON.stringify(m4.party));
  t('采购未给价 → 回落进货价 260', m4.items[0].price === 260 && m4.items[0].price_source === 'cost_price', JSON.stringify(m4.items[0]));

  const m5 = await matchEntities(db, 101, { ...parseOrderText('给张三机械厂开一单：1个液压滤芯'), raw_text: '给张三机械厂开一单：1个液压滤芯 从城东网点出' });
  t('文本点名仓库时优先命中该仓库', m5.warehouse && m5.warehouse.name === '城东网点', JSON.stringify(m5.warehouse));

  /* ============ [4] 一句话 → 草稿预览（不落库） ============ */
  console.log('\n[4] draftFromText 预览（不写库）');
  const before = (await db.prepare('SELECT COUNT(*) c FROM sales_orders').first()).c;
  const draft = await draftFromText(db, 101, '给张三机械厂开一单：2个液压滤芯 单价50；4件轴承6204', '', null, '', '');
  const after = (await db.prepare('SELECT COUNT(*) c FROM sales_orders').first()).c;
  t('预览不落库', before === after);
  t('预览返回引擎标记 rule', draft.engine === 'rule');
  t('预览含 2 行明细', draft.items.length === 2);
  t('预览含仓库候选供切换', Array.isArray(draft.warehouses) && draft.warehouses.length === 2);
  t('空文本 → 明确报错', (await draftFromText(db, 101, '   ', '', null, '', '')).error === '请输入开单内容');

  /* ============ [5] 草稿落库（复用 createSale / createPurchase） ============ */
  console.log('\n[5] commitAiOrder 落库');
  const c1 = await commitAiOrder(db, 101, {
    type: 'sale', warehouse_id: wh, party_id: cZhang,
    items: [{ product_id: pFilter, qty: 2, price: 50 }, { product_id: pBearing1, qty: 4, price: 35 }],
    note: 'AI 一句话开单', created_by: 101,
  });
  t('销售草稿创建成功并回单号', c1.ok && !!c1.code, JSON.stringify(c1));
  t('合计 = 2×50 + 4×35 = 240', c1.total === 240, JSON.stringify(c1));
  const sale = await getSale(db, c1.id, 101);
  t('落库状态为 draft（不直接动库存）', sale && sale.status === 'draft', JSON.stringify(sale && sale.status));
  t('落库挂到正确客户', sale && sale.customer_id === cZhang);
  const sItems = await getSaleItems(db, c1.id);
  t('明细落库 2 行', sItems.length === 2, JSON.stringify(sItems));
  t('明细单价按用户给价写入', sItems.every((x) => Number(x.price) === (Number(x.product_id) === pFilter ? 50 : 35)));

  const c2 = await commitAiOrder(db, 101, {
    type: 'purchase', warehouse_id: wh, party_id: sHua,
    items: [{ product_id: pOil, qty: 3, price: 260 }], created_by: 101,
  });
  t('采购草稿创建成功', c2.ok && !!c2.code, JSON.stringify(c2));
  const pur = await getPurchase(db, c2.id, 101);
  t('采购单挂到正确供应商', pur && pur.supplier_id === sHua, JSON.stringify(pur && pur.supplier_id));

  /* ---- 边界：拒绝脏输入，不产生半截单 ---- */
  const bad1 = await commitAiOrder(db, 101, { type: 'sale', warehouse_id: 0, items: [{ product_id: pFilter, qty: 1, price: 1 }] });
  t('缺仓库 → 拒绝', bad1.error === '请选择仓库');
  const bad2 = await commitAiOrder(db, 101, { type: 'sale', warehouse_id: wh, items: [] });
  t('空明细 → 拒绝', /明细为空/.test(bad2.error || ''));
  const bad3 = await commitAiOrder(db, 101, { type: 'sale', warehouse_id: wh, items: [{ product_id: pFilter, qty: 0, price: 1 }] });
  t('数量为 0 的行被剔除 → 拒绝', /明细为空/.test(bad3.error || ''));
  const cnt = (await db.prepare('SELECT COUNT(*) c FROM sales_orders').first()).c;
  t('拒绝路径未写入脏单', cnt === after + 1, `实际 ${cnt}`);

  console.log(`\n===== v3.42 AI 一句话开单：${pass} 通过 / ${fail} 失败 =====`);
  if (fail) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
