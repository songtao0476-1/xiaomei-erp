// 整机销售联动（v3.2）—— 整机商品(机型聚合)销售自动置 sold + 取消回退
// 运行：node --experimental-sqlite test/node/machine_sale.test.mjs
import { readFileSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import {
  createWarehouse, createProduct, adjustInventory,
  createMachineModel, createMachine, listMachines,
  createSale, confirmSale, cancelSale, salePrintData,
} from '../../worker/src/store.js';

const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
const MIG = ['002_multi_unit.sql', '003_share_flow.sql', '004_material_model_note.sql', '005_batch_expiry.sql']
  .map(f => readFileSync(new URL(`../../worker/schema_migrations/${f}`, import.meta.url), 'utf8'));

let pass = 0, fail = 0;
function t(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} ${extra}`); }
}
async function listAllMachines(db, owner) {
  const l = await listMachines(db, owner, { pageSize: 200 });
  return l.rows;
}

async function main() {
  const db = makeD1();
  applySql(db, schema);
  for (const m of MIG) applySql(db, m);
  const owner = 4004;
  db.exec(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(4004,'mc@t','整机商','整机事业','x',${Date.now()})`);
  const wh = await createWarehouse(db, owner, '整机展示库');
  const wh2 = await createWarehouse(db, owner, '配件库');

  // 客户（用 SQL 直插，稳）
  db.exec(`INSERT INTO customers(owner,name,contact,phone) VALUES(4004,'华北中联代理','赵','1350000')`);
  const cust = await db.prepare('SELECT id FROM customers WHERE owner=? AND name=?').bind(owner, '华北中联代理').first();

  console.log('\n[1] 机型 → 整机商品绑定');
  const mdl = await createMachineModel(db, owner, { name: 'ZE370E', brand: '中联重科', mtype: '挖掘机' });
  const macProd = await createProduct(db, owner, { name: 'ZE370E 挖掘机(整机)', machine_model_id: mdl.id, unit: '台', cost_price: 800000, sale_price: 950000 });
  t('整机商品创建返回 id', Number(macProd) > 0, String(macProd));
  const dup = await createProduct(db, owner, { name: 'ZE370E 整机2', machine_model_id: mdl.id, unit: '台' });
  t('同机型第二个整机商品被拒(model_dup)', dup && dup.error === 'model_dup', JSON.stringify(dup));
  const badMdl = await createProduct(db, owner, { name: '幽灵整机', machine_model_id: 9999 });
  t('机型不存在被拒(model_not_found)', badMdl && badMdl.error === 'model_not_found', JSON.stringify(badMdl));
  // 普通配件照常
  const part = await createProduct(db, owner, { name: '斗齿', unit: '个', cost_price: 80, sale_price: 150 });
  await adjustInventory(db, owner, part, wh2, 20);

  console.log('\n[2] 在库机器 = 整机商品可售台数');
  const m1 = await createMachine(db, owner, { machine_no: 'ZE370E-0001', model_id: mdl.id, mtype: '挖掘机', status: 'instock', warehouse_id: wh });
  const m2 = await createMachine(db, owner, { machine_no: 'ZE370E-0002', model_id: mdl.id, mtype: '挖掘机', status: 'instock', warehouse_id: wh });
  const mOther = await createMachine(db, owner, { machine_no: 'ZE370E-0003', model_id: mdl.id, mtype: '挖掘机', status: 'instock', warehouse_id: wh2 });
  t('两台在展示库 + 一台配件库', m1.ok && m2.ok && mOther.ok);
  const rows0 = await listAllMachines(db, owner);
  t('共 3 台在库', rows0.filter(x=>x.status==='instock').length === 3);

  console.log('\n[3] 销售整机 → 自动挑机置 sold');
  const sale1 = await createSale(db, owner, { customer_id: cust.id, warehouse_id: wh }, [{ product_id: macProd, qty: 1, price: 950000 }]);
  const cs1 = await confirmSale(db, owner, sale1);
  t('整机销售确认成功且带出所售机', cs1.ok && !cs1.error && cs1.machinesSold && cs1.machinesSold.length === 1, JSON.stringify(cs1));
  const soldNo = cs1.machinesSold[0].machine_no;
  t('卖出的是 ZE370E-0001（按建档序）', soldNo === 'ZE370E-0001', soldNo);
  const after1 = await listAllMachines(db, owner);
  const sold1 = after1.find(x=>x.machine_no==='ZE370E-0001');
  t('该机已置 sold', sold1.status === 'sold', sold1.status);
  t('记录销售客户', Number(sold1.customer_id) === Number(cust.id));
  t('记录销售单溯源', Number(sold1.sold_sale_id) === Number(sale1), String(sold1.sold_sale_id));
  t('记录成交价', Number(sold1.sold_price) === 950000);
  t('记录销售日期', !!sold1.sale_date);
  // 配件库那台未被误卖（销售仓=wh）
  t('配件库那台仍在库', after1.find(x=>x.machine_no==='ZE370E-0003').status === 'instock');

  console.log('\n[4] 跨仓不误扣 + 售罄拦截');
  const sale2 = await createSale(db, owner, { warehouse_id: wh }, [{ product_id: macProd, qty: 1, price: 950000 }]);
  const cs2 = await confirmSale(db, owner, sale2);
  t('第二台卖出成功', cs2.ok && cs2.machinesSold && cs2.machinesSold[0].machine_no === 'ZE370E-0002', JSON.stringify(cs2));
  // 展示库已无 in-stock（2 台都卖出）→ 第三单缺机
  const sale3 = await createSale(db, owner, { warehouse_id: wh }, [{ product_id: macProd, qty: 1, price: 950000 }]);
  const cs3 = await confirmSale(db, owner, sale3);
  t('展示库售罄被拦(insufficient_machine avail=0)', cs3.error === 'insufficient_machine' && Number(cs3.avail) === 0, JSON.stringify(cs3));
  // 配件库有 1 台该机型 → 从配件库仓库销售可卖
  const sale3b = await createSale(db, owner, { warehouse_id: wh2 }, [{ product_id: macProd, qty: 1, price: 950000 }]);
  const cs3b = await confirmSale(db, owner, sale3b);
  t('配件库那台可被卖出', cs3b.ok && cs3b.machinesSold && cs3b.machinesSold[0].machine_no === 'ZE370E-0003', JSON.stringify(cs3b));

  console.log('\n[5] 取消销售 → 自动回退在库');
  const c1 = await cancelSale(db, owner, sale1);
  t('取消成功且回退 1 台', c1.ok && Number(c1.machinesReverted) === 1, JSON.stringify(c1));
  const afterC = await listAllMachines(db, owner);
  const back1 = afterC.find(x=>x.machine_no==='ZE370E-0001');
  t('ZE370E-0001 回到在库', back1.status === 'instock', back1.status);
  t('回退清除客户/日期/单号/成交价', back1.customer_id == null && back1.sale_date == null && back1.sold_sale_id == null && back1.sold_price == null, JSON.stringify({c:back1.customer_id,d:back1.sale_date,s:back1.sold_sale_id,p:back1.sold_price}));
  // 已售清单里只剩 2 台（0002、0003）
  const soldList = afterC.filter(x=>x.status==='sold');
  t('当前已售=2 台', soldList.length === 2, String(soldList.length));
  // 取消后再卖 0001
  const saleR = await createSale(db, owner, { warehouse_id: wh }, [{ product_id: macProd, qty: 1, price: 900000 }]);
  const csR = await confirmSale(db, owner, saleR);
  t('回退后再卖出 0001 成功', csR.ok && csR.machinesSold && csR.machinesSold[0].machine_no === 'ZE370E-0001', JSON.stringify(csR));

  console.log('\n[6] 配件普通销售回归（确认未破坏）');
  const pSale = await createSale(db, owner, { customer_id: cust.id, warehouse_id: wh2 }, [{ product_id: part, qty: 5, price: 150 }]);
  const cp = await confirmSale(db, owner, pSale);
  t('配件销售确认成功(无 machinesSold)', cp.ok && !cp.error && (!cp.machinesSold || !cp.machinesSold.length), JSON.stringify(cp));
  const inv = await db.prepare('SELECT qty FROM inventory WHERE owner=? AND product_id=? AND warehouse_id=?').bind(owner, part, wh2).first();
  t('配件库存 20→15', Number(inv.qty) === 15, 'qty=' + inv.qty);

  console.log('\n[7] 整机销售单可打印/列表明细带出商品');
  const print = await salePrintData(db, owner, saleR);
  t('整机销售打印数据可用', print && (print.items || []).length >= 1, JSON.stringify(print).slice(0,80));

  console.log(`\n===== 整机销售联动单测：${pass} 通过 / ${fail} 失败 =====`);
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error('ERR', e); process.exit(2); });
