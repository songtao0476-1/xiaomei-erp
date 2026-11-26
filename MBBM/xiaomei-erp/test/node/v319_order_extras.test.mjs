// v3.19: 销售/采购订单加单头扩展字段（机型/机号/领料人/制单人）单测
// 运行：node --experimental-sqlite test/node/v319_order_extras.test.mjs
import { readFileSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import {
  createSale, getSale, salePrintData, listSales,
  createPurchase, getPurchase, purchasePrintData, listPurchases,
  createWarehouse, createProduct, createMachineModel, createEmployee,
  confirmPurchase,
} from '../../worker/src/store.js';

const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
// 关键：用最新 schema + 已合入 schema.sql 的旧迁移 + 018 新迁移
// 若 017 还没合入 schema.sql 头部（合并中），需应用以建 employees/machine_models 表
const MIG = [
  '002_multi_unit.sql', '003_share_flow.sql', '004_material_model_note.sql', '005_batch_expiry.sql',
  '013_finance.sql', '014_user_prefs.sql', '015_stocktake_enhance.sql', '016_share_roles_stocktake_report.sql',
  '017_rbac_hr.sql', '018_order_extras.sql',
].map(f => readFileSync(new URL(`../../worker/schema_migrations/${f}`, import.meta.url), 'utf8'));

let pass = 0, fail = 0;
function t(name, cond, extra='') {
  if (cond) { pass++; console.log('  ✅ '+name); }
  else { fail++; console.log('  ❌ '+name+(extra?'  '+extra:'')); }
}
const now = Date.now();

async function main(){
  const db = makeD1();
  applySql(db, schema);
  for (const m of MIG) applySql(db, m);
  const owner = 1001;
  // 添加 owner
  db.exec(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(${owner},'t@t','测试老板','测试商户','x',${now})`);
  // 基础档案
  const wh = await createWarehouse(db, owner, '一库', '');
  const cus = db.raw.prepare(`INSERT INTO customers(owner,name,phone) VALUES(?, '测试客户', '13800001234')`).run(owner);
  const cusId = Number(cus.lastInsertRowid);
  const sup = db.raw.prepare(`INSERT INTO suppliers(owner,name,phone) VALUES(?, '测试供应商', '13800005678')`).run(owner);
  const supId = Number(sup.lastInsertRowid);
  // createMachineModel/createEmployee 返回 {id, ok} 不是裸 id；这里要拆 id
  const mmCreated = await createMachineModel(db, owner, { name: 'ZE215E', brand: '中联重科', mtype: '挖掘机' });
  const mmId = mmCreated && Number(mmCreated.id||mmCreated);
  const empCreated = await createEmployee(db, owner, { emp_no: 'E001', name: '张三', phone: '13900000001', employee_status: 'active' });
  const empId = empCreated && Number(empCreated.id||empCreated);
  t('机型/员工/客户/供应商/仓库 建立', !!mmId && !!empId && !!cusId && !!supId && !!wh, JSON.stringify({mmId,empId,cusId,supId,wh}));

  // ---------- [A] createSale 写新字段 ----------
  console.log('\n[A] createSale 写入新字段');
  const prodId = await createProduct(db, owner, { name: '整机-挖掘机', unit: '台', cost_price: 80000, sale_price: 100000, machine_model_id: mmId });
  const saleId = await createSale(db, owner,
    { customer_id: cusId, warehouse_id: wh,
      machine_model_id: mmId, machine_no: 'ZE215E-0176',
      receiver_emp_id: empId, receiver_name: '张三',
      maker_user_id: 1001 },
    [{ product_id: prodId, qty: 1, price: 100000 }]);
  const so = await getSale(db, saleId, owner);
  t('sales_orders 写入 machine_model_id', Number(so.machine_model_id)===Number(mmId));
  t('sales_orders 写入 machine_no', so.machine_no==='ZE215E-0176');
  t('sales_orders 写入 receiver_emp_id', Number(so.receiver_emp_id)===Number(empId));
  t('sales_orders 写入 receiver_name', so.receiver_name==='张三');
  t('sales_orders 写入 maker_user_id', Number(so.maker_user_id)===1001);

  // ---------- [B] salePrintData 回传新字段 + 机型名 JOIN ----------
  console.log('\n[B] salePrintData 回传新字段');
  const sp = await salePrintData(db, owner, saleId);
  t('print 返回 machine_model_id', Number(sp.machine_model_id)===Number(mmId));
  t('print 返回 machine_no', sp.machine_no==='ZE215E-0176');
  t('print 返回 receiver_name', sp.receiver_name==='张三');
  t('print 返回机器型名 JOIN', sp.machine_model_name==='ZE215E');

  // ---------- [C] listSales 带机器型名 ----------
  console.log('\n[C] listSales 带机器型名');
  const ls = await listSales(db, owner, { page: 1, pageSize: 10 });
  t('列表回 machine_model_name', Array.isArray(ls.rows) && ls.rows.length>=1 && ls.rows[0].machine_model_name==='ZE215E');

  // ---------- [D] createPurchase 同样字段对称 ----------
  console.log('\n[D] createPurchase 写入对称字段');
  const pChaseId = await createPurchase(db, owner,
    { supplier_id: supId, warehouse_id: wh,
      machine_model_id: mmId, machine_no: 'PO-ZE215E-0001',
      receiver_emp_id: empId, receiver_name: '张三',
      maker_user_id: 1001 },
    [{ product_id: prodId, qty: 1, price: 80000 }]);
  const po = await getPurchase(db, pChaseId, owner);
  t('purchase_orders 写 machine_model_id', Number(po.machine_model_id)===Number(mmId));
  t('purchase_orders 写 machine_no', po.machine_no==='PO-ZE215E-0001');
  t('purchase_orders 写 receiver_name', po.receiver_name==='张三');

  // ---------- [E] purchasePrintData 回传 ----------
  console.log('\n[E] purchasePrintData 回传');
  const pp = await purchasePrintData(db, owner, pChaseId);
  t('purchase print machine_model_name', pp.machine_model_name==='ZE215E');
  t('purchase print machine_no', pp.machine_no==='PO-ZE215E-0001');
  t('purchase print receiver_name', pp.receiver_name==='张三');

  // ---------- [F] 不传新字段也要正常落库（不破坏老用法） ----------
  console.log('\n[F] 老用法兼容');
  const oldSaleId = await createSale(db, owner,
    { customer_id: cusId, warehouse_id: wh },
    [{ product_id: prodId, qty: 1, price: 95000 }]);
  const oldSo = await getSale(db, oldSaleId, owner);
  t('未传新字段  字段为空字符串/null', (oldSo.machine_no===''||oldSo.machine_no===null) && (oldSo.receiver_name===''||oldSo.receiver_name===null));

  // ---------- [G] 入库确认也应工作(整机只入库不卖)----------
  console.log('\n[G] 入库确认（不影响新字段）');
  const r = await confirmPurchase(db, owner, pChaseId);
  t('入库确认成功', r && r.error===undefined);

  console.log(`\n==== v3.19 单头扩展字段测试 ====  通过 ${pass}/${pass+fail}`);
  if (fail) process.exit(1);
}
main().catch(e => { console.error(e); process.exit(1); });
