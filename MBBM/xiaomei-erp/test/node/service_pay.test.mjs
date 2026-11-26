// 售后工单收款闭环（v3.1）—— 工单维修应收接入通用资金流水(receive/service)
// 运行：node --experimental-sqlite test/node/service_pay.test.mjs
import { readFileSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import {
  createWarehouse, createProduct, adjustInventory,
  createMachine,
  createServiceOrder, getServiceOrder, confirmServiceOrder, cancelServiceOrder,
  createPayment, voidPayment, listPayments, partyBalance,
  createSale, confirmSale,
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
  const owner = 3003;
  db.exec(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(3003,'s@t','服务商','售后中心','x',${Date.now()})`);

  // 客户 + 配件 + 仓库 + 整机
  db.exec(`INSERT INTO customers(owner,name,contact,phone) VALUES(3003,'山西路桥机械','李','1390000')`);
  const cust = await db.prepare('SELECT id FROM customers WHERE owner=? AND name=?').bind(owner, '山西路桥机械').first();
  const wh = await createWarehouse(db, owner, '中心库');
  const prod = await createProduct(db, owner, { name: '液压滤芯', unit: '个', cost_price: 120, sale_price: 200 });
  await adjustInventory(db, owner, prod, wh, 50);
  const mc = await createMachine(db, owner, { machine_no: 'ZTC250-0021', model_id: null, mtype: '起重机', status: 'instock' });

  console.log('\n[1] 工单建档 → 领料开工');
  const sv = await createServiceOrder(db, owner, {
    customer_id: cust.id, machine_id: mc.id, stype: 'repair', warehouse_id: wh,
    fault_desc: '回转异响检修', labor_fee: 800, discount: 0,
  }, [{ product_id: prod, qty: 3, price: 200 }]);
  t('建工单成功', sv.ok && sv.id > 0 && sv.code.startsWith('WO'), JSON.stringify(sv));
  let so = await getServiceOrder(db, sv.id, owner);
  t('工单金额=件600+工800=1400', Number(so.total) === 1400, 'total=' + so.total);
  t('工单初始未收 settle=0', Number(so.settle || 0) === 0);
  // open 状态下不允许收款（未开工不产生应收）
  let r = await createPayment(db, owner, { dir: 'receive', order_kind: 'service', order_id: sv.id, party_id: cust.id, amount: 500, method: '现金' });
  t('open 工单收款被拒(not_confirmed)', r.error === 'not_confirmed', JSON.stringify(r));
  // 领料开工 → progress
  const adv = await confirmServiceOrder(db, owner, sv.id);
  t('工单开工成功', adv.ok && !adv.error, JSON.stringify(adv));
  so = await getServiceOrder(db, sv.id, owner);
  t('工单转 progress', so.status === 'progress');

  console.log('\n[2] 工单收款（部分 + 全额 + 超额拦截）');
  // 部分收款 500
  const p1 = await createPayment(db, owner, { dir: 'receive', order_kind: 'service', order_id: sv.id, party_id: cust.id, amount: 500, method: '微信' });
  t('部分收款成功', p1.ok && !p1.error, JSON.stringify(p1));
  so = await getServiceOrder(db, sv.id, owner);
  t('工单已收=500', Number(so.settle) === 500, 'settle=' + so.settle);
  // 超额 1000（欠款 900）被拦
  const over = await createPayment(db, owner, { dir: 'receive', order_kind: 'service', order_id: sv.id, amount: 1000, method: '现金' });
  t('超额收款被拦(over_payment due=900)', over.error === 'over_payment' && Math.abs(over.due - 900) < 0.001, JSON.stringify(over));
  // 补齐 900 → 结清
  const p2 = await createPayment(db, owner, { dir: 'receive', order_kind: 'service', order_id: sv.id, party_id: cust.id, amount: 900, method: '银行转账' });
  t('补齐收款成功', p2.ok, JSON.stringify(p2));
  so = await getServiceOrder(db, sv.id, owner);
  t('工单结清 settle=1400', Number(so.settle) === 1400, 'settle=' + so.settle);
  // 结清后再收 1 元被拦
  const after = await createPayment(db, owner, { dir: 'receive', order_kind: 'service', order_id: sv.id, amount: 1 });
  t('结清后收款被拦', after.error === 'over_payment', JSON.stringify(after));
  // party_id 缺省自动取工单客户
  const pays = await listPayments(db, owner, { dir: 'receive', order_id: sv.id });
  const svcPays = pays.filter(x => x.order_kind === 'service' && !x.voided);
  t('工单收款流水=2 笔', svcPays.length === 2, 'n=' + svcPays.length);
  t('流水自动带出客户名', svcPays.every(x => x.party_name === '山西路桥机械'));
  t('流水带出工单号', svcPays[0].order_code && svcPays[0].order_code.startsWith('WO'));
  t('流水带出工单总额', Number(svcPays[0].order_total) === 1400);

  console.log('\n[3] 撤销收款回落 + 结清态复测');
  // listPayments 按 id DESC，svcPays[0] 是最新一笔 900(银行转账)；撤销它 → 剩 500
  const firstPay = svcPays[0];
  const vo = await voidPayment(db, owner, firstPay.id);
  t('撤销收款成功', vo.ok && !vo.error, JSON.stringify(vo));
  so = await getServiceOrder(db, sv.id, owner);
  t('撤销 900 后 settle=500（1400-900）', Number(so.settle) === 500, 'settle=' + so.settle);
  // 重复撤销被拒
  const vo2 = await voidPayment(db, owner, firstPay.id);
  t('重复撤销被拒(already_voided)', vo2.error === 'already_voided', JSON.stringify(vo2));
  // 再补收 900 → 又结清 1400
  const p3 = await createPayment(db, owner, { dir: 'receive', order_kind: 'service', order_id: sv.id, party_id: cust.id, amount: 900, method: '现金' });
  t('补收 900 成功', p3.ok, JSON.stringify(p3));

  console.log('\n[4] 客户应收并入（partyBalance 含工单维修款）');
  const bal = await partyBalance(db, owner, 'customer', cust.id);
  // 该客户仅此工单应收 1400 且已收 1400（500微信+900现金）→ due 0
  t('客户应收总额=1400', Math.abs(Number(bal.total) - 1400) < 0.001, 'total=' + bal.total);
  t('客户已收=1400', Math.abs(Number(bal.settled) - 1400) < 0.001, 'settled=' + bal.settled);
  t('客户欠款=0', Math.abs(Number(bal.due)) < 0.001, 'due=' + bal.due);
  // 撤销全部 → 欠 1400
  const paysAll = (await listPayments(db, owner, { dir: 'receive', order_id: sv.id })).filter(x => x.order_kind === 'service' && !x.voided);
  for (const pp of paysAll) await voidPayment(db, owner, pp.id);
  const bal2 = await partyBalance(db, owner, 'customer', cust.id);
  t('撤销全部后客户欠款=1400', Math.abs(Number(bal2.due) - 1400) < 0.001, 'due=' + bal2.due);

  console.log('\n[5] 取消/完工工单边界 + 交叉账套');
  // 完工(done) 后仍可补收（confirm 保持既有「先完工后收款」语义）
  const sv2 = await createServiceOrder(db, owner, {
    customer_id: cust.id, machine_id: mc.id, stype: 'maintain', warehouse_id: wh,
    fault_desc: '更换机油', labor_fee: 300, discount: 50,
  }, [{ product_id: prod, qty: 1, price: 200 }]);
  await confirmServiceOrder(db, owner, sv2.id);          // progress
  await confirmServiceOrder(db, owner, sv2.id);          // settle
  await confirmServiceOrder(db, owner, sv2.id);          // done
  let so2 = await getServiceOrder(db, sv2.id, owner);
  t('第二工单完工', so2.status === 'done', so2.status);
  // 完工后可补收（工时300+件200-50=450）
  const pk = await createPayment(db, owner, { dir: 'receive', order_kind: 'service', order_id: sv2.id, amount: 450 });
  t('完工工单可补收 450', pk.ok && !pk.error, JSON.stringify(pk));
  so2 = await getServiceOrder(db, sv2.id, owner);
  t('完工工单 settle=450', Number(so2.settle) === 450, 'settle=' + so2.settle);
  // 取消工单后收款被拒
  const sv3 = await createServiceOrder(db, owner, {
    machine_id: mc.id, stype: 'other', warehouse_id: wh, fault_desc: '质检', labor_fee: 100,
  }, []);
  const c3 = await cancelServiceOrder(db, owner, sv3.id);
  t('空配件工单可直接取消', c3.ok && !c3.error, JSON.stringify(c3));
  const pk3 = await createPayment(db, owner, { dir: 'receive', order_kind: 'service', order_id: sv3.id, amount: 100 });
  t('取消工单收款被拒(order_cancelled)', pk3.error === 'order_cancelled', JSON.stringify(pk3));

  console.log('\n[6] 他账套隔离');
  db.exec(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(3004,'o@t','他人','其他','x',${Date.now()})`);
  const pkOther = await createPayment(db, owner + 1, { dir: 'receive', order_kind: 'service', order_id: sv.id, amount: 10 });
  t('他账套收不到本单(not_found)', pkOther.error === 'not_found', JSON.stringify(pkOther));

  console.log('\n[7] sale 收款回归（确保旧路径未被破坏）');
  // 建销售单确认后收款
  const c2 = await createSale(db, owner, { customer_id: cust.id, warehouse_id: wh }, [{ product_id: prod, qty: 2, price: 200 }]);
  const cs = await confirmSale(db, owner, c2);
  t('销售单确认成功', cs.ok && !cs.error, JSON.stringify(cs));
  const ps = await createPayment(db, owner, { dir: 'receive', order_kind: 'sale', order_id: c2, amount: 300, method: '现金' });
  t('销售单收款成功', ps.ok && !ps.error, JSON.stringify(ps));
  const salesPay = (await listPayments(db, owner, { dir: 'receive', order_id: c2 })).filter(x => x.order_kind === 'sale' && !x.voided);
  t('销售单流水带单号/客户名', salesPay.length === 1 && salesPay[0].order_code && salesPay[0].party_name === '山西路桥机械');
  const balSale = await partyBalance(db, owner, 'customer', cust.id);
  // 销售 400 + 工单(撤销后 due1400 + sv2已收450) → 详细校验应收
  // 工单sv 已收0、sv2已收450 total450、销售 total400 settle300 → 应计=1400+450+400=2250 已收=0+450+300=750 欠=1500
  t('混合应收总额=2250', Math.abs(Number(balSale.total) - 2250) < 0.001, 'total=' + balSale.total);
  t('混合已收=750', Math.abs(Number(balSale.settled) - 750) < 0.001, 'settled=' + balSale.settled);
  t('混合欠款=1500', Math.abs(Number(balSale.due) - 1500) < 0.001, 'due=' + balSale.due);

  console.log(`\n===== 工单收款单测：${pass} 通过 / ${fail} 失败 =====`);
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error('ERR', e); process.exit(2); });
