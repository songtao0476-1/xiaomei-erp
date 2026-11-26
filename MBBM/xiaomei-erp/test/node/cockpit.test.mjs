// v3.23 经营驾驶舱聚合：reportCockpit 聚合正确性与净利不变量
// 运行：node --experimental-sqlite test/node/cockpit.test.mjs
import { readFileSync, readdirSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import {
  createWarehouse, createProduct, adjustInventory,
  createSale, confirmSale, createPurchase, confirmPurchase,
  createServiceOrder, addExpense, reportCockpit,
} from '../../worker/src/store.js';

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
  for (const f of readdirSync(migDir).filter(x => x.endsWith('.sql')).sort()) applySql(db, readFileSync(new URL(f, migDir), 'utf8'));
  const owner = 3230;
  db.exec(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(${owner},'c@t','驾驶舱','商户','x',${Date.now()})`);
  const wh = await createWarehouse(db, owner, '中心库');
  const p1 = await createProduct(db, owner, { name: '液压滤芯', unit: '个', cost_price: 120, sale_price: 200, safety_stock: 100 });
  const p2 = await createProduct(db, owner, { name: '斗齿', unit: '个', cost_price: 80, sale_price: 150, safety_stock: 50 });
  await adjustInventory(db, owner, p1, wh, 10);   // 低库存（10<100）
  await adjustInventory(db, owner, p2, wh, 100);  // 充足
  db.raw.prepare(`INSERT INTO customers(owner,name,contact,phone) VALUES(?, '内蒙路桥','张','1')`).run(owner);
  const cust = db.raw.prepare(`SELECT id FROM customers WHERE owner=? AND name=?`).get(owner, '内蒙路桥');
  db.raw.prepare(`INSERT INTO suppliers(owner,name,phone) VALUES(?, '中联配件厂', '1')`).run(owner);
  const sup = db.raw.prepare(`SELECT id FROM suppliers WHERE owner=? AND name=?`).get(owner, '中联配件厂');

  console.log('\n[1] 赊销 + 赊购 + 费用 + 在修工单');
  const sale = await createSale(db, owner, { customer_id: cust.id, warehouse_id: wh }, [{ product_id: p1, qty: 10, price: 200 }]);
  await confirmSale(db, owner, sale);
  const pur = await createPurchase(db, owner, { supplier_id: sup.id, warehouse_id: wh }, [{ product_id: p1, qty: 5, price: 120 }]);
  await confirmPurchase(db, owner, pur);
  await addExpense(db, owner, { amount: 200, category: '房租' }, 1);
  await createServiceOrder(db, owner, { customer_id: cust.id, warehouse_id: wh, status: 'progress' }, []);

  console.log('\n[2] reportCockpit 聚合');
  const d = await reportCockpit(db, owner);
  const p = d.profit || {};
  t('overview.today_sales = 2000', Number(d.overview.today_sales) === 2000, JSON.stringify(d.overview.today_sales));
  t('应收 total_due = 2000（赊销未收）', Number(d.ar.total_due) === 2000, JSON.stringify(d.ar.total_due));
  t('应付 total_due = 600（赊购未付）', Number(d.ap.total_due) === 600, JSON.stringify(d.ap.total_due));
  t('profit.revenue = 2000', Number(p.revenue) === 2000, JSON.stringify(p.revenue));
  t('profit.gross = 800（(200-120)*10）', Number(p.gross) === 800, JSON.stringify(p.gross));
  t('profit.month_expense = 200', Number(p.month_expense) === 200, JSON.stringify(p.month_expense));
  t('profit.net_profit = 600（毛利800-费200）', Number(p.net_profit) === 600, JSON.stringify(p.net_profit));
  t('cash.byDay 为数组', Array.isArray(d.cash.byDay));
  t('inventory.aging 为4段', Array.isArray(d.inventory.aging) && d.inventory.aging.length === 4, JSON.stringify(d.inventory.aging && d.inventory.aging.length));
  // 库存货值：p1 期初10 - 售出10 + 采购5 = 5，p2 期初100；5*120 + 100*80 = 8600
  t('inventory.total_value = 8600（p1:5*120 + p2:100*80）', Number(d.inventory.total_value) === 8600, JSON.stringify(d.inventory.total_value));
  t('sales14 为数组', Array.isArray(d.sales14));
  t('low_stock 含低库存商品 p1（id 字段）', (d.low_stock || []).some(r => Number(r.id) === Number(p1) && Number(r.total_qty) <= Number(r.safety_stock)), JSON.stringify(d.low_stock.map(r => r.id)));
  t('top_products 含 p1（营收2000，id 字段）', (d.top_products || []).some(r => Number(r.id) === Number(p1)), JSON.stringify(d.top_products.map(r => r.id)));
  t('service_open = 1（在修工单）', Number(d.service_open) === 1, JSON.stringify(d.service_open));

  console.log(`\n===== 经营驾驶舱聚合测试：通过 ${pass} / 失败 ${fail} =====`);
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error('FATAL', e); process.exit(2); });
