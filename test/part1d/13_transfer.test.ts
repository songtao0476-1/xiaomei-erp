// Part1d · 调拨模块：listTransfers / createTransfer / confirmTransfer /
//                 getTransfer / getTransferItems / cancelTransfer
// 覆盖：草稿不扣库存、确认出仓减+入仓加+两仓守恒、Stock_logs transfer_out/in、
//       负库存边界（超调拨必须拒绝）、撤销回滚两仓、错误路径、owner 隔离。
import {
  newFixture,
  eq,
  countRows,
  rawRows,
  mkCategory,
  mkWarehouse,
  mkAutoProduct,
} from "../helpers/testutil.ts";

async function makeTransfer(
  fx: any,
  fromWh: number,
  toWh: number,
  items: { product_id: number; qty: number }[],
  note = "调拨",
): Promise<number> {
  return await fx.store.createTransfer(fx.db, 1, { from_wh: fromWh, to_wh: toWh, note }, items);
}

function qtyOf(fx: any, pid: number, wid: number): number {
  const r = rawRows(fx, "SELECT qty FROM inventory WHERE product_id=? AND warehouse_id=?", [pid, wid])[0];
  return r ? Number(r.qty) : 0;
}

Deno.test("tf: createTransfer 生成草稿 + 明细落库 + code + 不扣库存", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const wA = await mkWarehouse(fx, 1, "总仓");
  const wB = await mkWarehouse(fx, 1, "分仓");
  const p1 = await mkAutoProduct(fx, 1, cat, "苹果");
  const p2 = await mkAutoProduct(fx, 1, cat, "梨");

  const tid = await makeTransfer(fx, wA, wB, [
    { product_id: p1, qty: 6 },
    { product_id: p2, qty: 4 },
  ]);
  const t = await fx.store.getTransfer(fx.db, tid, 1);
  eq(t.status, "draft", "草稿状态");
  eq(String(t.code).startsWith("TR-"), true, "单号前缀 TR-");
  eq(t.from_wh, wA, "出库仓");
  eq(t.to_wh, wB, "入库仓");

  const items = await fx.store.getTransferItems(fx.db, tid);
  eq(items.length, 2, "两条明细");
  eq(items[0].product_name, "苹果", "明细带商品名");
  eq(Number(items[0].qty), 6, "明细数量");

  // 草稿不扣库存
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM inventory WHERE product_id=?", [p1]), 0, "草稿不产生库存行");
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM stock_logs WHERE ref_id=?", [tid]), 0, "草稿不写流水");
});

Deno.test("tf: listTransfers 分页 + 倒序", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const wA = await mkWarehouse(fx, 1, "总仓");
  const wB = await mkWarehouse(fx, 1, "分仓");
  const p = await mkAutoProduct(fx, 1, cat, "苹果");

  const t1 = await makeTransfer(fx, wA, wB, [{ product_id: p, qty: 1 }]);
  const t2 = await makeTransfer(fx, wA, wB, [{ product_id: p, qty: 2 }]);

  const all = await fx.store.listTransfers(fx.db, 1, {});
  eq(all.rows.length, 2, "共 2 单");
  eq(all.rows[0].id, t2, "倒序第一 t2");

  const page2 = await fx.store.listTransfers(fx.db, 1, { page: 2, pageSize: 1 });
  eq(page2.rows.length, 1, "第二页 1 单");
  eq(page2.rows[0].id, t1, "第二页 t1");

  // owner=2 看不到
  eq((await fx.store.listTransfers(fx.db, 2, {})).rows.length, 0, "owner=2 看不到");
});

Deno.test("tf: confirmTransfer 出仓减、入仓加（含目标仓无库存行）、两仓守恒 + 流水", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const wA = await mkWarehouse(fx, 1, "总仓");
  const wB = await mkWarehouse(fx, 1, "分仓");
  const p = await mkAutoProduct(fx, 1, cat, "苹果");
  // 总仓 20，分仓无库存行
  await fx.store.adjustInventory(fx.db, 1, p, wA, 20, "seed");

  const tid = await makeTransfer(fx, wA, wB, [{ product_id: p, qty: 6 }]);
  const r = await fx.store.confirmTransfer(fx.db, 1, tid);
  eq(r.ok, true, "确认成功");
  eq((await fx.store.getTransfer(fx.db, tid, 1)).status, "confirmed", "状态 confirmed");
  eq(qtyOf(fx, p, wA), 14, "总仓 20-6=14");
  eq(qtyOf(fx, p, wB), 6, "分仓 0+6=6（目标仓无行自动创建）");
  eq(Number(rawRows(fx, "SELECT COALESCE(SUM(qty),0) AS q FROM inventory WHERE product_id=?", [p])[0].q), 20, "两仓守恒 20");
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM stock_logs WHERE ref_id=? AND type='transfer_out'", [tid]), 1, "一条 transfer_out");
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM stock_logs WHERE ref_id=? AND type='transfer_in'", [tid]), 1, "一条 transfer_in");
  eq(Number(rawRows(fx, "SELECT qty_change FROM stock_logs WHERE ref_id=? AND type='transfer_out'", [tid])[0].qty_change), -6, "出仓流水 -6");
  eq(Number(rawRows(fx, "SELECT qty_change FROM stock_logs WHERE ref_id=? AND type='transfer_in'", [tid])[0].qty_change), 6, "入仓流水 +6");
  eq(await fx.store.getRevision(fx.db, 1) > 0, true, "revision 递增");
});

Deno.test("tf: confirmTransfer 错误路径 —— 不存在 / 重复确认 / 已取消", async () => {
  const fx = newFixture();
  eq((await fx.store.confirmTransfer(fx.db, 1, 99999)).error, "not_found", "不存在 → not_found");

  const cat = await mkCategory(fx, 1, "通用");
  const wA = await mkWarehouse(fx, 1, "总仓");
  const wB = await mkWarehouse(fx, 1, "分仓");
  const p = await mkAutoProduct(fx, 1, cat, "苹果");
  await fx.store.adjustInventory(fx.db, 1, p, wA, 10, "seed");

  const tid = await makeTransfer(fx, wA, wB, [{ product_id: p, qty: 2 }]);
  await fx.store.confirmTransfer(fx.db, 1, tid);
  eq((await fx.store.confirmTransfer(fx.db, 1, tid)).error, "already", "重复确认 → already");
  eq(qtyOf(fx, p, wA), 8, "重复 confirm 未重复扣减");

  const tid2 = await makeTransfer(fx, wA, wB, [{ product_id: p, qty: 1 }]);
  await fx.store.confirmTransfer(fx.db, 1, tid2);
  await fx.store.cancelTransfer(fx.db, 1, tid2);
  eq((await fx.store.confirmTransfer(fx.db, 1, tid2)).error, "cancelled", "取消单再确认 → cancelled");
});

Deno.test("tf: confirmTransfer 超调拨（出仓库存不足）必须拒绝，两仓不被改动", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const wA = await mkWarehouse(fx, 1, "总仓");
  const wB = await mkWarehouse(fx, 1, "分仓");
  const p = await mkAutoProduct(fx, 1, cat, "苹果");
  // 总仓只有 10，却调拨 20
  await fx.store.adjustInventory(fx.db, 1, p, wA, 10, "seed");

  const tid = await makeTransfer(fx, wA, wB, [{ product_id: p, qty: 20 }]);
  const r = await fx.store.confirmTransfer(fx.db, 1, tid);
  eq(r.error, "insufficient", "出仓库存不足 → insufficient");
  eq(r.product_id, p, "返回不足商品 id");
  eq(qtyOf(fx, p, wA), 10, "出仓不被扣成负数");
  eq(qtyOf(fx, p, wB), 0, "入仓不增");
  eq((await fx.store.getTransfer(fx.db, tid, 1)).status, "draft", "不足时不改状态（保持草稿）");
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM stock_logs WHERE ref_id=? AND type='transfer_out'", [tid]), 0, "未写流水");
});

Deno.test("tf: confirmTransfer 多明细部分不足 → 整体拒绝（原子性，无半扣）", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const wA = await mkWarehouse(fx, 1, "总仓");
  const wB = await mkWarehouse(fx, 1, "分仓");
  const p1 = await mkAutoProduct(fx, 1, cat, "苹果");
  const p2 = await mkAutoProduct(fx, 1, cat, "梨");
  await fx.store.adjustInventory(fx.db, 1, p1, wA, 10, "seed");
  await fx.store.adjustInventory(fx.db, 1, p2, wA, 3, "seed"); // p2 只有 3

  const tid = await makeTransfer(fx, wA, wB, [
    { product_id: p1, qty: 5 }, // 充足
    { product_id: p2, qty: 5 }, // 不足（3 < 5）
  ]);
  const r = await fx.store.confirmTransfer(fx.db, 1, tid);
  eq(r.error, "insufficient", "部分不足 → insufficient");
  eq(qtyOf(fx, p1, wA), 10, "p1（充足商品）也未被扣（原子回滚）");
  eq(qtyOf(fx, p1, wB), 0, "p1 未入分仓");
  eq((await fx.store.getTransfer(fx.db, tid, 1)).status, "draft", "保持草稿");
});

Deno.test("tf: cancelTransfer 基于流水回滚两仓 + cancel_transfer 反向流水 + 状态 cancelled", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const wA = await mkWarehouse(fx, 1, "总仓");
  const wB = await mkWarehouse(fx, 1, "分仓");
  const p = await mkAutoProduct(fx, 1, cat, "苹果");
  await fx.store.adjustInventory(fx.db, 1, p, wA, 20, "seed");

  const tid = await makeTransfer(fx, wA, wB, [{ product_id: p, qty: 6 }]);
  await fx.store.confirmTransfer(fx.db, 1, tid);
  const r = await fx.store.cancelTransfer(fx.db, 1, tid);
  eq(r.ok, true, "取消成功");
  eq((await fx.store.getTransfer(fx.db, tid, 1)).status, "cancelled", "状态 cancelled");
  eq(qtyOf(fx, p, wA), 20, "出仓回滚 20");
  eq(qtyOf(fx, p, wB), 0, "入仓回滚 0");
  eq(Number(rawRows(fx, "SELECT COALESCE(SUM(qty),0) AS q FROM inventory WHERE product_id=?", [p])[0].q), 20, "两仓守恒仍 20");
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM stock_logs WHERE ref_id=? AND type='cancel_transfer'", [tid]), 2, "每条原流水对应一条反向 cancel_transfer");
});

Deno.test("tf: cancelTransfer 错误路径 —— 不存在 / 未确认 / 已取消 / owner 隔离", async () => {
  const fx = newFixture();
  eq((await fx.store.cancelTransfer(fx.db, 1, 99999)).error, "not_found", "不存在 → not_found");

  const cat = await mkCategory(fx, 1, "通用");
  const wA = await mkWarehouse(fx, 1, "总仓");
  const wB = await mkWarehouse(fx, 1, "分仓");
  const p = await mkAutoProduct(fx, 1, cat, "苹果");
  await fx.store.adjustInventory(fx.db, 1, p, wA, 10, "seed");

  const t_draft = await makeTransfer(fx, wA, wB, [{ product_id: p, qty: 1 }]);
  eq((await fx.store.cancelTransfer(fx.db, 1, t_draft)).error, "not_confirmed", "草稿单不可取消");

  const t_ok = await makeTransfer(fx, wA, wB, [{ product_id: p, qty: 2 }]);
  await fx.store.confirmTransfer(fx.db, 1, t_ok);
  await fx.store.cancelTransfer(fx.db, 1, t_ok);
  eq((await fx.store.cancelTransfer(fx.db, 1, t_ok)).error, "already_cancelled", "再次取消 → already_cancelled");

  // owner=2 取消 owner=1 的单 → not_found
  eq((await fx.store.cancelTransfer(fx.db, 2, t_ok)).error, "not_found", "owner=2 取不到 owner=1 的单");
});
