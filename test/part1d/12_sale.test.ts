// Part1d · 销售模块：listSales / createSale / confirmSale / getSale / getSaleItems /
//                 salePrintData / cancelSale / resetSettleOnCancel
// 覆盖：草稿不扣库存、确认出库+利润字段+流水、状态流转、撤销回滚+settle 清零、
//       错误路径、owner 隔离。
import {
  newFixture,
  eq,
  countRows,
  rawRows,
  mkCategory,
  mkWarehouse,
  mkAutoProduct,
} from "../helpers/testutil.ts";

// 构造标准销售（owner=1），返回 orderId
async function makeSale(
  fx: any,
  items: { product_id: number; qty: number; price?: number }[],
  opts: any = {},
): Promise<number> {
  const wh = opts.warehouse_id ?? (await mkWarehouse(fx, 1, "总仓"));
  const customer_id = opts.customer_id ?? null;
  return await fx.store.createSale(
    fx.db, 1,
    { warehouse_id: wh, customer_id, pay_method: opts.pay_method || "", note: opts.note || "销售单" },
    items.map((it) => ({ product_id: it.product_id, qty: it.qty, price: it.price ?? 20 })),
  );
}

Deno.test("sale: createSale 生成草稿 + 明细落库(带成本) + total/profit 重算 + 不扣库存 + code", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const wh = await mkWarehouse(fx, 1, "总仓");
  const p1 = await mkAutoProduct(fx, 1, cat, "苹果", 10, 20); // cost 10
  const p2 = await mkAutoProduct(fx, 1, cat, "梨", 5, 15);    // cost 5

  const oid = await makeSale(fx, [
    { product_id: p1, qty: 3, price: 20 },
    { product_id: p2, qty: 2, price: 15 },
  ], { warehouse_id: wh });
  const so = await fx.store.getSale(fx.db, oid, 1);
  eq(so.status, "draft", "状态 draft");
  eq(String(so.code).startsWith("SA-"), true, "单号前缀 SA-");
  eq(Number(so.total), 3 * 20 + 2 * 15, "total 重算 60+30=90");
  eq(Number(so.profit), 3 * (20 - 10) + 2 * (15 - 5), "profit 由明细成本计算 (10+20)=30");
  eq(so.warehouse_id, wh, "仓库正确");

  const items = await fx.store.getSaleItems(fx.db, oid);
  eq(items.length, 2, "两条明细");
  eq(items[0].product_name, "苹果", "明细带商品名");
  eq(Number(items[0].cost), 10, "明细成本取自商品 cost_price");
  eq(Number(items[0].qty), 3, "明细数量");

  // 草稿不扣库存
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM inventory WHERE product_id=?", [p1]), 0, "草稿不产生库存行");
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM stock_logs WHERE ref_id=? AND type='sale'", [oid]), 0, "草稿不写 sale 流水");

  // 二次创建 → 单号自增（日期序号不同）
  const oid2 = await makeSale(fx, [{ product_id: p1, qty: 1, price: 20 }], { warehouse_id: wh });
  const so2 = await fx.store.getSale(fx.db, oid2, 1);
  eq(so2.code !== so.code, true, "单号不重复");
});

Deno.test("sale: listSales 状态过滤 + 分页 + 客户/仓库名关联 + 倒序", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const wh = await mkWarehouse(fx, 1, "总仓");
  const cus = await fx.store.createParty(fx.db, "customers", 1, { name: "大客户" });
  const p = await mkAutoProduct(fx, 1, cat, "苹果");
  await fx.store.adjustInventory(fx.db, 1, p, wh, 30, "seed"); // 供 confirmSale 出库

  const o1 = await makeSale(fx, [{ product_id: p, qty: 2, price: 20 }], { warehouse_id: wh, customer_id: cus });
  const o2 = await makeSale(fx, [{ product_id: p, qty: 3, price: 20 }], { warehouse_id: wh });
  await fx.store.confirmSale(fx.db, 1, o1);

  const all = await fx.store.listSales(fx.db, 1, {});
  eq(all.rows.length, 2, "全部 2 单");
  eq(all.rows[0].id, o2, "按 id 倒序，第一是 o2");

  const conf = await fx.store.listSales(fx.db, 1, { status: "confirmed" });
  eq(conf.rows.length, 1, "confirmed 只 1 单");
  eq(conf.rows[0].id, o1, "命中 o1");
  eq(conf.rows[0].customer_name, "大客户", "带客户名");
  eq(conf.rows[0].warehouse_name, "总仓", "带仓库名");

  const page2 = await fx.store.listSales(fx.db, 1, { page: 2, pageSize: 1 });
  eq(page2.rows.length, 1, "page=2 pageSize=1 返回 1 单");
  eq(page2.rows[0].id, o1, "第二页是 o1");
});

Deno.test("sale: getSale / getSaleItems owner 隔离", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const wh = await mkWarehouse(fx, 1, "总仓");
  const p = await mkAutoProduct(fx, 1, cat, "苹果");
  const oid = await makeSale(fx, [{ product_id: p, qty: 1, price: 20 }], { warehouse_id: wh });

  eq((await fx.store.getSale(fx.db, oid, 1)) !== null, true, "owner=1 可取到");
  eq(await fx.store.getSale(fx.db, oid, 2), null, "owner=2 取不到 → null");
  eq(await fx.store.getSale(fx.db, 99999, 1), null, "不存在 → null");
  eq((await fx.store.getSaleItems(fx.db, oid)).length, 1, "明细可取");
});

Deno.test("sale: salePrintData 单头快照 + 明细(条码/小计) + qty_total + due + null + owner", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const wh = await mkWarehouse(fx, 1, "总仓", "南库位");
  const cus = await fx.store.createParty(fx.db, "customers", 1, { name: "大客户", contact: "张三", phone: "139" });
  const p = await mkAutoProduct(fx, 1, cat, "苹果", 10, 20, { barcode: "690111222" });

  const oid = await makeSale(fx, [
    { product_id: p, qty: 3, price: 20 },
    { product_id: p, qty: 2, price: 20 },
  ], { warehouse_id: wh, customer_id: cus, note: "备注Y" });

  // 先模拟收到部分款，验证 due = total - settle
  await fx.db.prepare("UPDATE sales_orders SET settle=20 WHERE id=?").bind(oid).runRaw();

  const d = await fx.store.salePrintData(fx.db, 1, oid);
  eq(d.customer_name, "大客户", "客户名");
  eq(d.customer_contact, "张三", "客户联系人");
  eq(d.warehouse_name, "总仓", "仓库名");
  eq(d.warehouse_location, "南库位", "仓库位置");
  eq(Number(d.total), 100, "总额 3*20+2*20=100");
  eq(Number(d.qty_total), 5, "数量合计 5");
  eq(Number(d.due), 80, "未收 = 100-20=80");
  eq(d.profit !== undefined, true, "含 profit 字段");
  eq(d.items.length, 2, "两条明细");
  eq(d.items[0].barcode, "690111222", "明细含条码");
  eq(Number(d.items[0].subtotal), 60, "明细小计 3*20=60");
  eq(d.note, "备注Y", "带备注");
  eq(await fx.store.salePrintData(fx.db, 1, 99999), null, "不存在 → null");
  eq(await fx.store.salePrintData(fx.db, 2, oid), null, "owner=2 取不到 → null");
});

Deno.test("sale: confirmSale 状态流转 + 出库扣库存 + 写 sale 流水 + profit 已锁定 + revision", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const wh = await mkWarehouse(fx, 1, "总仓");
  const p = await mkAutoProduct(fx, 1, cat, "苹果", 10, 20);
  await fx.store.adjustInventory(fx.db, 1, p, wh, 50, "seed"); // 库存 50

  const oid = await makeSale(fx, [{ product_id: p, qty: 4, price: 25 }], { warehouse_id: wh });
  const r = await fx.store.confirmSale(fx.db, 1, oid);
  eq(r.ok, true, "确认成功");

  const so = await fx.store.getSale(fx.db, oid, 1);
  eq(so.status, "confirmed", "状态 confirmed");
  eq(Number(so.profit), 4 * (25 - 10), "利润 (25-10)*4=60");
  eq(Number(rawRows(fx, "SELECT qty FROM inventory WHERE product_id=? AND warehouse_id=?", [p, wh])[0].qty), 46, "库存 50-4=46");
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM stock_logs WHERE ref_id=? AND type='sale'", [oid]), 1, "一条 sale 流水");
  const log = rawRows(fx, "SELECT qty_change FROM stock_logs WHERE ref_id=? AND type='sale'", [oid])[0];
  eq(Number(log.qty_change), -4, "销售流水 -4");
  eq(await fx.store.getRevision(fx.db, 1) > 0, true, "revision 已递增");
});

Deno.test("sale: confirmSale 错误路径 —— 不存在 / 重复确认 / 已取消 / 库存不足", async () => {
  const fx = newFixture();
  eq((await fx.store.confirmSale(fx.db, 1, 99999)).error, "not_found", "不存在 → not_found");

  const cat = await mkCategory(fx, 1, "通用");
  const wh = await mkWarehouse(fx, 1, "总仓");
  const p = await mkAutoProduct(fx, 1, cat, "苹果");
  await fx.store.adjustInventory(fx.db, 1, p, wh, 10, "seed");

  const oid = await makeSale(fx, [{ product_id: p, qty: 2, price: 20 }], { warehouse_id: wh });
  await fx.store.confirmSale(fx.db, 1, oid);
  eq((await fx.store.confirmSale(fx.db, 1, oid)).error, "already", "重复确认 → already");
  eq(Number(rawRows(fx, "SELECT qty FROM inventory WHERE product_id=?", [p])[0].qty), 8, "重复 confirm 未重复出库");

  // 已取消单确认 → cancelled 防护
  const oid2 = await makeSale(fx, [{ product_id: p, qty: 1, price: 20 }], { warehouse_id: wh });
  await fx.store.confirmSale(fx.db, 1, oid2);
  await fx.store.cancelSale(fx.db, 1, oid2);
  eq((await fx.store.confirmSale(fx.db, 1, oid2)).error, "cancelled", "取消单再确认 → cancelled");

  // 库存只剩 8（10 → 卖2 → 卖1又取消回滚），再卖 9 → 库存不足
  const oid3 = await makeSale(fx, [{ product_id: p, qty: 9, price: 20 }], { warehouse_id: wh });
  const r3 = await fx.store.confirmSale(fx.db, 1, oid3);
  // seed 10 → oid 卖2 → 8 → oid2 卖1 → 7 → cancel(oid2) 回滚 → 8，再卖 9 → insufficient
  eq(r3.error, "insufficient", "库存不足 → insufficient");
  eq(r3.product_id, p, "返回不足商品 id");
  eq((await fx.store.getSale(fx.db, oid3, 1)).status, "draft", "不足时不改状态（保持草稿）");

  // 完全无库存行
  const p2 = await mkAutoProduct(fx, 1, cat, "梨");
  const oid4 = await makeSale(fx, [{ product_id: p2, qty: 1, price: 20 }], { warehouse_id: wh });
  eq((await fx.store.confirmSale(fx.db, 1, oid4)).error, "insufficient", "无库存行 → insufficient");
});

Deno.test("sale: cancelSale 回滚库存 + 反向流水 + settle 清零 + 状态 cancelled", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const wh = await mkWarehouse(fx, 1, "总仓");
  const p = await mkAutoProduct(fx, 1, cat, "苹果");
  await fx.store.adjustInventory(fx.db, 1, p, wh, 20, "seed");

  const oid = await makeSale(fx, [{ product_id: p, qty: 5, price: 20 }], { warehouse_id: wh });
  await fx.store.confirmSale(fx.db, 1, oid);
  eq(Number(rawRows(fx, "SELECT qty FROM inventory WHERE product_id=?", [p])[0].qty), 15, "确认后 15");

  // 模拟已收款
  await fx.db.prepare("UPDATE sales_orders SET settle=100 WHERE id=?").bind(oid).runRaw();

  const r = await fx.store.cancelSale(fx.db, 1, oid);
  eq(r.ok, true, "取消成功");
  eq((await fx.store.getSale(fx.db, oid, 1)).status, "cancelled", "状态 cancelled");
  eq(Number(rawRows(fx, "SELECT qty FROM inventory WHERE product_id=?", [p])[0].qty), 20, "库存回滚 20");
  eq(Number(rawRows(fx, "SELECT settle FROM sales_orders WHERE id=?", [oid])[0].settle), 0, "settle 清零");
  eq(Number(rawRows(fx, "SELECT profit FROM sales_orders WHERE id=?", [oid])[0].profit), 50, "profit 字段保留历史"),
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM stock_logs WHERE ref_id=? AND type='cancel_sale'", [oid]), 1, "一条 cancel_sale 反向流水");
  const cl = rawRows(fx, "SELECT qty_change FROM stock_logs WHERE ref_id=? AND type='cancel_sale'", [oid])[0];
  eq(Number(cl.qty_change), 5, "反向流水 +5");
});

Deno.test("sale: cancelSale 错误路径 —— 不存在 / 未确认 / 已取消 / owner 隔离", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const wh = await mkWarehouse(fx, 1, "总仓");
  const p = await mkAutoProduct(fx, 1, cat, "苹果");
  await fx.store.adjustInventory(fx.db, 1, p, wh, 10, "seed");

  eq((await fx.store.cancelSale(fx.db, 1, 99999)).error, "not_found", "不存在 → not_found");

  const o_draft = await makeSale(fx, [{ product_id: p, qty: 1, price: 20 }], { warehouse_id: wh });
  eq((await fx.store.cancelSale(fx.db, 1, o_draft)).error, "not_confirmed", "草稿单不可取消");

  const o_ok = await makeSale(fx, [{ product_id: p, qty: 2, price: 20 }], { warehouse_id: wh });
  await fx.store.confirmSale(fx.db, 1, o_ok);
  await fx.store.cancelSale(fx.db, 1, o_ok);
  eq((await fx.store.cancelSale(fx.db, 1, o_ok)).error, "already_cancelled", "再次取消 → already_cancelled");

  // owner=2 取消 owner=1 的单 → not_found
  const r2 = await fx.store.cancelSale(fx.db, 2, o_ok);
  eq(r2.error, "not_found", "owner=2 取不到 owner=1 的单（not_found 优先于 already_cancelled）");

  // owner=2 取消已确认的 o2 同样 not_found
  const o2 = await makeSale(fx, [{ product_id: p, qty: 1, price: 20 }], { warehouse_id: wh });
  await fx.store.confirmSale(fx.db, 1, o2);
  eq((await fx.store.cancelSale(fx.db, 2, o2)).error, "not_found", "owner=2 不能取消 owner=1 的单");
});

Deno.test("sale: resetSettleOnCancel 销售结算清零 + owner 拦截", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const wh = await mkWarehouse(fx, 1, "总仓");
  const p = await mkAutoProduct(fx, 1, cat, "苹果");
  const oid = await makeSale(fx, [{ product_id: p, qty: 1, price: 20 }], { warehouse_id: wh });
  await fx.db.prepare("UPDATE sales_orders SET settle=66 WHERE id=?").bind(oid).runRaw();

  await fx.store.resetSettleOnCancel(fx.db, "sales_orders", oid, 1);
  eq(Number(rawRows(fx, "SELECT settle FROM sales_orders WHERE id=?", [oid])[0].settle), 0, "owner=1 清零成功");

  await fx.db.prepare("UPDATE sales_orders SET settle=33 WHERE id=?").bind(oid).runRaw();
  await fx.store.resetSettleOnCancel(fx.db, "sales_orders", oid, 2);
  eq(Number(rawRows(fx, "SELECT settle FROM sales_orders WHERE id=?", [oid])[0].settle), 33, "owner=2 改不到 owner=1 的单");
});
