// BUG-5 回归：销售/采购单据作废后，批次台账（product_batches）必须反号回滚并追加反向 batch_moves 流水
// 运行：node --experimental-sqlite test/node/sale_purchase_void_batch.test.mjs
import { readFileSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import {
  createWarehouse, createProduct,
  createPurchase, confirmPurchase, cancelPurchase,
  createSale, confirmSale, cancelSale,
  listBatches, traceBatches,
} from '../../worker/src/store.js';

const DAY = 86400000;
const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
const MIG = ['002_multi_unit.sql', '003_share_flow.sql', '004_material_model_note.sql', '005_batch_expiry.sql']
  .map(f => readFileSync(new URL(`../../worker/schema_migrations/${f}`, import.meta.url), 'utf8'));

let pass = 0, fail = 0;
function t(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} ${extra}`); }
}

async function main() {
  const db = makeD1();
  applySql(db, schema);
  for (const m of MIG) applySql(db, m);
  const owner = 1102;
  db.exec(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(1102,'t2@t','测试','测试商户','x',${Date.now()})`);

  const wh = await createWarehouse(db, owner, '主仓', 'A区');
  const pMilk = await createProduct(db, owner, { name: '鲜牛奶', unit: '盒', cost_price: 2, sale_price: 5, track_batch: 1, shelf_life_days: 180 });
  const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10).replace(/-/g, '');
  const exp = new Date(Date.now() + 60 * DAY + 8 * 3600 * 1000).toISOString().slice(0, 10).replace(/-/g, '');

  // ---------- [1] 销售出库扣批 → 作废 → 批次回滚 ----------
  console.log('\n[1] 销售作废批次回滚');
  await confirmPurchase(db, owner, await createPurchase(db, owner, { supplier_id: null, warehouse_id: wh, note: '' },
    [{ product_id: pMilk, qty: 10, price: 2, unit: '盒', batch_no: 'B01', produced_at: today, expire_at: exp }]));
  let bs = (await listBatches(db, owner, { productId: pMilk })).rows;
  t('采购入库建批 B01/10', bs.length === 1 && bs[0].qty === 10, JSON.stringify(bs));

  const so1 = await createSale(db, owner, { customer_id: null, warehouse_id: wh, pay_method: 'cash', note: '' },
    [{ product_id: pMilk, qty: 4, price: 6, unit: '盒' }]);
  await confirmSale(db, owner, so1);
  bs = (await listBatches(db, owner, { productId: pMilk })).rows;
  t('销售出库扣批后 B01/6', bs[0].qty === 6, String(bs[0].qty));
  t('sale 批次流水 1 条(qty -4)', (await traceBatches(db, owner, 'sale', so1)).length === 1);

  const v1 = await cancelSale(db, owner, so1);
  t('作废成功', v1.ok === true, JSON.stringify(v1));
  bs = (await listBatches(db, owner, { productId: pMilk })).rows;
  t('作废后批次回滚 B01/10', bs[0].qty === 10, String(bs[0].qty));
  const canc = await traceBatches(db, owner, 'cancel_sale', so1);
  t('新增 cancel_sale 反向流水 +4', canc.length === 1 && canc[0].qty_change === 4, JSON.stringify(canc.map(c => c.qty_change)));

  // ---------- [2] 采购作废 → 批次回滚 ----------
  console.log('\n[2] 采购作废批次回滚');
  const po2 = await createPurchase(db, owner, { supplier_id: null, warehouse_id: wh, note: '' },
    [{ product_id: pMilk, qty: 5, price: 2, unit: '盒', batch_no: 'B02', produced_at: today, expire_at: exp }]);
  await confirmPurchase(db, owner, po2);
  bs = (await listBatches(db, owner, { productId: pMilk })).rows;
  t('采购入库建批 B02/5（B01 仍 10）', bs.find(b => b.batch_no === 'B02').qty === 5 && bs.find(b => b.batch_no === 'B01').qty === 10, JSON.stringify(bs.map(b => b.batch_no + ':' + b.qty)));

  const v2 = await cancelPurchase(db, owner, po2);
  t('采购作废成功', v2.ok === true, JSON.stringify(v2));
  bs = (await listBatches(db, owner, { productId: pMilk })).rows;
  t('采购作废后 B02 批次清零', (bs.find(b => b.batch_no === 'B02') || {}).qty === 0, JSON.stringify(bs.map(b => b.batch_no + ':' + b.qty)));
  t('B01 不受影响仍 10', bs.find(b => b.batch_no === 'B01').qty === 10, JSON.stringify(bs.map(b => b.batch_no + ':' + b.qty)));
  const canc2 = await traceBatches(db, owner, 'cancel_purchase', po2);
  t('新增 cancel_purchase 反向流水 -5', canc2.length === 1 && canc2[0].qty_change === -5, JSON.stringify(canc2.map(c => c.qty_change)));

  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error(e); process.exit(1); });
