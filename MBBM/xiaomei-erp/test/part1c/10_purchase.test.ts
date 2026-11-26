// Part1c · 采购模块：listPurchases / createPurchase / confirmPurchase / getPurchase / getPurchaseItems /
//                 purchasePrintData / cancelPurchase / resetSettleOnCancel
// 覆盖：草稿不扣库存、确认入库+成本移动加权+流水、状态流转、撤销回滚、结算复位、owner 隔离。
import {
  newFixture,
  eq,
  countRows,
  rawRows,
  mkCategory,
  mkWarehouse,
  mkAutoProduct,
} from "../helpers/testutil.ts";

// 构造标准采购数据（owner=1，供应商=可选），返回 orderId
async function makePurchase(
  fx: any,
  items: { product_id: number; qty: number; price: number }[],
  opts: any = {},
): Promise<number> {
  const wh = opts.warehouse_id ?? (await mkWarehouse(fx, 1, "总仓"));
  const supplier_id = opts.supplier_id ?? null;
  return await fx.store.createPurchase(
    fx.db, 1, { warehouse_id: wh, supplier_id, note: opts.note || "采购单" }, items,
  );
}

Deno.test("pur: createPurchase 生成草稿单 + 明细落库 + total 重算 + 不扣库存 + code 自增", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const wh = await mkWarehouse(fx, 1, "总仓");
  const p1 = await mkAutoProduct(fx, 1, cat, "苹果", 10, 20);
  const p2 = await mkAutoProduct(fx, 1, cat, "梨", 5, 10);

  const oid = await fx.store.createPurchase(fx.db, 1, { warehouse_id: wh }, [
    { product_id: p1, qty: 10, price: 15 },
    { product_id: p2, qty: 5, price: 7 },
  ]);
  const po = await fx.store.getPurchase(fx.db, oid, 1);
  eq(po.status, "draft", "草稿状态");
  eq(Number(po.total), 10 * 15 + 5 * 7, "total 重算 150+35=185");
  eq(po.warehouse_id, wh, "仓库正确");
  eq(String(po.code).startsWith("PR-"), true, "单号前缀 PR-");

  const items = await fx.store.getPurchaseItems(fx.db, oid);
  eq(items.length, 2, "两条明细");
  eq(items[0].product_name, "苹果", "明细带商品名");
  eq(Number(items[0].qty), 10, "明细数量");

  // 草稿不扣库存（inventory 无行）
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM inventory WHERE product_id=?", [p1]), 0, "草稿不产生库存行");
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM stock_logs WHERE ref_id=? AND type='purchase'", [oid]), 0, "草稿不写 purchase 流水");

  // 二次创建 → 单号自增前缀不同
  const oid2 = await fx.store.createPurchase(fx.db, 1, { warehouse_id: wh }, [
    { product_id: p1, qty: 1, price: 9 },
  ]);
  const po2 = await fx.store.getPurchase(fx.db, oid2, 1);
  eq(String(po2.code).startsWith("PR-"), true, "第二单也是 PR 前缀");
  eq(po2.code !== po.code, true, "单号不重复（含日期序号）");
});

Deno.test("pur: listPurchases 状态过滤 + 分页 + 供应商/仓库名关联", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const wh = await mkWarehouse(fx, 1, "总仓");
  const sup = await fx.store.createParty(fx.db, "suppliers", 1, { name: "华农供应" });
  const p = await mkAutoProduct(fx, 1, cat, "苹果");

  const o1 = await fx.store.createPurchase(fx.db, 1, { warehouse_id: wh, supplier_id: sup }, [{ product_id: p, qty: 2, price: 6 }]);
  const o2 = await fx.store.createPurchase(fx.db, 1, { warehouse_id: wh }, [{ product_id: p, qty: 3, price: 7 }]);
  await fx.store.confirmPurchase(fx.db, 1, o1); // o1 已确认

  const all = await fx.store.listPurchases(fx.db, 1, {});
  eq(all.rows.length, 2, "全部 2 单，按 id 倒序");
  eq(all.rows[0].id, o2, "倒序第一是 o2");

  const conf = await fx.store.listPurchases(fx.db, 1, { status: "confirmed" });
  eq(conf.rows.length, 1, "confirmed 只 1 单");
  eq(conf.rows[0].id, o1, "命中 o1");
  eq(conf.rows[0].supplier_name, "华农供应", "带供应商名");
  eq(conf.rows[0].warehouse_name, "总仓", "带仓库名");

  const page2 = await fx.store.listPurchases(fx.db, 1, { page: 2, pageSize: 1 });
  eq(page2.rows.length, 1, "page=2 pageSize=1 返回 1 单");
  eq(page2.rows[0].id, o1, "第一页 o2、第二页 o1");
});

Deno.test("pur: confirmPurchase 状态流转 + 入库加库存 + 写 purchase 流水 + revision", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const wh = await mkWarehouse(fx, 1, "总仓");
  const p = await mkAutoProduct(fx, 1, cat, "苹果", 10, 20);

  const oid = await makePurchase(fx, [{ product_id: p, qty: 10, price: 15 }], { warehouse_id: wh });
  const r = await fx.store.confirmPurchase(fx.db, 1, oid);
  eq(r.ok, true, "确认成功");

  const po = await fx.store.getPurchase(fx.db, oid, 1);
  eq(po.status, "confirmed", "状态→confirmed");
  eq(Number(rawRows(fx, "SELECT qty FROM inventory WHERE product_id=? AND warehouse_id=?", [p, wh])[0].qty), 10, "入库 10");
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM stock_logs WHERE ref_id=? AND type='purchase'", [oid]), 1, "一条 purchase 流水");
  const log = rawRows(fx, "SELECT qty_change, owner, warehouse_id FROM stock_logs WHERE ref_id=? AND type='purchase'", [oid])[0];
  eq(Number(log.qty_change), 10, "采购流水 +10");
  eq(log.warehouse_id, wh, "流水仓库正确");
  eq(await fx.store.getRevision(fx.db, 1) > 0, true, "revision 已递增");
});

Deno.test("pur: confirmPurchase 成本移动加权（无旧库存取进价；有旧库存加权）", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const wh = await mkWarehouse(fx, 1, "总仓");
  const p = await mkAutoProduct(fx, 1, cat, "苹果", 10, 20);

  // 第一笔：无旧库存 → 成本=进价 15
  const o1 = await makePurchase(fx, [{ product_id: p, qty: 10, price: 15 }], { warehouse_id: wh });
  await fx.store.confirmPurchase(fx.db, 1, o1);
  let prod = await fx.store.getProduct(fx.db, 1, p);
  eq(Number(prod.cost_price), 15, "无旧库存 → 成本=15");

  // 第二笔：10@15 + 10@20 → (10*15+10*20)/20 = 17.5
  const o2 = await makePurchase(fx, [{ product_id: p, qty: 10, price: 20 }], { warehouse_id: wh });
  await fx.store.confirmPurchase(fx.db, 1, o2);
  prod = await fx.store.getProduct(fx.db, 1, p);
  eq(Number(prod.cost_price), 17.5, "移动加权 → 17.5");
  eq(Number(rawRows(fx, "SELECT qty FROM inventory WHERE product_id=?", [p])[0].qty), 20, "总库存 20");
});

Deno.test("pur: confirmPurchase 错误路径 —— 不存在 / 重复确认", async () => {
  const fx = newFixture();
  eq((await fx.store.confirmPurchase(fx.db, 1, 99999)).error, "not_found", "不存在 → not_found");
  const cat = await mkCategory(fx, 1, "通用");
  const wh = await mkWarehouse(fx, 1, "总仓");
  const p = await mkAutoProduct(fx, 1, cat, "苹果");
  const oid = await makePurchase(fx, [{ product_id: p, qty: 1, price: 5 }], { warehouse_id: wh });
  await fx.store.confirmPurchase(fx.db, 1, oid);
  eq((await fx.store.confirmPurchase(fx.db, 1, oid)).error, "already", "重复确认 → already");
  eq(Number(rawRows(fx, "SELECT qty FROM inventory WHERE product_id=?", [p])[0].qty), 1, "重复 confirm 未重复入库");
});

Deno.test("pur: purchasePrintData 返回供应商/仓库/明细/数量合计/未付额", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const wh = await mkWarehouse(fx, 1, "总仓", "南库位");
  const sup = await fx.store.createParty(fx.db, "suppliers", 1, { name: "华农供应", contact: "老王", phone: "138" });
  const p = await mkAutoProduct(fx, 1, cat, "苹果", 10, 20, { barcode: "690123456" });

  const oid = await fx.store.createPurchase(fx.db, 1, { warehouse_id: wh, supplier_id: sup, note: "备注X" }, [
    { product_id: p, qty: 3, price: 5 },
    { product_id: p, qty: 2, price: 5 },
  ]);
  const d = await fx.store.purchasePrintData(fx.db, 1, oid);
  eq(d.supplier_name, "华农供应", "供应商名");
  eq(d.supplier_contact, "老王", "供应商联系人");
  eq(d.warehouse_name, "总仓", "仓库名");
  eq(d.warehouse_location, "南库位", "仓库位置");
  eq(Number(d.total), 25, "总额 3*5+2*5=25");
  eq(Number(d.qty_total), 5, "数量合计 5");
  eq(Number(d.due), 25, "未付=total-settle=25");
  eq(d.items.length, 2, "两条明细");
  eq(d.items[0].barcode, "690123456", "明细含条码");
  eq(Number(d.items[0].subtotal), 15, "明细小计 3*5=15");
  eq(d.note, "备注X", "带备注");
  eq((await fx.store.purchasePrintData(fx.db, 1, 99999)), null, "不存在 → null");
});

Deno.test("pur: cancelPurchase 回滚库存 + 反向流水 + 状态 cancelled + 结算清零", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const wh = await mkWarehouse(fx, 1, "总仓");
  const p = await mkAutoProduct(fx, 1, cat, "苹果");
  const oid = await makePurchase(fx, [{ product_id: p, qty: 10, price: 15 }], { warehouse_id: wh });
  await fx.store.confirmPurchase(fx.db, 1, oid);
  eq(Number(rawRows(fx, "SELECT qty FROM inventory WHERE product_id=?", [p])[0].qty), 10, "确认后库存 10");

  // 模拟已付过款：手工置 settle
  await fx.db.prepare("UPDATE purchase_orders SET settle=50 WHERE id=?").bind(oid).runRaw();

  const r = await fx.store.cancelPurchase(fx.db, 1, oid);
  eq(r.ok, true, "取消成功");
  eq((await fx.store.getPurchase(fx.db, oid, 1)).status, "cancelled", "状态 cancelled");
  eq(Number(rawRows(fx, "SELECT qty FROM inventory WHERE product_id=?", [p])[0].qty), 0, "库存回滚到 0");
  eq(Number(rawRows(fx, "SELECT settle FROM purchase_orders WHERE id=?", [oid])[0].settle), 0, "settle 清零");
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM stock_logs WHERE ref_id=? AND type='cancel_purchase'", [oid]), 1, "一条 cancel_purchase 反向流水");
  const cl = rawRows(fx, "SELECT qty_change FROM stock_logs WHERE ref_id=? AND type='cancel_purchase'", [oid])[0];
  eq(Number(cl.qty_change), -10, "反向流水 -10");
});

Deno.test("pur: cancelPurchase 错误路径 —— 不存在 / 未确认 / 已取消 / owner 隔离", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const wh = await mkWarehouse(fx, 1, "总仓");
  const p = await mkAutoProduct(fx, 1, cat, "苹果");

  eq((await fx.store.cancelPurchase(fx.db, 1, 99999)).error, "not_found", "不存在 → not_found");

  const o_draft = await makePurchase(fx, [{ product_id: p, qty: 5, price: 5 }], { warehouse_id: wh });
  eq((await fx.store.cancelPurchase(fx.db, 1, o_draft)).error, "not_confirmed", "草稿单不可取消");

  const o_ok = await makePurchase(fx, [{ product_id: p, qty: 5, price: 5 }], { warehouse_id: wh });
  await fx.store.confirmPurchase(fx.db, 1, o_ok);
  await fx.store.cancelPurchase(fx.db, 1, o_ok);
  eq((await fx.store.cancelPurchase(fx.db, 1, o_ok)).error, "already_cancelled", "再次取消 → already_cancelled");

  // owner=2 取消 owner=1 的单 → not_found（owner 隔离）
  eq((await fx.store.cancelPurchase(fx.db, 2, o_ok)).error, "not_found", "owner=2 取不到 owner=1 的单");
});

Deno.test("pur: resetSettleOnCancel 直接把采购单 settle 清零且 owner 拦截", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const wh = await mkWarehouse(fx, 1, "总仓");
  const p = await mkAutoProduct(fx, 1, cat, "苹果");
  const oid = await makePurchase(fx, [{ product_id: p, qty: 1, price: 9 }], { warehouse_id: wh });
  await fx.db.prepare("UPDATE purchase_orders SET settle=80 WHERE id=?").bind(oid).runRaw();

  await fx.store.resetSettleOnCancel(fx.db, "purchase_orders", oid, 1);
  eq(Number(rawRows(fx, "SELECT settle FROM purchase_orders WHERE id=?", [oid])[0].settle), 0, "owner=1 清零成功");

  // owner=2 调用不清零（WHERE owner=1 不匹配）
  await fx.db.prepare("UPDATE purchase_orders SET settle=33 WHERE id=?").bind(oid).runRaw();
  await fx.store.resetSettleOnCancel(fx.db, "purchase_orders", oid, 2);
  eq(Number(rawRows(fx, "SELECT settle FROM purchase_orders WHERE id=?", [oid])[0].settle), 33, "owner=2 改不到 owner=1 的单");
});
