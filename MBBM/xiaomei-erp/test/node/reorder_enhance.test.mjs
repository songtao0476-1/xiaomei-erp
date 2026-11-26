// v3.22 智能补货增强：全仓汇总 + 供应商自动带出 + 按仓库/供应商拆分生成草稿
// 运行：node --experimental-sqlite test/node/reorder_enhance.test.mjs
import { readFileSync, readdirSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import {
  createWarehouse, createProduct, adjustInventory,
  createPurchase, confirmPurchase,
  reportReorderSuggestions, reportReorderSuggestionsAll,
  productLastSuppliers, createReorderPurchaseOrders,
} from '../../worker/src/store.js';

const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
let pass = 0, fail = 0;
function t(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} ${extra}`); }
}
const invQty = (db, o, pid, wh) => Number((db.raw.prepare(`SELECT qty FROM inventory WHERE owner=? AND product_id=? AND warehouse_id=?`).get(o, pid, wh) || {}).qty || 0);
const poStatus = (db, id) => (db.raw.prepare(`SELECT status,supplier_id,warehouse_id,code FROM purchase_orders WHERE id=?`).get(id) || {});

async function main() {
  const db = makeD1();
  applySql(db, schema);
  // 叠加全量迁移（与生产环境 schema+迁移 成型一致；schema.sql 为历史合并态，缺部分列）
  const migDir = new URL('../../worker/schema_migrations/', import.meta.url);
  for (const f of readdirSync(migDir).filter(x => x.endsWith('.sql')).sort()) applySql(db, readFileSync(new URL(f, migDir), 'utf8'));
  const owner = 3220;
  db.exec(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(${owner},'r@t','补货测试','补货商户','x',${Date.now()})`);
  const wh1 = await createWarehouse(db, owner, '中心库');
  const wh2 = await createWarehouse(db, owner, '服务站');
  // 三类商品：p1/p2 低库存触发补货；p3 库存充足（两仓均≥安全库存→排除）
  const p1 = await createProduct(db, owner, { name: '液压滤芯', unit: '个', cost_price: 120, sale_price: 200, safety_stock: 100 });
  const p2 = await createProduct(db, owner, { name: '斗齿', unit: '个', cost_price: 80, sale_price: 150, safety_stock: 50 });
  const p3 = await createProduct(db, owner, { name: '机油', unit: '桶', cost_price: 300, sale_price: 480, safety_stock: 20 });
  // 期初库存：wh1 低库存、wh2 同样低；p3 两仓均充足
  await adjustInventory(db, owner, p1, wh1, 10);
  await adjustInventory(db, owner, p2, wh1, 5);
  await adjustInventory(db, owner, p3, wh1, 500);
  await adjustInventory(db, owner, p1, wh2, 10);
  await adjustInventory(db, owner, p2, wh2, 5);
  await adjustInventory(db, owner, p3, wh2, 500);

  console.log('\n[1] 单仓补货建议（wh1）');
  const s1 = await reportReorderSuggestions(db, owner, wh1);
  const ids1 = s1.map(x => x.product_id).sort();
  t('仅 p1/p2 进入建议（p3 充足排除）', ids1.length === 2 && ids1.includes(p1) && ids1.includes(p2) && !ids1.includes(p3), JSON.stringify(ids1));
  const r1 = s1.find(x => x.product_id === p1);
  t('p1 建议量 = max(安全库存,0) − 当前(10) = 90', r1 && r1.suggest_qty === 90, JSON.stringify(r1));
  t('p1 估算金额 = 90×120 = 10800', r1 && r1.est_amount === 10800, JSON.stringify(r1));

  console.log('\n[2] 全仓汇总补货建议');
  const all = await reportReorderSuggestionsAll(db, owner);
  t('返回两个仓库', all.length === 2, JSON.stringify(all.map(g => g.warehouse_name)));
  const g1 = all.find(g => g.warehouse_id === wh1);
  const g2 = all.find(g => g.warehouse_id === wh2);
  t('中心库含 p1/p2', g1 && g1.rows.length === 2, JSON.stringify(g1 && g1.rows.map(r => r.product_id)));
  t('服务站含 p1/p2', g2 && g2.rows.length === 2, JSON.stringify(g2 && g2.rows.map(r => r.product_id)));

  // 供应商 + 已确认采购（记录最近供应商，放在建议断言之后，避免干扰库存计算）
  db.raw.prepare(`INSERT INTO suppliers(owner,name,phone) VALUES(?, '中联配件厂', '1')`).run(owner);
  const supA = db.raw.prepare(`SELECT id FROM suppliers WHERE owner=? AND name=?`).get(owner, '中联配件厂').id;
  db.raw.prepare(`INSERT INTO suppliers(owner,name,phone) VALUES(?, '齿座专营', '1')`).run(owner);
  const supB = db.raw.prepare(`SELECT id FROM suppliers WHERE owner=? AND name=?`).get(owner, '齿座专营').id;
  await confirmPurchase(db, owner, await createPurchase(db, owner, { warehouse_id: wh1, supplier_id: supA }, [{ product_id: p1, qty: 30, price: 120 }]));
  await confirmPurchase(db, owner, await createPurchase(db, owner, { warehouse_id: wh1, supplier_id: supB }, [{ product_id: p2, qty: 20, price: 80 }]));

  console.log('\n[3] 商品最近采购供应商映射');
  const sm = await productLastSuppliers(db, owner, [p1, p2, p3]);
  t('p1 → supA', sm[p1] === supA, JSON.stringify(sm));
  t('p2 → supB', sm[p2] === supB, JSON.stringify(sm));
  t('p3 无采购记录 → 不返回', !(p3 in sm), JSON.stringify(sm));

  console.log('\n[4] 一键生成采购单草稿（按仓库/供应商拆分，确认前不触库存）');
  const invBefore = invQty(db, owner, p1, wh1);
  const items = [
    { product_id: p1, qty: 90, price: 120, warehouse_id: wh1, supplier_id: supA },
    { product_id: p2, qty: 45, price: 80, warehouse_id: wh1, supplier_id: supB },
    { product_id: p1, qty: 88, price: 120, warehouse_id: wh2 },           // 服务站无供应商
  ];
  const res = await createReorderPurchaseOrders(db, owner, items);
  t('生成 3 张草稿（wh1按supA/supB拆2 + wh2无供应商1）', res.created && res.created.length === 3, JSON.stringify(res));
  t('每张草稿都有单号', res.created.every(c => c.code && c.id > 0), JSON.stringify(res));
  t('全部为 draft 状态', res.created.every(c => poStatus(db, c.id).status === 'draft'), JSON.stringify(res.created.map(c => poStatus(db, c.id).status)));
  const invAfter = invQty(db, owner, p1, wh1);
  t('生成草稿不触库存（p1/wh1 仍=' + invBefore + '）', invAfter === invBefore, 'before=' + invBefore + ' after=' + invAfter);

  console.log('\n[5] 确认草稿后库存才增加（不变量校验）');
  const wh1SupA = res.created.find(c => c.warehouse_id === wh1 && c.supplier_id === supA);
  await confirmPurchase(db, owner, wh1SupA.id);
  const invConf = invQty(db, owner, p1, wh1);
  t('确认 wh1/supA 草稿后 p1/wh1 = ' + (invBefore + 90), invConf === invBefore + 90, 'got ' + invConf);

  console.log('\n[6] 越权/非法数据防护');
  const bad = await createReorderPurchaseOrders(db, owner, [{ product_id: 999999, qty: 1, price: 1, warehouse_id: wh1 }]);
  t('非法商品被拒（bad_product）', bad.error === 'bad_product', JSON.stringify(bad));
  const empty = await createReorderPurchaseOrders(db, owner, []);
  t('空明细被拒（empty）', empty.error === 'empty', JSON.stringify(empty));

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error('测试异常:', e); process.exit(2); });
