// v3.49 单据级序列号（销售出库 / 采购入库 / 作废回退）验收
// ---------------------------------------------------------------------------
// v3.48 的序列号是个独立台账：人工登记、人工出库，两张皮。
// 本次把它接进业务流，覆盖六层：
//   ① 迁移 030 幂等 + 三列默认值（serial_nos 空串 / warranty_months 0）
//   ② normSerialList 解析（逗号 / 分号 / 换行 / 中文逗号 / 大小写 / 空值）
//   ③ 采购确认自动登记（带进价与质保月数、幂等、写 in_ref）
//   ④ 销售确认自动出库（数量匹配 / 重复 / 不存在 / 非在库 / 串仓 五类拦截）
//   ⑤ 作废回退（销售→回在库、采购→退供应商，只写反向流水不物理删）
//   ⑥ 未启用序列号的商品零影响 + 多账套隔离
// 运行：node test/node/v349_doc_serial.test.mjs
import { readFileSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import {
  normSerialList, listAvailableSerials,
  createPurchase, confirmPurchase, cancelPurchase,
  createSale, confirmSale, cancelSale,
  listSerials,
} from '../../worker/src/store.js';

const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
// schema.sql 并非全量真相源（历史迁移未回写），购销流程必需的 unit/batch 等列在迁移里，
// 故按本工程标准口径叠加：002/003/004/005 打底 + 029/030 本次主题。
const MIG = ['002_multi_unit.sql', '003_share_flow.sql', '004_material_model_note.sql', '005_batch_expiry.sql']
  .map(f => readFileSync(new URL(`../../worker/schema_migrations/${f}`, import.meta.url), 'utf8'));
const MIG029 = readFileSync(new URL('../../worker/schema_migrations/029_serial_tracking.sql', import.meta.url), 'utf8');
const MIG030 = readFileSync(new URL('../../worker/schema_migrations/030_doc_serial.sql', import.meta.url), 'utf8');

let pass = 0, fail = 0;
function t(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name}${extra ? '  → ' + extra : ''}`); }
}
const now = Date.now();
const OWN = 101, OTH = 202;

function freshDb() {
  const db = makeD1();
  applySql(db, schema);
  for (const m of MIG) applySql(db, m);
  applySql(db, MIG029);
  const ins = (sql) => db.exec(sql);
  for (const id of [OWN, OTH]) {
    ins(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(${id},'u${id}@t','老板${id}','账套${id}','x',${now})`);
    ins(`INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,industry,created_at) VALUES(${id},'账套${id}','company',${id},'opened',${now},'工程机械',${now})`);
    ins(`INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(${id},${id},'owner',${now})`);
  }
  ins(`INSERT INTO customers(id,owner,name,phone) VALUES(1,${OWN},'内蒙古一机','13800000001')`);
  ins(`INSERT INTO suppliers(id,owner,name,phone) VALUES(1,${OWN},'潍柴动力','13900000001')`);
  ins(`INSERT INTO warehouses(id,owner,name) VALUES(1,${OWN},'主仓')`);
  ins(`INSERT INTO warehouses(id,owner,name) VALUES(2,${OWN},'服务站仓')`);
  ins(`INSERT INTO warehouses(id,owner,name) VALUES(3,${OTH},'乙账仓')`);
  // 1=管序列号（质保 12 个月）；2=不管序列号（对照组，必须零影响）
  ins(`INSERT INTO products(id,owner,name,material_code,sku,spec,unit,cost_price,sale_price,serial_tracked,warranty_months,created_at) VALUES(1,${OWN},'液压主泵','HP-200','HP-200','A8VO200','台',20000,32000,1,12,${now})`);
  ins(`INSERT INTO products(id,owner,name,material_code,sku,spec,unit,cost_price,sale_price,serial_tracked,warranty_months,created_at) VALUES(2,${OWN},'液压滤芯','FL-01','FL-01','通用','个',60,120,0,0,${now})`);
  ins(`INSERT INTO products(id,owner,name,material_code,sku,spec,unit,cost_price,sale_price,serial_tracked,warranty_months,created_at) VALUES(3,${OTH},'乙账泵','BP-1','BP-1','X','台',1,1,1,6,${now})`);
  ins(`INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(${OWN},2,1,50)`);
  // 串仓用例：主泵在服务站仓也有账面库存（否则先撞 insufficient，测不到序列号拦截）
  ins(`INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(${OWN},1,2,10)`);
  // 跨账套用例：乙账套自己的库存
  ins(`INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(${OTH},3,3,10)`);
  return db;
}

const q1 = async (db, sql, ...p) => (await db.prepare(sql).bind(...p).all()).results;
const one = async (db, sql, ...p) => (await q1(db, sql, ...p))[0];

console.log('\n===== v3.49 单据级序列号 =====\n');
const db = freshDb();

/* ---------------- ① 迁移幂等 + 默认值 ---------------- */
{
  console.log('① 迁移 030：幂等 + 默认值');
  let e1 = null, e2 = null;
  try { applySql(db, MIG030); } catch (e) { e1 = e; }
  try { applySql(db, MIG030); } catch (e) { e2 = e; }
  t('迁移可重复执行（幂等）', !e1 && !e2, String((e1 || e2 || {}).message || ''));

  const cols = await q1(db, `SELECT name FROM pragma_table_info('products') WHERE name IN ('serial_tracked','warranty_months')`);
  t('products 两列齐备', cols.length === 2, JSON.stringify(cols));
  const sc = await one(db, `SELECT COUNT(*) AS c FROM pragma_table_info('sales_items') WHERE name='serial_nos'`);
  const pc = await one(db, `SELECT COUNT(*) AS c FROM pragma_table_info('purchase_items') WHERE name='serial_nos'`);
  t('sales_items.serial_nos 存在', Number(sc.c) === 1);
  t('purchase_items.serial_nos 存在', Number(pc.c) === 1);
}

/* ---------------- ② 解析口径 ---------------- */
{
  console.log('\n② normSerialList 解析');
  t('逗号分隔', normSerialList('A1,B2,C3').join('|') === 'A1|B2|C3');
  t('中文逗号 + 分号 + 换行 + 空格', normSerialList('A1，B2;C3\nD4 E5').join('|') === 'A1|B2|C3|D4|E5');
  t('大小写归一', normSerialList(' ab-01 ').join('|') === 'AB-01');
  t('数组入参', normSerialList(['x1', 'x2']).join('|') === 'X1|X2');
  t('空值返回空数组', normSerialList(null).length === 0 && normSerialList('').length === 0);
}

/* ---------------- ③ 采购确认自动登记 ---------------- */
let poId = 0;
{
  console.log('\n③ 采购确认：自动登记序列号');
  poId = await createPurchase(db, OWN, { supplier_id: 1, warehouse_id: 1, note: '采购主泵 3 台' },
    [{ product_id: 1, qty: 3, price: 20000, unit: '台', serial_nos: 'PZ-001, PZ-002\nPZ-003' }]);
  t('采购单已创建', Number(poId) > 0, String(poId));
  const pur = await one(db, `SELECT * FROM purchase_orders WHERE id=?`, poId);
  const before = await listSerials(db, OWN, {});
  t('确认前未登记（登记只发生在确认时）', before.total === 0, String(before.total));

  const r = await confirmPurchase(db, OWN, poId);
  t('采购确认成功', r && !!r.ok, JSON.stringify(r));
  t('确认返回登记了 3 件', r && r.serials && r.serials.registered === 3, JSON.stringify(r && r.serials));

  const rows = (await listSerials(db, OWN, {})).rows;
  t('台账出现 3 件', rows.length === 3, String(rows.length));
  const s1 = rows.find(x => x.sn === 'PZ-001');
  t('状态为在库', s1 && s1.status === 'instock', String(s1 && s1.status));
  t('落在采购仓（主仓）', s1 && Number(s1.warehouse_id) === 1, String(s1 && s1.warehouse_id));
  t('带进价 20000', s1 && Number(s1.cost) === 20000, String(s1 && s1.cost));
  t('in_ref = 采购单号', s1 && s1.in_ref === pur.code, `${s1 && s1.in_ref} vs ${pur.code}`);
  // 质保：采购入库只记「质保月数 12」，到期日要等离库（售出/装机）才起算 ——
  // 供应商质保与客户质保是两回事，本系统记的是对客户的质保，起点是离库而非入库。
  t('采购入库记下质保月数 12', s1 && Number(s1.warranty_months) === 12, String(s1 && s1.warranty_months));
  t('入库时尚未起算到期日（等离库）', s1 && !s1.warranty_until, String(s1 && s1.warranty_until));

  // 幂等：再确认一次不会重复（已 confirmed 会返回 already）
  const again = await confirmPurchase(db, OWN, poId);
  t('重复确认被拒（already）', again && again.error === 'already', JSON.stringify(again));

  // 开单选件接口
  const av = await listAvailableSerials(db, OWN, { productId: 1, warehouseId: 1 });
  t('选件接口返回 3 件在库', av.total === 3, String(av.total));
  const av2 = await listAvailableSerials(db, OWN, { productId: 1, warehouseId: 2 });
  t('换仓查询为空（件不在服务站仓）', av2.total === 0, String(av2.total));
}

/* ---------------- ④ 销售确认自动出库 ---------------- */
let soId = 0;
{
  console.log('\n④ 销售确认：校验并自动出库');
  // 4-1 未选序列号 → 拦截（管序列号商品必须指定到件）
  soId = await createSale(db, OWN, { customer_id: 1, warehouse_id: 1, note: '卖 2 台' },
    [{ product_id: 1, qty: 2, price: 32000, unit: '台' }]);
  const bad0 = await confirmSale(db, OWN, soId);
  t('未选序列号被拦截（serial_required）', bad0 && bad0.error === 'serial_required', JSON.stringify(bad0));
  const st0 = await one(db, `SELECT status FROM sales_orders WHERE id=?`, soId);
  t('拦截时未改单据状态（仍是草稿）', st0.status === 'draft', st0.status);

  // 4-2 数量不符 → 拦截
  const r1 = await confirmSale(db, OWN, soId, { force: false });
  const soi = await one(db, `SELECT id FROM sales_items WHERE order_id=?`, soId);
  await db.prepare(`UPDATE sales_items SET serial_nos=? WHERE id=?`).bind('PZ-001', soi.id).run();
  const bad1 = await confirmSale(db, OWN, soId);
  t('数量不符被拦截（2 需 1 给）', bad1 && bad1.error === 'serial_qty_mismatch', JSON.stringify(bad1));

  // 4-3 不存在的件 → 拦截
  await db.prepare(`UPDATE sales_items SET serial_nos=? WHERE id=?`).bind('PZ-001,PZ-999', soi.id).run();
  const bad2 = await confirmSale(db, OWN, soId);
  t('不存在的 SN 被拦截（serial_not_found）', bad2 && bad2.error === 'serial_not_found', JSON.stringify(bad2));

  // 4-4 串仓 → 拦截（件在主仓，销售仓选服务站仓）
  await db.prepare(`UPDATE sales_orders SET warehouse_id=2 WHERE id=?`).bind(soId).run();
  await db.prepare(`UPDATE sales_items SET serial_nos=? WHERE id=?`).bind('PZ-001,PZ-002', soi.id).run();
  const bad3 = await confirmSale(db, OWN, soId);
  t('串仓被拦截（serial_wrong_warehouse）', bad3 && bad3.error === 'serial_wrong_warehouse', JSON.stringify(bad3));
  await db.prepare(`UPDATE sales_orders SET warehouse_id=1 WHERE id=?`).bind(soId).run();

  // 4-5 正确 → 出库成功
  const good = await confirmSale(db, OWN, soId);
  t('正确 SN 出库成功', good && !!good.ok, JSON.stringify(good));
  t('返回出库 2 件', good && good.serials && good.serials.shipped === 2, JSON.stringify(good && good.serials));
  const s1 = await one(db, `SELECT * FROM product_serials WHERE owner=? AND sn='PZ-001'`, OWN);
  t('件状态 → 已售', s1.status === 'sold', s1.status);
  const so = await one(db, `SELECT code FROM sales_orders WHERE id=?`, soId);
  t('out_ref = 销售单号', s1.out_ref === so.code, `${s1.out_ref} vs ${so.code}`);
  t('挂客户', Number(s1.party_id) === 1 && s1.party_kind === 'customer', `${s1.party_id}/${s1.party_kind}`);
  t('质保到期已起算（离库即起算）', !!s1.warranty_until, String(s1.warranty_until));

  // 4-6 已售的件不能二次出库
  const soId2 = await createSale(db, OWN, { customer_id: 1, warehouse_id: 1 },
    [{ product_id: 1, qty: 1, price: 32000, unit: '台', serial_nos: 'PZ-001' }]);
  const bad4 = await confirmSale(db, OWN, soId2);
  t('已售件二次出库被拦截（serial_not_instock）', bad4 && bad4.error === 'serial_not_instock', JSON.stringify(bad4));
}

/* ---------------- ⑤ 作废回退 ---------------- */
{
  console.log('\n⑤ 单据作废：序列号回退');
  const before = await one(db, `SELECT COUNT(*) AS c FROM serial_events WHERE owner=?`, OWN);
  const r = await cancelSale(db, OWN, soId);
  t('销售作废成功', r && !!r.ok, JSON.stringify(r));
  t('回退 2 件', Number(r.serialsReverted) === 2, String(r && r.serialsReverted));
  const s1 = await one(db, `SELECT status FROM product_serials WHERE owner=? AND sn='PZ-001'`, OWN);
  t('件回到在库（可再售）', s1.status === 'instock', s1.status);
  const after = await one(db, `SELECT COUNT(*) AS c FROM serial_events WHERE owner=?`, OWN);
  t('回退写了反向流水（不物理删）', Number(after.c) > Number(before.c), `${before.c} → ${after.c}`);

  // 采购作废 → 退供应商（returned）
  const r2 = await cancelPurchase(db, OWN, poId);
  t('采购作废成功', r2 && !!r2.ok, JSON.stringify(r2));
  t('回退 3 件', Number(r2.serialsReverted) === 3, String(r2 && r2.serialsReverted));
  const s2 = await one(db, `SELECT status, party_kind FROM product_serials WHERE owner=? AND sn='PZ-003'`, OWN);
  t('件置为已退回', s2.status === 'returned', s2.status);
  t('挂到供应商（退给潍柴）', s2.party_kind === 'supplier', String(s2.party_kind));
}

/* ---------------- ⑥ 零影响 + 多账套隔离 ---------------- */
{
  console.log('\n⑥ 未启用序列号零影响 + 多账套隔离');
  // 商品 2 不管序列号：不填 SN 也应正常出库（不拦截）
  const soId3 = await createSale(db, OWN, { customer_id: 1, warehouse_id: 1 },
    [{ product_id: 2, qty: 5, price: 120, unit: '个' }]);
  const r = await confirmSale(db, OWN, soId3);
  t('未启用序列号的商品不受影响（直接出库）', r && !!r.ok, JSON.stringify(r));
  t('且未产生任何序列号件', (await listSerials(db, OWN, {})).total === 3, String((await listSerials(db, OWN, {})).total));
  const inv = await one(db, `SELECT qty FROM inventory WHERE owner=? AND product_id=2 AND warehouse_id=1`, OWN);
  t('库存照常扣减（50→45）', Number(inv.qty) === 45, String(inv.qty));

  // 多账套隔离：乙账套用甲账套的 SN 出库应被拦截
  const soId4 = await createSale(db, OTH, { warehouse_id: 3 },
    [{ product_id: 3, qty: 1, price: 1, unit: '台', serial_nos: 'PZ-001' }]);
  const bad = await confirmSale(db, OTH, soId4);
  t('跨账套 SN 不可见（serial_not_found）', bad && bad.error === 'serial_not_found', JSON.stringify(bad));
  const av = await listAvailableSerials(db, OTH, { productId: 1, warehouseId: 1 });
  t('选件接口跨账套为空', av.total === 0, String(av.total));
}

console.log(`\n===== v3.49 单据级序列号：通过 ${pass} / 失败 ${fail} =====\n`);
process.exit(fail ? 1 : 0);
