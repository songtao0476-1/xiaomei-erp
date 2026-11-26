// v3.114 价格口径闭环（根治 v3.112 留待的独立轮）：sales_items / purchase_items 逐行溯源 price_source
// 运行： node --experimental-sqlite test/node/v314_price_source.test.mjs
//
// 覆盖：
//   ① 无客户专属价/档价 + 带 customer_id → 落 price_source='sale_price'，price 数值不变
//   ② 客户有专属价且订单价与之匹配 → 'customer_price'
//   ③ 客户有专属价但订单价为手填（不匹配）→ 'sale_price'（保手填价，绝不强行套价）
//   ④ 散客（无 customer_id）→ 'sale_price'
//   ⑤ 三端显式传 price_source='manual' → 落 'manual'
//   ⑥ updateSale 重写草稿明细 → 来源仍正确标注
//   ⑦ 采购侧（createPurchase）→ price_source='purchase_price'（列 DEFAULT，零代码改动）
// 关键：所有场景 price 数值均不被动，仅新增溯源标签 —— 无人配价时行为完全不变。
import { readFileSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import {
  createWarehouse, createProduct, createParty,
  createSale, updateSale, createPurchase,
} from '../../worker/src/store.js';

const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');

let pass = 0, fail = 0;
function t(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} ${String(extra).slice(0, 220)}`); }
}

async function seed(db, owner) {
  // createWarehouse / createProduct / createParty 均返回 id 数字本身
  const wh = await createWarehouse(db, owner, '主仓', 'A');
  const pA = await createProduct(db, owner, { name: 'A商品', unit: '个', cost_price: 5, sale_price: 100 });
  const cust = await createParty(db, 'customers', owner, { name: '测试客户' });
  const sup = await createParty(db, 'suppliers', owner, { name: '测试供应商' });
  return { wh, pA, cust, sup };
}

async function main() {
  const db = makeD1();
  applySql(db, schema);
  const owner = 1;
  const { wh, pA, cust, sup } = await seed(db, owner);

  const si = (oid) => db.raw.prepare('SELECT price, price_source, qty FROM sales_items WHERE order_id=?').get(oid);
  const pi = (oid) => db.raw.prepare('SELECT price, price_source FROM purchase_items WHERE order_id=?').get(oid);

  // ① 无专属价 + 带 customer_id，price=默认售价 100 → sale_price
  const sidA = await createSale(db, owner, { customer_id: cust, warehouse_id: wh },
    [{ product_id: pA, qty: 1, price: 100 }]);
  let r = si(sidA);
  t('① 无配置客户→sale_price 且价格不变', r.price === 100 && r.price_source === 'sale_price', JSON.stringify(r));

  // ② 插专属价 90，price=90 → customer_price
  await db.exec(`INSERT INTO customer_prices(owner,customer_id,product_id,price,created_at) VALUES(${owner},${cust},${pA},90,strftime('%s','now'))`);
  const sidB = await createSale(db, owner, { customer_id: cust, warehouse_id: wh },
    [{ product_id: pA, qty: 1, price: 90 }]);
  r = si(sidB);
  t('② 专属价匹配→customer_price', r.price === 90 && r.price_source === 'customer_price', JSON.stringify(r));

  // ③ 专属价 90 但手填 120（不匹配）→ sale_price（保手填价）
  const sidB2 = await createSale(db, owner, { customer_id: cust, warehouse_id: wh },
    [{ product_id: pA, qty:1, price: 120 }]);
  r = si(sidB2);
  t('③ 手填价不匹配→sale_price（保手填）', r.price === 120 && r.price_source === 'sale_price', JSON.stringify(r));

  // ④ 散客（无 customer_id）→ sale_price
  const sidD = await createSale(db, owner, { warehouse_id: wh },
    [{ product_id: pA, qty: 1, price: 100 }]);
  r = si(sidD);
  t('④ 散客→sale_price', r.price === 100 && r.price_source === 'sale_price', JSON.stringify(r));

  // ⑤ 显式 price_source='manual' → 落 manual
  const sidE = await createSale(db, owner, { customer_id: cust, warehouse_id: wh },
    [{ product_id: pA, qty: 1, price: 120, price_source: 'manual' }]);
  r = si(sidE);
  t('⑤ 显式manual→manual', r.price === 120 && r.price_source === 'manual', JSON.stringify(r));

  // ⑥ updateSale 重写草稿明细 → 来源仍正确
  await updateSale(db, owner, sidA, { customer_id: cust, warehouse_id: wh },
    [{ product_id: pA, qty: 2, price: 100 }]);
  r = si(sidA);
  t('⑥ updateSale重写→sale_price 且qty更新', r.qty === 2 && r.price === 100 && r.price_source === 'sale_price', JSON.stringify(r));

  // ⑦ 采购侧 → purchase_price
  const pidB = await createPurchase(db, owner, { supplier_id: sup, warehouse_id: wh },
    [{ product_id: pA, qty: 1, price: 80 }]);
  r = pi(pidB);
  t('⑦ 采购→purchase_price', r.price === 80 && r.price_source === 'purchase_price', JSON.stringify(r));

  console.log(`\n价格口径闭环测试：${pass} 通过 / ${fail} 失败`);
  if (fail) process.exit(1);
}
main().catch(e => { console.error('致命错误:', e); process.exit(1); });
