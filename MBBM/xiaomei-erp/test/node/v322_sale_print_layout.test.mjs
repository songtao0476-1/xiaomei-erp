// v3.22: 销售单打印版式数据 — 表体「编码/规格」字段（material_code / spec）回传单测
// v3.29: 同步字段模板——销售打印表头第 4 列「规格」改为「单位」，渲染字段 it.unit；
//        并新增打印次数标记 print_count（后端自增 + 数据回传）断言。
// 运行：node --experimental-sqlite test/node/v322_sale_print_layout.test.mjs
// 首长需求：销售单表头(单据号/客户/机型/机号)、表体(序号/商品编码/商品名称/单位/单价/数量/金额)、
//          订单打印次数(第 N 次)、制单人/领料人/客户签字、页脚(地址/服务电话)、电子账单分享二维码。
// 本测试聚焦后端：salePrintData / purchasePrintData 的 items 必须带 material_code 与 spec（采购「规格」列用），
//                  销售「单位」列用 it.unit/base_unit，并回传 print_count 支持「第 N 次打印」标记。
import { readFileSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import {
  createSale, salePrintData, createPurchase, purchasePrintData,
  createWarehouse, createProduct, createMachineModel,
  bumpSalePrintCount, bumpPurchasePrintCount,
} from '../../worker/src/store.js';

const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
const MIG = [
  '002_multi_unit.sql', '003_share_flow.sql', '004_material_model_note.sql', '005_batch_expiry.sql',
  '013_finance.sql', '014_user_prefs.sql', '015_stocktake_enhance.sql', '016_share_roles_stocktake_report.sql',
  '017_rbac_hr.sql', '018_order_extras.sql', '019_service_fullflow.sql',
  '020_accounting.sql', '021_rack_label_features.sql', '022_sale_purchase_print_count.sql',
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
  db.exec(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(${owner},'t@t','测试老板','测试商户','x',${now})`);
  const wh = await createWarehouse(db, owner, '中心库', '内蒙服务站');
  const cus = db.raw.prepare(`INSERT INTO customers(owner,name,phone) VALUES(?, '中联重科内蒙服务站', '13800001234')`).run(owner);
  const cusId = Number(cus.lastInsertRowid);
  const sup = db.raw.prepare(`INSERT INTO suppliers(owner,name,phone) VALUES(?, '中联重科配件厂', '13800005678')`).run(owner);
  const supId = Number(sup.lastInsertRowid);
  const mmCreated = await createMachineModel(db, owner, { name: 'ZE215E', brand: '中联重科', mtype: '挖掘机' });
  const mmId = mmCreated && Number(mmCreated.id||mmCreated);

  // 商品 A：完整物料编码 + 规格
  const prodA = await createProduct(db, owner, {
    name: '液压滤芯', unit: '个', cost_price: 120, sale_price: 200,
    material_code: 'WL-1001', spec: 'Φ120×80', barcode: '6901234567890',
  });
  // 商品 B：只给 SKU —— v3.46 字段统一后 SKU 本身就是「商品编码」，故 material_code 同步为同值
  //         （旧契约「material_code 为空、前端回退 sku」已随三合一取消；扫码/打印口径反而更一致）
  const prodB = await createProduct(db, owner, {
    name: '油封总成', unit: '套', cost_price: 60, sale_price: 110,
    sku: 'SKU-ONLY-9', spec: 'TC-50×72×8',
  });
  t('建档：机型/客户/供应商/仓库/商品A/B', !!mmId && !!cusId && !!supId && !!wh && !!prodA && !!prodB);

  // ---------- [A] salePrintData items 带 material_code / spec ----------
  console.log('\n[A] salePrintData 表体字段');
  const saleId = await createSale(db, owner,
    { customer_id: cusId, warehouse_id: wh, machine_model_id: mmId, machine_no: 'ZE215E-0176' },
    [{ product_id: prodA, qty: 4, price: 200 }, { product_id: prodB, qty: 2, price: 110 }]);
  const sp = await salePrintData(db, owner, saleId);
  t('print 返回 items 数组(2行)', Array.isArray(sp.items) && sp.items.length===2, JSON.stringify(sp.items&&sp.items.length));
  const rA = sp.items.find(x=>Number(x.product_id)===Number(prodA));
  const rB = sp.items.find(x=>Number(x.product_id)===Number(prodB));
  t('行A 带 material_code=WL-1001', rA && rA.material_code==='WL-1001', JSON.stringify(rA));
  t('行A 带 spec=Φ120×80', rA && rA.spec==='Φ120×80');
  t('行A 带 sku/barcode(兼容)', rA && rA.sku==='WL-1001' && rA.barcode==='6901234567890');
  t('行B 商品编码与 SKU 同值（v3.46 统一口径）', rB && rB.material_code==='SKU-ONLY-9' && rB.sku==='SKU-ONLY-9', JSON.stringify([rB&&rB.material_code,rB&&rB.sku]));
  t('行B 带 spec=TC-50×72×8', rB && rB.spec==='TC-50×72×8');
  t('行B 带 sku=SKU-ONLY-9', rB && rB.sku==='SKU-ONLY-9');

  // ---------- [B] 表头字段回传（单据号/客户/机型/机号）----------
  console.log('\n[B] salePrintData 表头字段');
  t('表头 code 非空', !!sp.code);
  t('表头 customer_name=中联重科内蒙服务站', sp.customer_name==='中联重科内蒙服务站');
  t('表头 machine_model_name=ZE215E', sp.machine_model_name==='ZE215E');
  t('表头 machine_no=ZE215E-0176', sp.machine_no==='ZE215E-0176');
  t('表头 warehouse_name/location 回传', sp.warehouse_name==='中心库' && sp.warehouse_location==='内蒙服务站');
  t('合计金额=4*200+2*110=1020', Number(sp.total)===1020, String(sp.total));

  // ---------- [C] purchasePrintData 对称带 spec/material_code ----------
  console.log('\n[C] purchasePrintData 表体字段对称');
  const poId = await createPurchase(db, owner,
    { supplier_id: supId, warehouse_id: wh },
    [{ product_id: prodA, qty: 10, price: 120 }]);
  const pp = await purchasePrintData(db, owner, poId);
  const rP = pp.items && pp.items[0];
  t('采购行 带 material_code=WL-1001', rP && rP.material_code==='WL-1001', JSON.stringify(rP));
  t('采购行 带 spec=Φ120×80', rP && rP.spec==='Φ120×80');

  // ---------- [D] 打印次数标记 + 单位列字段（v3.29）----------
  console.log('\n[D] 销售打印「单位」列字段 + 打印次数标记');
  t('销售行A 带 unit=个（单位列渲染字段）', rA && rA.unit==='个', JSON.stringify(rA&&rA.unit));
  t('销售行B 带 unit=套', rB && rB.unit==='套');
  t('行A/行B 带 base_unit 冗余（前端兜底）', rA && rA.base_unit==='个' && rB && rB.base_unit==='套');
  t('sale print 回传 print_count=0（初始）', Number(sp.print_count)===0, String(sp.print_count));
  const pc1 = await bumpSalePrintCount(db, owner, saleId);
  const pc2 = await bumpSalePrintCount(db, owner, saleId);
  t('销售打印自增：第1次=1', pc1===1, String(pc1));
  t('销售打印自增：第2次=2', pc2===2, String(pc2));
  const sp2 = await salePrintData(db, owner, saleId);
  t('自增后 print 数据回传 print_count=2（版式回显第2次）', Number(sp2.print_count)===2, String(sp2.print_count));
  t('bump 不存在的单返回 null（隔离）', await bumpSalePrintCount(db, owner, 999999)===null);
  const ppo = await bumpPurchasePrintCount(db, owner, poId);
  t('采购打印自增：第1次=1（对称）', ppo===1, String(ppo));

  console.log(`\n==== v3.22/v3.29 销售单打印版式数据测试：通过 ${pass}/${pass+fail} ====`);
  if (fail) process.exit(1);
}
main().catch(e => { console.error(e); process.exit(1); });
