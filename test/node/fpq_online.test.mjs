// 在线收款（富掌柜 fpq）模块 · 后端逻辑单测（v3.29 + 2026-09-12 远程收款链接）
// 覆盖：收款单 CRUD / 异步通知结算(settle) / 挂账核销 / 纯扫码跳过 / 幂等 /
//       退款金额数学 / 统计 / 收款账单公开视图字段收敛。
// 网关调用由富友侧完成，本测试不触网，直接驱动 store 层与 settle 内核。
// 运行：node test/node/fpq_online.test.mjs
import { readFileSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import {
  createWarehouse, createProduct, adjustInventory, createSale, confirmSale,
} from '../../worker/src/store.js';
import {
  createFpqOrder, getFpqOrder, getFpqOrderById, updateFpqOrder, listFpqOrders,
  settleFpqOrder, createFpqRefund, getFpqRefund, updateFpqRefund, listFpqRefunds,
  refundedTotal, fpqStats, fpqShareView, methodLabel, toFen,
} from '../../worker/src/fpq/store.js';

const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
const MIG = ['002_multi_unit.sql', '003_share_flow.sql', '004_material_model_note.sql', '005_batch_expiry.sql', '023_fpq_pay.sql']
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
  const owner = 4001;
  db.exec(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(4001,'s@t','商户','测试商户','x',${Date.now()})`);
  db.exec(`INSERT INTO customers(owner,name,contact,phone) VALUES(4001,'测试客户','王','1380000')`);
  const cust = await db.prepare('SELECT id FROM customers WHERE owner=? AND name=?').bind(owner, '测试客户').first();

  const wh = await createWarehouse(db, owner, '中心库');
  const prod = await createProduct(db, owner, { name: '液压滤芯', unit: '个', cost_price: 100, sale_price: 180 });
  await adjustInventory(db, owner, prod, wh, 10);
  const c = await createSale(db, owner, { customer_id: cust.id, warehouse_id: wh }, [{ product_id: prod, qty: 1, price: 180 }]);
  await confirmSale(db, owner, c);
  const sale = await db.prepare('SELECT * FROM sales_orders WHERE id=?').bind(c).first();

  console.log('\n[1] 收款单 CRUD + 免 owner 全局查');
  const o = await createFpqOrder(db, owner, {
    out_order_no: 'XM' + owner + Date.now() + '0001', order_type: 'WECHAT', pay_mode: 'native',
    amount: 180, amount_fen: toFen(180), status: 'pending',
    order_kind: 'sale', order_id: sale.id, party_id: cust.id, note: '维修费', source: 'web', created_by: 1,
  });
  t('建收款单成功', o.id > 0, JSON.stringify(o));
  const got = await getFpqOrder(db, owner, o.id);
  t('按 owner+id 查到', got && got.id === o.id);
  const pub = await getFpqOrderById(db, o.id);
  t('免 owner 全局查到同单', pub && pub.id === o.id && pub.owner === owner);
  const miss = await getFpqOrderById(db, 9999999);
  t('不存在单返回 null', miss === null);
  await updateFpqOrder(db, owner, o.id, { qr_code: 'QRPAYLOAD123', trans_stat: 'NOTPAY' });
  const upd = await getFpqOrder(db, owner, o.id);
  t('qr_code 已写入', upd.qr_code === 'QRPAYLOAD123');

  console.log('\n[2] 收款账单公开视图字段收敛（剔除敏感字段）');
  const view = fpqShareView(upd);
  const allowed = ['id', 'out_order_no', 'amount', 'order_type', 'order_kind', 'pay_mode', 'status', 'trans_stat', 'expire_at', 'note', 'created_at', 'qr_code'];
  const leaked = Object.keys(view).filter(k => !allowed.includes(k));
  t('仅含白名单字段', leaked.length === 0, 'leaked=' + leaked.join(','));
  t('不暴露 transaction_id', !('transaction_id' in view));
  t('不暴露 party_id', !('party_id' in view));
  t('不暴露 payment_id', !('payment_id' in view));
  t('不暴露 fy_order_no / channel_order_id / buyer_id', !('fy_order_no' in view) && !('channel_order_id' in view) && !('buyer_id' in view));
  t('amount 为数字', view.amount === 180);
  t('空单返回 null', fpqShareView(null) === null);

  console.log('\n[3] 异步通知结算 · 挂账核销（关联销售单）');
  const before = Number((await db.prepare('SELECT settle FROM sales_orders WHERE id=?').bind(sale.id).first()).settle);
  const r1 = await settleFpqOrder(db, owner, got, { transaction_id: 'TXN001', reserved_fy_order_no: 'FY001', reserved_channel_order_id: 'CH001' });
  t('结算成功', r1.ok && !r1.error, JSON.stringify(r1));
  t('未跳过核销（payment_id 回填）', r1.settle_skipped !== 'no_local_order' && !!r1.payment_id, JSON.stringify(r1));
  const paid = await getFpqOrder(db, owner, o.id);
  t('收款单状态=paid', paid.status === 'paid');
  t('trans_stat=SUCCESS', paid.trans_stat === 'SUCCESS');
  const after = Number((await db.prepare('SELECT settle FROM sales_orders WHERE id=?').bind(sale.id).first()).settle);
  t('销售单已收 +180（核销生效）', Math.abs(after - (before + 180)) < 0.001, `before=${before} after=${after}`);
  const pay = await db.prepare('SELECT * FROM payments WHERE id=?').bind(r1.payment_id).first();
  t('生成核销流水 dir=receive/order_kind=sale', pay && pay.dir === 'receive' && pay.order_kind === 'sale' && Number(pay.amount) === 180);

  console.log('\n[4] 结算幂等（重复通知不重复核销）');
  const r2 = await settleFpqOrder(db, owner, paid, { transaction_id: 'TXN001' });
  t('二次结算返回 already', r2.ok && r2.already === true, JSON.stringify(r2));
  const after2 = Number((await db.prepare('SELECT settle FROM sales_orders WHERE id=?').bind(sale.id).first()).settle);
  t('销售单已收未翻倍', Math.abs(after2 - after) < 0.001, `after2=${after2}`);
  const pays = await db.prepare('SELECT COUNT(*) c FROM payments WHERE owner=? AND order_kind=? AND order_id=?').bind(owner, 'sale', sale.id).first();
  t('核销流水仅 1 笔', Number(pays.c) === 1, 'c=' + pays.c);

  console.log('\n[5] 纯扫码收款（不挂账）→ 跳过核销');
  const o2 = await createFpqOrder(db, owner, {
    out_order_no: 'XM' + owner + Date.now() + '0002', order_type: 'ALIPAY', pay_mode: 'native',
    amount: 50, amount_fen: toFen(50), status: 'pending', source: 'web', created_by: 1,
  });
  const r3 = await settleFpqOrder(db, owner, await getFpqOrder(db, owner, o2.id), { transaction_id: 'TXN002' });
  t('纯扫码结算 skipped=no_local_order', r3.settle_skipped === 'no_local_order', JSON.stringify(r3));
  t('纯扫码收款单仍标记 paid', (await getFpqOrder(db, owner, o2.id)).status === 'paid');
  t('纯扫码收款单无核销流水 payment_id 为 null', (await getFpqOrder(db, owner, o2.id)).payment_id == null);

  console.log('\n[6] 退款金额数学 + 状态');
  // o3 走正式结算流程，settle_amount 才会被写入（与真实异步通知一致）
  const o3 = await createFpqOrder(db, owner, {
    out_order_no: 'XM' + owner + Date.now() + '0003', order_type: 'WECHAT', pay_mode: 'native',
    amount: 100, amount_fen: toFen(100), status: 'pending', source: 'web', created_by: 1,
  });
  await settleFpqOrder(db, owner, await getFpqOrder(db, owner, o3.id), { transaction_id: 'TXN003' });
  const o3p = await getFpqOrder(db, owner, o3.id);
  t('o3 结算为 paid 且 settle_amount=100', o3p.status === 'paid' && Math.abs(Number(o3p.settle_amount) - 100) < 0.001, JSON.stringify(o3p));
  const rf1 = await createFpqRefund(db, owner, { order_id: o3.id, out_order_no: 'XM' + owner + Date.now() + '0003', refund_order_no: 'XM' + owner + '0003_R1', amount: 30, amount_fen: toFen(30), total_amt_fen: toFen(100), status: 'success', reason: '部分退', operator: '1', created_by: 1 });
  t('退款单1成功', rf1.id > 0, JSON.stringify(rf1));
  const tot1 = await refundedTotal(db, owner, o3.id);
  t('已退总额=30', Math.abs(tot1 - 30) < 0.001, 'tot=' + tot1);
  const left1 = 100 - tot1;
  t('可退余额=70', Math.abs(left1 - 70) < 0.001);
  const rf2 = await createFpqRefund(db, owner, { order_id: o3.id, out_order_no: 'XM' + owner + Date.now() + '0003', refund_order_no: 'XM' + owner + '0003_R2', amount: 70, amount_fen: toFen(70), total_amt_fen: toFen(100), status: 'success', reason: '退尾款', operator: '1', created_by: 1 });
  t('退款单2成功', rf2.id > 0, JSON.stringify(rf2));
  const tot2 = await refundedTotal(db, owner, o3.id);
  t('累计已退=100（全额）', Math.abs(tot2 - 100) < 0.001, 'tot=' + tot2);
  const rfs = await listFpqRefunds(db, owner, { order_id: o3.id });
  t('退款单列表=2 笔', rfs.length === 2, 'n=' + rfs.length);
  await updateFpqRefund(db, owner, rf1.id, { trans_stat: 'SUCCESS', status: 'success' });
  const rf1b = await getFpqRefund(db, owner, rf1.id);
  t('退款单状态/网关态可更新', rf1b.status === 'success' && rf1b.trans_stat === 'SUCCESS');

  console.log('\n[7] 统计（paid / pending / closed / 退款）');
  const ord4 = await createFpqOrder(db, owner, { out_order_no: 'XM' + owner + Date.now() + '0004', order_type: 'WECHAT', pay_mode: 'native', amount: 10, amount_fen: toFen(10), status: 'pending', source: 'web', created_by: 1 });
  const ord5 = await createFpqOrder(db, owner, { out_order_no: 'XM' + owner + Date.now() + '0005', order_type: 'WECHAT', pay_mode: 'native', amount: 20, amount_fen: toFen(20), status: 'closed', source: 'web', created_by: 1 });
  const st = await fpqStats(db, owner, {});
  // 已支付：o(180) + o2(50,纯扫码) + o3(100) = 3 笔；金额 180+50+100=330
  t('paid_count=3', Number(st.paid_count) === 3, 'paid_count=' + st.paid_count);
  t('paid_amount=330', Math.abs(Number(st.paid_amount) - 330) < 0.001, 'paid_amount=' + st.paid_amount);
  t('pending_count=1（ord4）', Number(st.pending_count) === 1, 'pending=' + st.pending_count);
  t('closed_count=1（ord5）', Number(st.closed_count) === 1, 'closed=' + st.closed_count);
  t('refund_amount=100（o3 全额退）', Math.abs(Number(st.refund_amount) - 100) < 0.001, 'refund=' + st.refund_amount);

  console.log('\n[8] 列表过滤 + 纯函数');
  const pendings = await listFpqOrders(db, owner, { status: 'pending' });
  t('按 status=pending 过滤命中 ord4', pendings.length === 1 && pendings[0].id === ord4.id);
  t('toFen 元→分', toFen(128.5) === 12850 && toFen(0.01) === 1);
  t('methodLabel 渠道映射', methodLabel('WECHAT') === '微信' && methodLabel('ALIPAY') === '支付宝' && methodLabel('UNIONPAY') === '银联' && methodLabel('BESTPAY') === '翼支付' && methodLabel('FOO') === '在线收款');

  console.log(`\n===== 在线收款(fpq) 单测：${pass} 通过 / ${fail} 失败 =====`);
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error('ERR', e); process.exit(2); });
