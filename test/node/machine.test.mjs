// 工程机械行业扩展（v3.0）—— 机型 / 整机 / 售后工单领料 真实单测
// 运行：node --experimental-sqlite test/node/machine.test.mjs
import { readFileSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import {
  createWarehouse, createProduct, createPurchase, confirmPurchase,
  adjustInventory,
  createMachineModel, listMachineModels, updateMachineModel, deleteMachineModel,
  setProductModelFits, getProductModelFits, partsFitModel, setModelFits,
  createMachine, listMachines, updateMachine, deleteMachine, machineServiceHistory,
  createServiceOrder, getServiceOrder, updateServiceOrder, confirmServiceOrder, cancelServiceOrder, listServiceOrders,
  cnDateStr,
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
const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;

async function main() {
  const db = makeD1();
  applySql(db, schema);
  for (const m of MIG) applySql(db, m);
  const owner = 2002;
  db.exec(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(2002,'m@t','机械','机械商户','x',${Date.now()})`);

  console.log('\n[1] 机型字典 CRUD');
  const m1 = await createMachineModel(db, owner, { name: 'ZE215E', brand: '中联重科', mtype: '挖掘机' });
  const m2 = await createMachineModel(db, owner, { name: 'ZTC250', brand: '中联重科', mtype: '起重机' });
  t('新增两机型有 id', m1.ok && m1.id > 0 && m2.ok && m2.id > 0, JSON.stringify([m1, m2]));
  t('重复型号被拒', (await createMachineModel(db, owner, { name: 'ZE215E' })).error === 'dup');
  let models = await listMachineModels(db, owner);
  t('机型列表=2', models.length === 2);
  await updateMachineModel(db, owner, m1.id, { mtype: '挖掘机械', note: '主力机型' });
  models = await listMachineModels(db, owner);
  t('机型改名生效', models.find(x => x.id === m1.id).mtype === '挖掘机械');

  console.log('\n[2] 配件 - 机型 适配');
  const p1 = await createProduct(db, owner, { name: '液压滤芯', unit: '个', cost_price: 120, sale_price: 200 });
  const p2 = await createProduct(db, owner, { name: '斗齿', unit: '个', cost_price: 80, sale_price: 150 });
  const p3 = await createProduct(db, owner, { name: '发动机机油', unit: '桶', cost_price: 300, sale_price: 480, track_batch: 1 });
  await setProductModelFits(db, owner, p1, [{ model_id: m1.id, std_qty: 2 }]);
  await setProductModelFits(db, owner, p3, [{ model_id: m1.id, std_qty: 1 }, { model_id: m2.id, std_qty: 2 }]);
  // 按机型覆盖：ZE215E 配 p1(斗齿滤芯?) —— 覆盖为 p1+p2+p3
  await setModelFits(db, owner, m1.id, [{ product_id: p1, std_qty: 2 }, { product_id: p2, std_qty: 4 }, { product_id: p3, std_qty: 1 }]);
  let fits = await getProductModelFits(db, owner, p3);
  t('p3 适配机型数=2', fits.length === 2, JSON.stringify(fits));
  let parts = await partsFitModel(db, owner, m1.id);
  t('ZE215E 可用配件=3', parts.length === 3, JSON.stringify(parts));
  t('p2 标准用量=4', parts.find(x => x.id === p2).std_qty === 4);
  const pmfDelete = await deleteMachineModel(db, owner, m1.id);
  t('有机型适配则不可删', pmfDelete.error === 'has_fit');
  // 型号改名（被整机占用测试放到后面）

  console.log('\n[3] 整机档案');
  const custOwner = owner;
  db.exec(`INSERT INTO customers(owner,name,contact,phone) VALUES(${custOwner},'内蒙宏远机械','王','1380000')`);
  const cust = await db.prepare('SELECT id FROM customers WHERE owner=? AND name=?').bind(owner, '内蒙宏远机械').first();
  const mc = await createMachine(db, owner, { machine_no: 'ZE215E-0176', chassis_no: 'CLZ0217', model_id: m1.id, mtype: '挖掘机', year: '2023', status: 'instock' });
  t('整机建档成功', mc.ok && mc.id > 0, JSON.stringify(mc));
  t('机号重复被拒', (await createMachine(db, owner, { machine_no: 'ZE215E-0176' })).error === 'dup');
  let ms = await listMachines(db, owner, { q: '0176' });
  t('按机号搜到整机', ms.total === 1 && ms.rows[0].machine_no === 'ZE215E-0176');
  t('机型名带出', ms.rows[0].model_name === 'ZE215E');
  // 整机售出：更新状态=已售 + 归属客户
  const upd = await updateMachine(db, owner, mc.id, { status: 'sold', customer_id: cust.id, sale_date: cnDateStr(Date.now()) });
  t('整机售出更新成功', upd.ok);
  ms = await listMachines(db, owner, { status: 'sold' });
  t('按状态 sold 查到', ms.total === 1 && ms.rows[0].customer_name === '内蒙宏远机械');

  console.log('\n[4] 售后工单：非批次商品领料扣库存');
  // 给主仓补非批次库存（斗齿 p2）
  const wh = await createWarehouse(db, owner, '中心库', 'A01');
  await adjustInventory(db, owner, p2, wh, 20, '期初');
  await adjustInventory(db, owner, p1, wh, 10, '期初');
  // 批次商品 p3 走采购入库建批
  const today = cnDateStr(Date.now());
  const exp = cnDateStr(Date.now() + 90 * DAY);
  const po3 = await createPurchase(db, owner, { supplier_id: null, warehouse_id: wh, note: '机油' },
    [{ product_id: p3, qty: 5, price: 300, unit: '桶', batch_no: 'OIL01', produced_at: today, expire_at: exp }]);
  await confirmPurchase(db, owner, po3);

  // 工单：维修 ZE215E-0176，领斗齿 2 个 + 机油 1 桶（批次）+ 工时
  const so = await createServiceOrder(db, owner, {
    customer_id: cust.id, machine_id: mc.id, stype: 'repair', warehouse_id: wh,
    fault_desc: '更换斗齿与机油', tech: '李工', labor_fee: 200,
  }, [{ product_id: p2, qty: 2, price: 150 }, { product_id: p3, qty: 1, price: 480 }]);
  t('工单建立', so.ok && so.code.startsWith('WO-'), JSON.stringify(so));
  let det = await getServiceOrder(db, so.id, owner);
  t('工单明细2项 + 总额=2*150+480+200', det.items.length === 2 && det.parts_total === 780 && det.total === 980, JSON.stringify(det));
  // open 阶段领料不扣库存
  let inv = await db.prepare('SELECT qty FROM inventory WHERE owner=? AND product_id=? AND warehouse_id=?').bind(owner, p2, wh).first();
  t('open 阶段斗齿库存未动=20', Number(inv.qty) === 20);

  // 领料开工（open→progress）：扣库存 + 批次FEFO
  const adv = await confirmServiceOrder(db, owner, so.id);
  t('领料开工返回 ok', adv.ok, JSON.stringify(adv));
  det = await getServiceOrder(db, so.id, owner);
  t('状态 progress', det.status === 'progress');
  inv = await db.prepare('SELECT qty FROM inventory WHERE owner=? AND product_id=? AND warehouse_id=?').bind(owner, p2, wh).first();
  t('斗齿库存 20→18', Number(inv.qty) === 18, `got ${inv.qty}`);
  // 机油批次扣减
  const oilB = await db.prepare('SELECT qty FROM product_batches WHERE owner=? AND product_id=? AND batch_no=?').bind(owner, p3, 'OIL01').first();
  t('机油批次 5→4', Number(oilB.qty) === 4, `got ${oilB.qty}`);

  console.log('\n[5] 工单状态流转 / 服务历史 / 库存不足拒绝 / 取消回补');
  await confirmServiceOrder(db, owner, so.id); // progress→settle
  det = await getServiceOrder(db, so.id, owner);
  t('状态 settle', det.status === 'settle');
  await confirmServiceOrder(db, owner, so.id); // settle→done
  det = await getServiceOrder(db, so.id, owner);
  t('状态 done', det.status === 'done');
  let hist = await machineServiceHistory(db, owner, mc.id);
  t('整机服务历史1条', hist.length === 1 && hist[0].code === so.code);

  // 库存不足：新工单领 99 个斗齿（只 18 个）→ open 领料开工应拒绝 insufficient
  const so2 = await createServiceOrder(db, owner, { customer_id: cust.id, warehouse_id: wh, fault_desc: '库存不足测试' },
    [{ product_id: p2, qty: 99 }]);
  const adv2 = await confirmServiceOrder(db, owner, so2.id);
  t('库存不足被拒 insufficient', adv2.error === 'insufficient', JSON.stringify(adv2));
  det = await getServiceOrder(db, so2.id, owner);
  t('被拒后仍 open(未扣料)', det.status === 'open');
  // 取消待修单（open）
  const c2 = await cancelServiceOrder(db, owner, so2.id);
  t('取消 open 工单', c2.ok);
  det = await getServiceOrder(db, so2.id, owner);
  t('状态 cancelled', det.status === 'cancelled');

  // 工单领料部分（非 open 状态）禁止改明细
  const so3 = await createServiceOrder(db, owner, { customer_id: cust.id, warehouse_id: wh, fault_desc: '改造前' },
    [{ product_id: p1, qty: 1, price: 200 }]);
  await confirmServiceOrder(db, owner, so3.id); // progress，扣 p1 库存 10→9
  const locked = await updateServiceOrder(db, owner, so3.id, { fault_desc: '改描述' }, [{ product_id: p1, qty: 5 }]);
  t('已领料不可改明细(locked_items)', locked.error === 'locked_items', JSON.stringify(locked));
  // 但可取消回补
  const c3 = await cancelServiceOrder(db, owner, so3.id);
  t('取消已领料工单回补库存', c3.ok);
  inv = await db.prepare('SELECT qty FROM inventory WHERE owner=? AND product_id=? AND warehouse_id=?').bind(owner, p1, wh).first();
  t('取消后 p1 库存回补=10', Number(inv.qty) === 10, `got ${inv.qty}`);

  // 整机删除受工单/关联约束
  const dMach = await deleteMachine(db, owner, mc.id);
  t('有维修史的整机不可删', dMach.error === 'has_service');

  console.log('\n[6] 枚举汇总');
  console.log(`\n===== 行业模块单测：${pass} 通过 / ${fail} 失败 =====`);
  if (fail) process.exitCode = 1;
}

main().catch(e => { console.error('测试崩溃', e); process.exitCode = 1; });
