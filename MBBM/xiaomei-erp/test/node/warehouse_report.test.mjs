// 网点聚合报表（v3.5）—— 多网点汇总卡片 + 单网点下钻
// 运行：node --experimental-sqlite test/node/warehouse_report.test.mjs
import { readFileSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import {
  createWarehouse, createProduct, adjustInventory, createMachineModel, createMachine,
  createSale, confirmSale,
  warehouseReportList, warehouseReportDetail,
} from '../../worker/src/store.js';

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
  const owner = 7001;
  db.exec(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(7001,'wr@t','网点','网点','x',${Date.now()})`);

  // 建网点：中心库 + 服务站(挂中心库) + 一普通仓(隔离用)
  const hub = await createWarehouse(db, owner, '长沙中心库', '', { kind: 'hub', code: 'HUB' });
  const st = await createWarehouse(db, owner, '衡阳服务站', '', { kind: 'station', code: 'ST-HY', parent_id: hub });
  const plain = await createWarehouse(db, owner, '隔离普通仓');
  // 配件
  const part = await createProduct(db, owner, { name: '液压滤芯', sku: 'HYL', cost_price: 50, sale_price: 90 });
  const part2 = await createProduct(db, owner, { name: '密封圈', sku: 'MFQ', cost_price: 10, sale_price: 25 });
  db.exec(`INSERT OR IGNORE INTO customers(owner,name,phone) VALUES(${owner},'衡阳某客户','13800000000')`);
  const cust = await db.prepare('SELECT id FROM customers WHERE owner=? AND name=?').bind(owner, '衡阳某客户').first();

  console.log('\n[1] 库存/整机可统计');
  await adjustInventory(db, owner, part, hub, 40);   // 中心库 40 件成本50 → 价值2000
  await adjustInventory(db, owner, part2, hub, 100); // 中心库 100 件成本10 → 1000
  await adjustInventory(db, owner, part, st, 8);      // 服务站 8 件 → 400
  const mdl = await createMachineModel(db, owner, { name: 'ZE370E', brand: '中联', mtype: '挖掘机' });
  const macProd = await createProduct(db, owner, { name: 'ZE370E 整机', sku: 'M-ZE370', cost_price: 800000, sale_price: 950000, machine_model_id: mdl.id });
  await createMachine(db, owner, { machine_no: 'ZE370E-001', model_id: mdl.id, status: 'instock', warehouse_id: st });
  await createMachine(db, owner, { machine_no: 'ZE370E-002', model_id: mdl.id, status: 'instock', warehouse_id: st });
  await createMachine(db, owner, { machine_no: 'ZE370E-003', model_id: mdl.id, status: 'sold', warehouse_id: st });
  let list = await warehouseReportList(db, owner);
  const hubRow = list.rows.find(w=>Number(w.id)===Number(hub));
  const stRow = list.rows.find(w=>Number(w.id)===Number(st));
  const plRow = list.rows.find(w=>Number(w.id)===Number(plain));
  t('中心库 2 类配件(140件/价值3000)', hubRow && hubRow.stock_kinds===2 && hubRow.stock_qty===140 && hubRow.stock_value===3000, JSON.stringify(hubRow));
  t('服务站 1 类配件(8件/价值400)', stRow && stRow.stock_kinds===1 && stRow.stock_qty===8 && stRow.stock_value===400, JSON.stringify(stRow && {k:stRow.stock_kinds,q:stRow.stock_qty,v:stRow.stock_value}));
  t('普通仓库存 0', plRow && plRow.stock_qty===0);
  t('服务站整机在库 2 台(sold不算)', stRow && stRow.machine_stock===2, JSON.stringify(stRow && stRow.machine_stock));

  console.log('\n[2] 销售/毛利归网点');
  // 服务站卖 8 个滤芯 ×90 =720，成本50 → 毛利8×40=320；卖给客户
  const s1 = await createSale(db, owner, { customer_id: cust.id, warehouse_id: st }, [{ product_id: part, qty: 8, price: 90 }]);
  await confirmSale(db, owner, s1);
  list = await warehouseReportList(db, owner);
  const stRow2 = list.rows.find(w=>Number(w.id)===Number(st));
  t('服务站累计销售 720 / 1单', stRow2 && stRow2.sale_total===720 && stRow2.sale_cnt===1, JSON.stringify(stRow2 && {s:stRow2.sale_total,c:stRow2.sale_cnt}));
  t('服务站销售毛利 320', stRow2 && stRow2.gross===320, JSON.stringify(stRow2 && stRow2.gross));
  t('服务站近30天销售 720', stRow2 && stRow2.sale_30d===720, JSON.stringify(stRow2 && stRow2.sale_30d));
  const hubRow2 = list.rows.find(w=>Number(w.id)===Number(hub));
  t('中心库无销售(仍0)', hubRow2 && hubRow2.sale_total===0 && hubRow2.sale_cnt===0);

  console.log('\n[3] 工单维度');
  db.exec(`INSERT INTO service_orders(owner,code,customer_id,warehouse_id,stype,fault_desc,parts_total,labor_fee,total,status,settle,created_at)
           VALUES(${owner},'WO-1',${cust.id},${st},'repair','换滤芯',400,100,500,'settle',200,${Date.now()})`);
  db.exec(`INSERT INTO service_orders(owner,code,customer_id,warehouse_id,stype,fault_desc,parts_total,labor_fee,total,status,settle,created_at)
           VALUES(${owner},'WO-2',${cust.id},${st},'repair','保养',200,50,250,'done',250,${Date.now()})`);
  db.exec(`INSERT INTO service_orders(owner,code,customer_id,warehouse_id,stype,fault_desc,parts_total,labor_fee,total,status,settle,created_at)
           VALUES(${owner},'WO-3',${cust.id},${hub},'maintain','中心库试单',100,0,100,'open',0,${Date.now()})`);
  list = await warehouseReportList(db, owner);
  const stS = list.rows.find(w=>Number(w.id)===Number(st));
  const hubS = list.rows.find(w=>Number(w.id)===Number(hub));
  t('服务站工单2张、配件600、工时150', stS && stS.svc_cnt===2 && stS.svc_parts===600 && stS.svc_labor===150, JSON.stringify(stS && {c:stS.svc_cnt,p:stS.svc_parts,l:stS.svc_labor}));
  // 未结 = settle/done 中 total-settle >0：WO-1 500-200=300；WO-2 250-250=0 → 未结300
  t('服务站未结款 300', stS && stS.svc_unpaid===300, JSON.stringify(stS && stS.svc_unpaid));
  t('中心库工单 1 张(open不计未结)', hubS && hubS.svc_cnt===1 && hubS.svc_unpaid===0, JSON.stringify(hubS && {c:hubS.svc_cnt,u:hubS.svc_unpaid}));

  console.log('\n[4] 单仓下钻');
  const det = await warehouseReportDetail(db, owner, st);
  t('下钻返回该网点 + 近30天趋势有1日(销售720)', det && det.warehouse && Array.isArray(det.trend) && det.trend.reduce((s,d)=>s+Number(d.amt||0),0)===720, JSON.stringify(det && det.trend));
  t('下钻 lowstock 为该仓低库存件(滤芯8<=safety?0→不在) 或空数组', det && Array.isArray(det.lowstock));
  t('下钻 topParts 列出滤芯', det && det.topParts && det.topParts.some(x=>x.name && x.name.includes('滤芯')), JSON.stringify(det && det.topParts));
  const bad = await warehouseReportDetail(db, owner, 99999);
  t('不存在网点返回 null', bad===null);

  console.log(`\n===== warehouse_report 测试完成：通过 ${pass} / 失败 ${fail} =====`);
  process.exit(fail ? 1 : 0);
}
main();
