// v3.21: 服务工程师领料全流程——领料/退库/转销 → 核销开票 → 工时/配件提成 → 完工
// 运行：node --experimental-sqlite test/node/v321_service_fullflow.test.mjs
import { readFileSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import {
  createWarehouse, createProduct, adjustInventory, createMachine, createEmployee,
  createServiceOrder, getServiceOrder, confirmServiceOrder, finishServiceOrder,
  serviceReturnItem, serviceTransferToSale,
  createPayment,
  createInvoice, listInvoices, voidInvoice,
  calcServiceCommission, listServiceCommissions, payServiceCommission,
  serviceCommissionSetting, setServiceCommissionSetting,
} from '../../worker/src/store.js';

const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
let pass = 0, fail = 0;
function t(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} ${extra}`); }
}
const invQty = (db, o, pid, wh) => Number((db.raw.prepare(`SELECT qty FROM inventory WHERE owner=? AND product_id=? AND warehouse_id=?`).get(o, pid, wh) || {}).qty || 0);
const saleRow = (db, o, sid) => db.raw.prepare(`SELECT total,code,status FROM sales_orders WHERE id=? AND owner=?`).get(sid, o);

async function main() {
  const db = makeD1();
  applySql(db, schema);
  const owner = 3211;
  db.exec(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(${owner},'s@t','服务商','售后中心','x',${Date.now()})`);
  db.exec(`INSERT INTO customers(owner,name,contact,phone) VALUES(${owner},'内蒙路桥','张','1380000')`);
  const cust = await db.prepare('SELECT id FROM customers WHERE owner=? AND name=?').bind(owner, '内蒙路桥').first();
  // 在职员工(维修技师)
  const emp = await createEmployee(db, owner, { name: '李工', emp_no: 'E001', employee_status: 'active' });
  const empId = emp.id;
  const wh = await createWarehouse(db, owner, '中心库');
  // 两种配件：滤芯(单价200/成本120)、油封(单价60/成本30)
  const p1 = await createProduct(db, owner, { name: '液压滤芯', unit: '个', cost_price: 120, sale_price: 200 });
  const p2 = await createProduct(db, owner, { name: '油封', unit: '个', cost_price: 30, sale_price: 60 });
  await adjustInventory(db, owner, p1, wh, 50);
  await adjustInventory(db, owner, p2, wh, 50);
  const mc = await createMachine(db, owner, { machine_no: 'ZTC250-0088', model_id: null, mtype: '起重机' });
  const mcId = mc.id;

  console.log('\n[1] 建工单(技师关联员工) → 领料开工 → 全部扣料 issued_qty');
  const sv = await createServiceOrder(db, owner, {
    customer_id: cust.id, machine_id: mcId, stype: 'repair', warehouse_id: wh,
    fault_desc: '液压系统检修', labor_fee: 800, discount: 0,
    tech: '李工', tech_emp_id: empId, receiver_emp_id: empId, receiver_name: '李工',
  }, [
    { product_id: p1, qty: 4, price: 200 },   // 滤芯×4 → 实耗2、退1、转1
    { product_id: p2, qty: 2, price: 60 },
  ]);
  t('建工单含技师/领料人关联', sv.ok && sv.id > 0, JSON.stringify(sv));
  let so = await getServiceOrder(db, sv.id, owner);
  t('初始金额 = 件(4×200+2×60)=920 + 工800 = 1720', Math.abs(Number(so.total) - 1720) < 0.001, 'total=' + so.total);
  t('工单记录 tech_emp_id/receiver_name', so.tech_emp_id == empId && so.receiver_name === '李工', JSON.stringify({t:so.tech_emp_id,r:so.receiver_name}));
  // 领料开工
  const adv = await confirmServiceOrder(db, owner, sv.id);
  t('领料开工成功', adv.ok && !adv.error, JSON.stringify(adv));
  so = await getServiceOrder(db, sv.id, owner);
  t('工单转 progress', so.status === 'progress');
  t('行1 issued_qty=4', so.items[0].issued_qty == 4, 'issued=' + so.items[0].issued_qty);
  t('仓库滤芯扣至 46(50-4)', invQty(db, owner, p1, wh) === 46);

  console.log('\n[2] 退库（滤芯退1 → 回仓 + 配件费重算扣减）');
  const it1 = so.items.find(x => x.product_id === p1);
  const r1 = await serviceReturnItem(db, owner, sv.id, it1.id, 1, '李工');
  t('退库1个成功', r1.ok && !r1.error, JSON.stringify(r1));
  so = await getServiceOrder(db, sv.id, owner);
  const it1b = so.items.find(x => x.product_id === p1);
  t('行1 returned_qty=1', Number(it1b.returned_qty) === 1);
  t('退库后滤芯库存回补 47(46+1)', invQty(db, owner, p1, wh) === 47);
  // 配件计价: 滤芯(4-1)=3×200 + 油封2×60 = 600+120=720; total=720+800=1520
  t('退库后工单金额重算 = (3×200+2×60)+800=1520', Math.abs(Number(so.total) - 1520) < 0.001, 'total=' + so.total);

  console.log('\n[3] 转销（滤芯再转1 → 生成对客户销售单并扣销, 工单不再收这部分）');
  const it1c = so.items.find(x => x.product_id === p1);
  const tr = await serviceTransferToSale(db, owner, sv.id, [{ item_id: it1c.id, qty: 1 }], { customer_id: cust.id }, '李工');
  t('转销成功生成销售单', tr.ok && tr.sale_id > 0, JSON.stringify(tr));
  so = await getServiceOrder(db, sv.id, owner);
  const it1d = so.items.find(x => x.product_id === p1);
  t('行1 transfer_qty=1', Number(it1d.transfer_qty) === 1);
  // 转销1后 配件:滤芯(4-1退-1转)=2×200 + 油封2×60 = 400+120=520; total=520+800=1320
  t('转销后工单金额重算 = (2×200+2×60)+800=1320', Math.abs(Number(so.total) - 1320) < 0.001, 'total=' + so.total);
  // 转销生成的销售单: 滤芯×1 @200 = 200 (已确认, 应收对客户)
  const sale = saleRow(db, owner, tr.sale_id);
  t('转销销售单金额=200 且已确认', sale && Math.abs(Number(sale.total) - 200) < 0.001 && sale.status === 'confirmed', JSON.stringify(sale));
  // 库存: 转销=先回补1再销售扣1 → 净不变，仍 47
  t('转销后滤芯库存仍 47(先回补再售净0变动)', invQty(db, owner, p1, wh) === 47);

  console.log('\n[4] 财务核销收款(工单1320 + 转销销售单200 分别收)');
  so = await getServiceOrder(db, sv.id, owner);
  const pay1 = await createPayment(db, owner, { dir: 'receive', order_kind: 'service', order_id: sv.id, party_id: cust.id, amount: Number(so.total), method: '银行转账' });
  t('工单收齐 1320', pay1.ok && !pay1.error, JSON.stringify(pay1));
  const pay2 = await createPayment(db, owner, { dir: 'receive', order_kind: 'sale', order_id: tr.sale_id, party_id: cust.id, amount: 200, method: '现金' });
  t('转销销售单收齐 200', pay2.ok && !pay2.error, JSON.stringify(pay2));

  console.log('\n[5] 发票台账(工单拆分 配件/工时 + 转销销售单)');
  // 工单: 已收1320, 未开票, 开[配件520/工时800]
  const inv1 = await createInvoice(db, owner, { order_kind: 'service', order_id: sv.id, party_id: cust.id,
    invoice_type: '增值税专用发票', amount: 1320, parts_amt: 520, labor_amt: 800, note: '维修费专票' });
  t('工单开专票成功', inv1.ok && inv1.code.startsWith('INV'), JSON.stringify(inv1));
  so = await getServiceOrder(db, sv.id, owner);
  t('工单 invoiced_amt=1320', Math.abs(Number(so.invoiced_amt) - 1320) < 0.001, 'inv=' + so.invoiced_amt);
  // 超开(已全开)被拦
  const invOver = await createInvoice(db, owner, { order_kind: 'service', order_id: sv.id, amount: 100 });
  t('超开被拦(over_invoice max=0)', invOver.error === 'over_invoice' && invOver.max === 0, JSON.stringify(invOver));
  // 转销销售单开发票 200
  const inv2 = await createInvoice(db, owner, { order_kind: 'sale', order_id: tr.sale_id, party_id: cust.id, invoice_type: '普通发票', amount: 200 });
  t('转销销售单开发票成功', inv2.ok, JSON.stringify(inv2));
  // 作废一张(工单专票) → invoiced_amt 回落 0
  // v3.46 起 listInvoices 返回 { rows, total, summary }（附带核销看板口径），不再是裸数组
  const invPage = await listInvoices(db, owner, { order_kind: 'service', order_id: sv.id });
  t('工单发票记录1条', invPage.rows.length === 1 && invPage.rows[0].status === 'issued', JSON.stringify(invPage.rows));
  t('列表附带核销看板汇总（count 与列表一致）',
    invPage.summary.count === 1 && invPage.summary.unsettled === 1, JSON.stringify(invPage.summary));
  const vi = await voidInvoice(db, owner, invPage.rows[0].id);
  t('作废工单发票成功', vi.ok && !vi.error, JSON.stringify(vi));
  so = await getServiceOrder(db, sv.id, owner);
  t('作废后 invoiced_amt 回落 0', Math.abs(Number(so.invoiced_amt)) < 0.001, 'inv=' + so.invoiced_amt);
  // 重开
  const inv1b = await createInvoice(db, owner, { order_kind: 'service', order_id: sv.id, amount: 1320, parts_amt: 520, labor_amt: 800 });
  t('重新开票成功', inv1b.ok);

  console.log('\n[6] 工时/配件提成(默认 工时30% / 配件毛利10%)');
  const cfg = await serviceCommissionSetting(db, owner);
  t('默认提成比例 工时30 配件10', cfg.labor_rate === 30 && cfg.parts_rate === 10, JSON.stringify(cfg));
  const setCfg = await setServiceCommissionSetting(db, owner, { labor_rate: 25, parts_rate: 12 });
  t('可配置提成比例(25/12)', setCfg.ok && setCfg.labor_rate === 25 && setCfg.parts_rate === 12, JSON.stringify(setCfg));
  const cc = await calcServiceCommission(db, owner, sv.id, { commit: true });
  // 配件毛利基数 = 滤芯2×(200-120)=160 + 油封2×(60-30)=60 = 220; 配件提成=220×12%=26.4
  // 工时提成=800×25%=200; 总=226.4
  t('提成计算成功', cc.ok && !cc.error, JSON.stringify(cc));
  t('工时提成=200(800×25%)', Math.abs(cc.labor_comm - 200) < 0.001, 'labor=' + cc.labor_comm);
  t('配件毛利基数=220', Math.abs(cc.parts_profit_base - 220) < 0.001, 'base=' + cc.parts_profit_base);
  t('配件提成=26.4(220×12%)', Math.abs(cc.parts_comm - 26.4) < 0.001, 'parts=' + cc.parts_comm);
  t('提成合计=226.4', Math.abs(cc.total - 226.4) < 0.001, 'total=' + cc.total);
  so = await getServiceOrder(db, sv.id, owner);
  t('工单 commission_done=1', so.commission_done === 1);
  const comms = await listServiceCommissions(db, owner, { order_id: sv.id });
  t('提成台账1条且带工单号', comms.length === 1 && comms[0].order_code === so.code);
  // 重算幂等(改比例后再次 calc 覆盖)
  await setServiceCommissionSetting(db, owner, { labor_rate: 30, parts_rate: 10 });
  const cc2 = await calcServiceCommission(db, owner, sv.id, { commit: true });
  t('重算覆盖(30/10 → 工时240 + 配件22 = 262)', Math.abs(cc2.total - 262) < 0.001, 'total=' + cc2.total);
  const comms2 = await listServiceCommissions(db, owner, { order_id: sv.id });
  t('重算不新增台账(仍1条)', comms2.length === 1);

  console.log('\n[7] 提成发放 + 严格完工(finishServiceOrder)')
  const cm = comms2[0];
  const payC = await payServiceCommission(db, owner, cm.id);
  t('提成标记已发放', payC.ok && !payC.error, JSON.stringify(payC));
  const payC2 = await payServiceCommission(db, owner, cm.id);
  t('重复发放被拦(already_paid)', payC2.error === 'already_paid');
  // sv 现在 progress，推到 settle 后走严格完工(已收齐+已计提)
  await confirmServiceOrder(db, owner, sv.id);           // progress→settle
  so = await getServiceOrder(db, sv.id, owner);
  t('sv 已到 settle', so.status === 'settle');
  const fin1 = await finishServiceOrder(db, owner, sv.id);
  t('收齐+计提后严格完工成功', fin1.ok && !fin1.error, JSON.stringify(fin1));
  so = await getServiceOrder(db, sv.id, owner);
  t('工单 done', so.status === 'done');

  console.log('\n[8] 边界: 未收齐先完工被拦 + 领料前不允许退/转');
  const sv2 = await createServiceOrder(db, owner, {
    customer_id: cust.id, machine_id: mcId, stype: 'maintain', warehouse_id: wh, fault_desc: '保养', labor_fee: 500, tech: '李工',
  }, [{ product_id: p2, qty: 3, price: 60 }]);
  await confirmServiceOrder(db, owner, sv2.id);   // progress(领料)
  await confirmServiceOrder(db, owner, sv2.id);   // settle
  // 未收 500(工单 180+500=680) 就严格完工
  const d2 = await finishServiceOrder(db, owner, sv2.id);
  t('sv2 未收齐严格完工被拦(unsettled)', d2.error === 'unsettled', JSON.stringify(d2));
  // open 工单(未领料)不许退库
  const sv3 = await createServiceOrder(db, owner, { machine_id: mcId, stype: 'repair', warehouse_id: wh, fault_desc: 'x', labor_fee: 100 }, [{ product_id: p1, qty: 1 }]);
  const it3 = (await getServiceOrder(db, sv3.id, owner)).items[0];
  const rt3 = await serviceReturnItem(db, owner, sv3.id, it3.id, 1);
  t('open 未领料退库被拒(not_issued)', rt3.error === 'not_issued', JSON.stringify(rt3));
  const tr3 = await serviceTransferToSale(db, owner, sv3.id, [{ item_id: it3.id, qty: 1 }]);
  t('open 未领料转销被拒(not_issued)', tr3.error === 'not_issued', JSON.stringify(tr3));
  // 超退/超转被拦
  await confirmServiceOrder(db, owner, sv3.id);   // progress
  const it3b = (await getServiceOrder(db, sv3.id, owner)).items[0];
  const rt3b = await serviceReturnItem(db, owner, sv3.id, it3b.id, 5);
  t('退库超过已领量被拦(over_return avail=1)', rt3b.error === 'over_return' && rt3b.avail === 1, JSON.stringify(rt3b));

  console.log(`\n===== v3.21 服务领料全流程单测：${pass} 通过 / ${fail} 失败 =====`);
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error('ERR', e); process.exit(2); });
