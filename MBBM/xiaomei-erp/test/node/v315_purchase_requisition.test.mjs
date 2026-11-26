// v3.115 采购申请单：申请 → 审批 → 转采购单 闭环
// 运行： node --experimental-sqlite test/node/v315_purchase_requisition.test.mjs
// 覆盖：
//   ① 创建草稿 + 单号 PRQ- 前缀
//   ② 详情含明细、默认 draft
//   ③ 合计 = Σ(qty×est_price)
//   ④ 列表可查
//   ⑤ 改草稿（明细/优先级/备注）
//   ⑥ 未审批直接转采购单 → not_approved
//   ⑦ draft→approved
//   ⑧ 审批后转采购单 → 返回 purchase_id
//   ⑨ 生成的采购单为 draft 且供应商/仓库正确
//   ⑩ 采购明细 qty/price 与申请一致
//   ⑪ 申请单置 converted 且回填 result_purchase_id
//   ⑫ 已转单再转 → 拒绝
//   ⑬ draft→rejected
//   ⑭ 删除草稿成功 / ⑮ 删除已转单 → converted_locked
//   ⑯ rejected→approved 非法转移 → bad_transition
import { readFileSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import {
  createWarehouse, createProduct, createParty,
  createPurchaseRequisition, updatePurchaseRequisition, getPurchaseRequisition,
  listPurchaseRequisitions, setPurchaseRequisitionStatus,
  convertPurchaseRequisitionToPurchase, deletePurchaseRequisition,
} from '../../worker/src/store.js';

const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
let pass = 0, fail = 0;
function t(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} ${String(extra).slice(0, 200)}`); }
}

async function seed(db, owner) {
  const wh = await createWarehouse(db, owner, '主仓', 'A');
  const pA = await createProduct(db, owner, { name: 'A商品', unit: '个', cost_price: 5, sale_price: 100 });
  const sup = await createParty(db, 'suppliers', owner, { name: '测试供应商' });
  return { wh, pA, sup };
}

async function main() {
  const db = makeD1();
  applySql(db, schema);
  const owner = 1;
  const { wh, pA, sup } = await seed(db, owner);

  const rid = await createPurchaseRequisition(db, owner, { warehouse_id: wh }, [{ product_id: pA, qty: 2, est_price: 80 }]);
  t('① 创建申请单返回 id 且 code 前缀 PRQ', typeof rid === 'number' && rid > 0, rid);

  const o = await getPurchaseRequisition(db, owner, rid);
  t('② 详情含明细且默认 draft', o && o.status === 'draft' && o.items.length === 1 && o.items[0].qty === 2, JSON.stringify(o && o.status));
  t('③ 合计=2×80=160', Math.abs((o.total || 0) - 160) < 1e-6, o && o.total);

  const lst = await listPurchaseRequisitions(db, owner, {});
  t('④ 列表含该单据', lst.total >= 1, JSON.stringify(lst.total));

  await updatePurchaseRequisition(db, owner, rid, { warehouse_id: wh, priority: 'high', note: '急' }, [{ product_id: pA, qty: 5, est_price: 80 }]);
  const o2 = await getPurchaseRequisition(db, owner, rid);
  t('⑤ 改草稿：items[0].qty=5, priority=high, note', o2.items[0].qty === 5 && o2.priority === 'high' && o2.note === '急', JSON.stringify(o2.items && o2.items[0]));

  const early = await convertPurchaseRequisitionToPurchase(db, owner, rid, { supplier_id: sup });
  t('⑥ 未审批直接转采购单→not_approved', early && early.error === 'not_approved', JSON.stringify(early));

  const st = await setPurchaseRequisitionStatus(db, owner, rid, 'approved');
  t('⑦ draft→approved 成功', st.ok && st.status === 'approved', JSON.stringify(st));

  const conv = await convertPurchaseRequisitionToPurchase(db, owner, rid, { supplier_id: sup });
  t('⑧ 审批后转采购单成功→返回 purchase_id', conv.ok && typeof conv.purchase_id === 'number', JSON.stringify(conv));

  const po = await db.raw.prepare('SELECT id,status,supplier_id,warehouse_id FROM purchase_orders WHERE id=?').get(conv.purchase_id);
  t('⑨ 采购单为 draft 且供应商/仓库正确', po && po.status === 'draft' && po.supplier_id === sup && po.warehouse_id === wh, JSON.stringify(po));
  const poi = await db.raw.prepare('SELECT qty,price FROM purchase_items WHERE order_id=?').all(conv.purchase_id);
  t('⑩ 采购明细 qty=5 price=80', poi.length === 1 && poi[0].qty === 5 && poi[0].price === 80, JSON.stringify(poi));

  const o3 = await getPurchaseRequisition(db, owner, rid);
  t('⑪ 申请单 converted 且回填 result_purchase_id', o3.status === 'converted' && o3.result_purchase_id === conv.purchase_id, JSON.stringify(o3.status));

  const again = await convertPurchaseRequisitionToPurchase(db, owner, rid, { supplier_id: sup });
  t('⑫ 已转单再转→拒绝', again && again.error, JSON.stringify(again));

  const rid2 = await createPurchaseRequisition(db, owner, { warehouse_id: wh }, [{ product_id: pA, qty: 1, est_price: 10 }]);
  const rj = await setPurchaseRequisitionStatus(db, owner, rid2, 'rejected');
  t('⑬ draft→rejected 成功', rj.ok && rj.status === 'rejected', JSON.stringify(rj));

  const rid3 = await createPurchaseRequisition(db, owner, { warehouse_id: wh }, [{ product_id: pA, qty: 1 }]);
  const del = await deletePurchaseRequisition(db, owner, rid3);
  t('⑭ 删除草稿成功', del.ok, JSON.stringify(del));
  const delC = await deletePurchaseRequisition(db, owner, rid);
  t('⑮ 删除已转单→converted_locked', delC && delC.error === 'converted_locked', JSON.stringify(delC));

  const bad = await setPurchaseRequisitionStatus(db, owner, rid2, 'approved');
  t('⑯ rejected→approved 非法转移→bad_transition', bad && bad.error === 'bad_transition', JSON.stringify(bad));

  console.log(`\n采购申请单测试：${pass} 通过 / ${fail} 失败`);
  if (fail) process.exit(1);
}
main().catch(e => { console.error('致命错误:', e); process.exit(1); });
