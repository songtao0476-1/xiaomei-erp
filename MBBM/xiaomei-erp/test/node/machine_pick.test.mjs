// 整机销售手动指定机号（v3.3）—— sales_items.machine_id 精确挑机
// 运行：node --experimental-sqlite test/node/machine_pick.test.mjs
import { readFileSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import {
  createWarehouse, createProduct, adjustInventory,
  createMachineModel, createMachine, listMachines, getSaleItems,
  createSale, confirmSale, cancelSale,
} from '../../worker/src/store.js';

const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
const MIG = ['002_multi_unit.sql', '003_share_flow.sql', '004_material_model_note.sql', '005_batch_expiry.sql', '007_machine_sale.sql']
  .map(f => readFileSync(new URL(`../../worker/schema_migrations/${f}`, import.meta.url), 'utf8'));

let pass = 0, fail = 0;
function t(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} ${extra}`); }
}
async function listAll(db, owner) { return (await listMachines(db, owner, { pageSize: 200 })).rows; }

async function main() {
  const db = makeD1();
  applySql(db, schema);
  for (const m of MIG) applySql(db, m);
  const owner = 6002;
  db.exec(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(6002,'mp@t','整机商','整机','x',${Date.now()})`);
  const wh = await createWarehouse(db, owner, '展示库');
  const wh2 = await createWarehouse(db, owner, '其他库');
  db.exec(`INSERT INTO customers(owner,name,contact,phone) VALUES(6002,'湖南中联客户','李','139')`);
  const cust = await db.prepare('SELECT id FROM customers WHERE owner=?').bind(owner).first();

  console.log('\n[1] 机型 + 整机商品 + 多台在库机');
  const mdl = await createMachineModel(db, owner, { name: 'ZE215E', brand: '中联重科', mtype: '挖掘机' });
  const macProd = await createProduct(db, owner, { name: 'ZE215E 挖掘机(整机)', machine_model_id: mdl.id, unit: '台', cost_price: 500000, sale_price: 620000 });
  const m1 = await createMachine(db, owner, { machine_no: 'ZE-001', model_id: mdl.id, mtype: '挖掘机', status: 'instock', warehouse_id: wh });
  const m2 = await createMachine(db, owner, { machine_no: 'ZE-002', model_id: mdl.id, mtype: '挖掘机', status: 'instock', warehouse_id: wh });
  const m3 = await createMachine(db, owner, { machine_no: 'ZE-003', model_id: mdl.id, mtype: '挖掘机', status: 'instock', warehouse_id: wh2 });
  // 提取各台 id
  const all = await listAll(db, owner);
  const idOf = (no) => all.find(x=>x.machine_no===no).id;

  console.log('\n[2] 手动指定 ZE-002 售出（非建档首位）');
  const sale = await createSale(db, owner, { customer_id: cust.id, warehouse_id: wh },
    [{ product_id: macProd, qty: 1, price: 620000, machine_id: idOf('ZE-002') }]);
  const cs = await confirmSale(db, owner, sale);
  t('手动指定机确认成功', cs.ok && !cs.error, JSON.stringify(cs));
  t('实际卖出 ZE-002', cs.machinesSold && cs.machinesSold[0] && cs.machinesSold[0].machine_no === 'ZE-002', JSON.stringify(cs.machinesSold));
  const after = await listAll(db, owner);
  t('ZE-002 置 sold', after.find(x=>x.machine_no==='ZE-002').status === 'sold');
  t('ZE-001 仍在库（未被误挑）', after.find(x=>x.machine_no==='ZE-001').status === 'instock');
  const its1 = await getSaleItems(db, sale);
  t('sales_items 记录了 machine_id', its1.length && Number(its1[0].machine_id) === Number(idOf('ZE-002')), 'its1=' + JSON.stringify(its1.map(x=>({mid:x.machine_id,id:Number(idOf("ZE-002"))}))));

  console.log('\n[3] 指定已不在库/已售机 → 拒');
  const saleBad = await createSale(db, owner, { customer_id: cust.id, warehouse_id: wh },
    [{ product_id: macProd, qty: 1, price: 620000, machine_id: idOf('ZE-002') }]); // ZE-002 已 sold
  const csBad = await confirmSale(db, owner, saleBad);
  t('指定已售机被拒(machine_unavailable)', csBad.error === 'machine_unavailable', JSON.stringify(csBad));

  console.log('\n[4] 指定在其它仓的机 → 拒');
  const saleOther = await createSale(db, owner, { customer_id: cust.id, warehouse_id: wh },
    [{ product_id: macProd, qty: 1, price: 620000, machine_id: idOf('ZE-003') }]);
  const csOther = await confirmSale(db, owner, saleOther);
  t('指定他仓机被拒(machine_unavailable)', csOther.error === 'machine_unavailable', JSON.stringify(csOther));

  console.log('\n[5] 手动指定单取消 → 回退该机在库');
  const canc = await cancelSale(db, owner, sale);
  t('取消成功', canc && !canc.error, JSON.stringify(canc));
  const afterCancel = await listAll(db, owner);
  t('ZE-002 回到在库', afterCancel.find(x=>x.machine_no==='ZE-002').status === 'instock');

  console.log('\n[6] 不指定 → 仍自动挑建档序');
  const sale2 = await createSale(db, owner, { customer_id: cust.id, warehouse_id: wh },
    [{ product_id: macProd, qty: 1, price: 620000 }]);
  const cs2 = await confirmSale(db, owner, sale2);
  t('自动挑 ZE-001（此时 001/002 都在库，取建档序最小）', cs2.machinesSold && cs2.machinesSold[0].machine_no === 'ZE-001', JSON.stringify(cs2.machinesSold));

  console.log('\n[7] 普通配件照常不受影响');
  const part = await createProduct(db, owner, { name: '回转支承', unit: '件' });
  await adjustInventory(db, owner, part, wh, 30);
  const saleP = await createSale(db, owner, { customer_id: cust.id, warehouse_id: wh },
    [{ product_id: part, qty: 5, price: 2000 }]);
  const csP = await confirmSale(db, owner, saleP);
  t('配件销售正常', csP.ok && !csP.error, JSON.stringify(csP));

  console.log(`\n===== machine_pick 测试完成：通过 ${pass} / 失败 ${fail} =====`);
  process.exit(fail ? 1 : 0);
}
main();
