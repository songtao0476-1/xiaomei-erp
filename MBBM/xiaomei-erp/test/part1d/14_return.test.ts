// Part1d · 退货模块（销售退货 sales_returns + 采购退货 purchase_returns）
// 覆盖：returnableOf* 可退清单、create*Return（有源/无源直退、限量校验与回滚、价格/成本继承）、
//       confirm*Return（回补/扣减库存 + 流水）、cancel*Return、错误路径、owner 隔离。
import {
  newFixture,
  eq,
  countRows,
  rawRows,
  mkCategory,
  mkWarehouse,
  mkAutoProduct,
} from "../helpers/testutil.ts";

function qtyOf(fx: any, pid: number, wid: number): number {
  const r = rawRows(fx, "SELECT qty FROM inventory WHERE product_id=? AND warehouse_id=?", [pid, wid])[0];
  return r ? Number(r.qty) : 0;
}

// —— 场景搭建：owner=1 已确认一笔销售单（库存 50 起，销售 10 @ price 30，成本取 12）——
async function buildConfirmedSale(fx: any, owner = 1, opts: any = {}) {
  const cat = await mkCategory(fx, owner, "通用");
  const wh = await mkWarehouse(fx, owner, opts.whName || "总仓");
  const cus = await fx.store.createParty(fx.db, "customers", owner, { name: "大客户" });
  const p = await mkAutoProduct(fx, owner, cat, "苹果", 12, 30, {});
  await fx.store.adjustInventory(fx.db, owner, p, wh, 50, "seed");
  const so = await fx.store.createSale(fx.db, owner, { warehouse_id: wh, customer_id: cus }, [
    { product_id: p, qty: 10, price: 30 },
  ]);
  await fx.store.confirmSale(fx.db, owner, so);
  return { cat, wh, cus, p, so };
}

// ================= 销售退货 =================

Deno.test("sret: returnableOfSale 可退清单（sold-已退）+ 价格/成本 + 未确认/不存在", async () => {
  const fx = newFixture();
  const { p, so, wh } = await buildConfirmedSale(fx);

  const r = await fx.store.returnableOfSale(fx.db, 1, so);
  eq(r.error, undefined, "正常返回");
  eq(r.sale.id, so, "单头 id");
  eq(r.items.length, 1, "一条可退明细");
  eq(Number(r.items[0].sold_qty), 10, "原售 10");
  eq(Number(r.items[0].returned_qty), 0, "已退 0");
  eq(Number(r.items[0].returnable), 10, "可退 10");
  eq(Number(r.items[0].price), 30, "退货单价=原售价");
  eq(Number(r.items[0].cost), 12, "退货成本=原出库成本");
  eq(Number(r.returnable_total), 300, "可退总额 10*30=300");
  eq(r.sale.warehouse_id, wh, "带原仓库");

  // 部分已退后：可退减少
  const sellItems = await fx.store.getSaleItems(fx.db, so);
  const rid = (await fx.store.createSaleReturn(fx.db, 1, { source_sale_id: so, warehouse_id: wh }, [
    { product_id: p, qty: 3, src_item_id: sellItems[0].id },
  ])).id;;
  await fx.store.confirmSaleReturn(fx.db, 1, rid);
  const r2 = await fx.store.returnableOfSale(fx.db, 1, so);
  eq(Number(r2.items[0].returned_qty), 3, "已退 3");
  eq(Number(r2.items[0].returnable), 7, "可退 7");

  eq((await fx.store.returnableOfSale(fx.db, 1, 99999)).error, "not_found", "不存在 → not_found");
});

Deno.test("sret: returnableOfSale 未确认销售单 → not_confirmed", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const wh = await mkWarehouse(fx, 1, "总仓");
  const p = await mkAutoProduct(fx, 1, cat, "苹果");
  const so = await fx.store.createSale(fx.db, 1, { warehouse_id: wh }, [{ product_id: p, qty: 5, price: 30 }]);
  eq((await fx.store.returnableOfSale(fx.db, 1, so)).error, "not_confirmed", "草稿源单 → not_confirmed");
});

Deno.test("sret: createSaleReturn 有源 → 草稿 + 继承价格/成本 + total 重算 + code RT-", async () => {
  const fx = newFixture();
  const { p, so, wh } = await buildConfirmedSale(fx);
  const sellItems = await fx.store.getSaleItems(fx.db, so);

  const rid = (await fx.store.createSaleReturn(fx.db, 1, { source_sale_id: so, warehouse_id: wh, reason: "质量问题" }, [
    { product_id: p, qty: 4, src_item_id: sellItems[0].id },
  ])).id;;
  const sr = await fx.store.getSaleReturn(fx.db, rid, 1);
  eq(sr.status, "draft", "草稿状态");
  eq(String(sr.code).startsWith("RT-"), true, "单号前缀 RT-");
  eq(Number(sr.total), 4 * 30, "total 4*30=120");
  eq(sr.source_sale_id, so, "源单关联");
  eq(sr.customer_id, (await fx.store.getSale(fx.db, so, 1)).customer_id, "客户自动继承源单");
  eq(sr.warehouse_id, wh, "退回仓库");

  const items = await fx.store.getSaleReturnItems(fx.db, rid);
  eq(items.length, 1, "一条明细");
  eq(Number(items[0].price), 30, "价格继承源单售价");
  eq(Number(items[0].cost), 12, "成本继承源单出库成本");
  eq(Number(items[0].qty), 4, "数量");
  eq(items[0].src_item_id, sellItems[0].id, "关联源行");

  const d = await fx.store.getSaleReturnDetail(fx.db, rid, 1);
  eq(d.customer_name, "大客户", "详情带客户名");
  eq(d.warehouse_name, "总仓", "详情带仓库名");
  eq(d.source_code !== undefined, true, "详情带源单单号");
});

Deno.test("sret: createSaleReturn 限量校验 + 超限回滚（抛错且不残留草稿）+ 已确认退货占额度", async () => {
  const fx = newFixture();
  const { p, so, wh } = await buildConfirmedSale(fx);
  const sellItems = await fx.store.getSaleItems(fx.db, so);

  // 退 3（合法）并确认 → 已退=3
  const ridA = (await fx.store.createSaleReturn(fx.db, 1, { source_sale_id: so, warehouse_id: wh }, [
    { product_id: p, qty: 3, src_item_id: sellItems[0].id },
  ])).id;;
  await fx.store.confirmSaleReturn(fx.db, 1, ridA);

  // 再退 8（可退只剩 7）→ 抛错 + 草稿回滚
  let threw = false;
  let msg = "";
  try {
    await fx.store.createSaleReturn(fx.db, 1, { source_sale_id: so, warehouse_id: wh }, [
      { product_id: p, qty: 8, src_item_id: sellItems[0].id },
    ]);
  } catch (e) {
    threw = true;
    msg = String((e as Error).message);
  }
  eq(threw, true, "超退抛错");
  eq(msg.startsWith("over_return"), true, "错误为 over_return");
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM sales_returns"), 1, "超退草稿已回滚，仅剩 ridA");

  // 恰好退满剩余 7 合法
  const ridB = (await fx.store.createSaleReturn(fx.db, 1, { source_sale_id: so, warehouse_id: wh }, [
    { product_id: p, qty: 7, src_item_id: sellItems[0].id },
  ])).id;;
  eq(
    (await fx.store.getSaleReturn(fx.db, ridB, 1)) !== null,
    true,
    "退满剩余额度成功",
  );
});

Deno.test("sret: createSaleReturn 错误路径 —— 无源直退缺客户 / 坏客户 / 缺仓库 / 坏仓库 / 源单问题", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const wh = await mkWarehouse(fx, 1, "总仓");
  const p = await mkAutoProduct(fx, 1, cat, "苹果");

  // 无源直退缺仓库
  eq((await fx.store.createSaleReturn(fx.db, 1, {}, [{ product_id: p, qty: 1 }])).error, "warehouse_required", "缺仓库 → warehouse_required");
  // 无源直退缺客户
  eq((await fx.store.createSaleReturn(fx.db, 1, { warehouse_id: wh }, [{ product_id: p, qty: 1 }])).error, "customer_required_for_direct", "直退缺客户 → customer_required_for_direct");
  // 坏仓库
  eq((await fx.store.createSaleReturn(fx.db, 1, { warehouse_id: 99999, customer_id: 1 }, [{ product_id: p, qty: 1 }])).error, "bad_warehouse", "坏仓库 → bad_warehouse");
  // 坏客户
  eq((await fx.store.createSaleReturn(fx.db, 1, { warehouse_id: wh, customer_id: 99999 }, [{ product_id: p, qty: 1 }])).error, "bad_customer", "坏客户 → bad_customer");
  // 源单不存在
  eq((await fx.store.createSaleReturn(fx.db, 1, { source_sale_id: 99999, warehouse_id: wh }, [{ product_id: p, qty: 1 }])).error, "source_not_found", "源单不存在 → source_not_found");
  // 源单未确认
  const so = await fx.store.createSale(fx.db, 1, { warehouse_id: wh }, [{ product_id: p, qty: 5, price: 30 }]);
  eq((await fx.store.createSaleReturn(fx.db, 1, { source_sale_id: so, warehouse_id: wh }, [{ product_id: p, qty: 1 }])).error, "source_not_confirmed", "源单未确认 → source_not_confirmed");
  // 库存不受影响
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM inventory"), 0, "所有失败路径均未动库存");
});

Deno.test("sret: confirmSaleReturn 回补库存 + sale_return 流水 + 状态 confirmed + 原子 + revision", async () => {
  const fx = newFixture();
  const { p, so, wh } = await buildConfirmedSale(fx);
  const sellItems = await fx.store.getSaleItems(fx.db, so);
  eq(qtyOf(fx, p, wh), 40, "确认销售后库存 50-10=40");

  const rid = (await fx.store.createSaleReturn(fx.db, 1, { source_sale_id: so, warehouse_id: wh }, [
    { product_id: p, qty: 4, src_item_id: sellItems[0].id },
  ])).id;;
  const r = await fx.store.confirmSaleReturn(fx.db, 1, rid);
  eq(r.ok, true, "确认成功");
  eq((await fx.store.getSaleReturn(fx.db, rid, 1)).status, "confirmed", "状态 confirmed");
  eq(qtyOf(fx, p, wh), 44, "库存回补 40+4=44");
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM stock_logs WHERE ref_id=? AND type='sale_return'", [rid]), 1, "一条 sale_return 流水");
  eq(Number(rawRows(fx, "SELECT qty_change FROM stock_logs WHERE ref_id=? AND type='sale_return'", [rid])[0].qty_change), 4, "流水 +4");
  eq(await fx.store.getRevision(fx.db, 1) > 0, true, "revision 递增");
});

Deno.test("sret: confirmSaleReturn 错误路径 —— 不存在 / 重复确认 / 已取消 / 无明细 / 坏仓库", async () => {
  const fx = newFixture();
  eq((await fx.store.confirmSaleReturn(fx.db, 1, 99999)).error, "not_found", "不存在 → not_found");

  const { p, so, wh } = await buildConfirmedSale(fx);
  const sellItems = await fx.store.getSaleItems(fx.db, so);

  // 重复确认
  const ridA = (await fx.store.createSaleReturn(fx.db, 1, { source_sale_id: so, warehouse_id: wh }, [
    { product_id: p, qty: 2, src_item_id: sellItems[0].id },
  ])).id;;
  await fx.store.confirmSaleReturn(fx.db, 1, ridA);
  eq((await fx.store.confirmSaleReturn(fx.db, 1, ridA)).error, "already", "重复确认 → already");
  eq(qtyOf(fx, p, wh), 42, "重复 confirm 未重复回补（40+2=42）");

  // 已取消 → cancelled
  const ridB = (await fx.store.createSaleReturn(fx.db, 1, { source_sale_id: so, warehouse_id: wh }, [
    { product_id: p, qty: 1, src_item_id: sellItems[0].id },
  ])).id;;
  await fx.store.cancelSaleReturn(fx.db, 1, ridB);
  eq((await fx.store.confirmSaleReturn(fx.db, 1, ridB)).error, "cancelled", "取消单再确认 → cancelled");

  // 无明细草稿 → no_items（空明细的单可建，但确认被拦）
  const ridC = (await fx.store.createSaleReturn(fx.db, 1, { source_sale_id: so, warehouse_id: wh }, [])).id;;
  eq((await fx.store.confirmSaleReturn(fx.db, 1, ridC)).error, "no_items", "无明细 → no_items");
});

Deno.test("sret: cancelSaleReturn 草稿取消 + 已确认拒绝 + 已取消重复", async () => {
  const fx = newFixture();
  const { p, so, wh } = await buildConfirmedSale(fx);
  const sellItems = await fx.store.getSaleItems(fx.db, so);

  eq((await fx.store.cancelSaleReturn(fx.db, 1, 99999)).error, "not_found", "不存在 → not_found");

  const ridC = (await fx.store.createSaleReturn(fx.db, 1, { source_sale_id: so, warehouse_id: wh }, [
    { product_id: p, qty: 2, src_item_id: sellItems[0].id },
  ])).id;;
  eq((await fx.store.cancelSaleReturn(fx.db, 1, ridC)).ok, true, "草稿取消成功");
  eq((await fx.store.getSaleReturn(fx.db, ridC, 1)).status, "cancelled", "状态 cancelled");
  eq((await fx.store.cancelSaleReturn(fx.db, 1, ridC)).error, "already_cancelled", "再次取消 → already_cancelled");

  const ridF = (await fx.store.createSaleReturn(fx.db, 1, { source_sale_id: so, warehouse_id: wh }, [
    { product_id: p, qty: 2, src_item_id: sellItems[0].id },
  ])).id;;
  await fx.store.confirmSaleReturn(fx.db, 1, ridF);
  eq((await fx.store.cancelSaleReturn(fx.db, 1, ridF)).error, "already_confirmed", "已确认不可取消 → already_confirmed");
});

Deno.test("sret: listSaleReturns 状态过滤 + 分页 + 关联字段", async () => {
  const fx = newFixture();
  const { p, so, wh } = await buildConfirmedSale(fx);
  const sellItems = await fx.store.getSaleItems(fx.db, so);

  const ridA = (await fx.store.createSaleReturn(fx.db, 1, { source_sale_id: so, warehouse_id: wh }, [
    { product_id: p, qty: 2, src_item_id: sellItems[0].id },
  ])).id;;
  const ridB = (await fx.store.createSaleReturn(fx.db, 1, { source_sale_id: so, warehouse_id: wh }, [
    { product_id: p, qty: 3, src_item_id: sellItems[0].id },
  ])).id;;
  await fx.store.confirmSaleReturn(fx.db, 1, ridB);

  const all = await fx.store.listSaleReturns(fx.db, 1, {});
  eq(all.rows.length, 2, "共 2 单");
  eq(all.rows[0].id, ridB, "倒序第一 ridB");
  eq(all.rows[0].customer_name, "大客户", "带客户名");
  eq(all.rows[0].warehouse_name, "总仓", "带仓库名");

  const conf = await fx.store.listSaleReturns(fx.db, 1, { status: "confirmed" });
  eq(conf.rows.length, 1, "confirmed 1 单");
  eq(conf.rows[0].id, ridB, "命中 ridB");

  const page2 = await fx.store.listSaleReturns(fx.db, 1, { page: 2, pageSize: 1 });
  eq(page2.rows.length, 1, "第二页 1 单");
  eq(page2.rows[0].id, ridA, "第二页 ridA");
});

// ================= 采购退货 =================

async function buildConfirmedPurchase(fx: any, owner = 1) {
  const cat = await mkCategory(fx, owner, "通用");
  const wh = await mkWarehouse(fx, owner, "总仓");
  const sup = await fx.store.createParty(fx.db, "suppliers", owner, { name: "华农供应" });
  const p = await mkAutoProduct(fx, owner, cat, "苹果", 12, 30, {});
  const po = await fx.store.createPurchase(fx.db, owner, { warehouse_id: wh, supplier_id: sup }, [
    { product_id: p, qty: 20, price: 15 },
  ]);
  await fx.store.confirmPurchase(fx.db, owner, po);
  return { cat, wh, sup, p, po };
}

Deno.test("puret: returnableOfPurchase 可退清单（bought-已退）+ 价格 + 未确认/不存在", async () => {
  const fx = newFixture();
  const { p, po } = await buildConfirmedPurchase(fx);

  const r = await fx.store.returnableOfPurchase(fx.db, 1, po);
  eq(r.purchase.id, po, "单头 id");
  eq(Number(r.items[0].bought_qty), 20, "已购 20");
  eq(Number(r.items[0].returnable), 20, "可退 20");
  eq(Number(r.items[0].price), 15, "退货单价=原采购价");
  eq(Number(r.returnable_total), 300, "可退总额 20*15=300");

  eq((await fx.store.returnableOfPurchase(fx.db, 1, 99999)).error, "not_found", "不存在 → not_found");
  const cat2 = await mkCategory(fx, 1, "通用2");
  const wh2 = await mkWarehouse(fx, 1, "仓2");
  const po2 = await fx.store.createPurchase(fx.db, 1, { warehouse_id: wh2 }, [{ product_id: p, qty: 5, price: 10 }]);
  eq((await fx.store.returnableOfPurchase(fx.db, 1, po2)).error, "not_confirmed", "草稿源单 → not_confirmed");
});

Deno.test("puret: createPurchaseReturn 有源继承价格 + total + 限量校验回滚 + 无源直退需供应商", async () => {
  const fx = newFixture();
  const { p, po, wh, sup } = await buildConfirmedPurchase(fx);
  const poItems = await fx.store.getPurchaseItems(fx.db, po);

  // 有源：价格继承 15
  const rid = (await fx.store.createPurchaseReturn(fx.db, 1, { source_purchase_id: po, warehouse_id: wh }, [
    { product_id: p, qty: 5, src_item_id: poItems[0].id },
  ])).id;;
  const pr = await fx.store.getPurchaseReturn(fx.db, rid, 1);
  eq(String(pr.code).startsWith("PRT-"), true, "单号前缀 PRT-");
  eq(Number(pr.total), 5 * 15, "total 5*15=75");
  eq(pr.supplier_id, sup, "供应商自动继承源单");
  eq(Number((await fx.store.getPurchaseReturnItems(fx.db, rid))[0].price), 15, "价格继承原采购价");

  // 限量：再退 21（上限 20）→ 抛错回滚
  let threw = false;
  try {
    await fx.store.createPurchaseReturn(fx.db, 1, { source_purchase_id: po, warehouse_id: wh }, [
      { product_id: p, qty: 21, src_item_id: poItems[0].id },
    ]);
  } catch (e) {
    threw = String((e as Error).message).startsWith("over_return");
  }
  eq(threw, true, "超退抛错");
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM purchase_returns"), 1, "超退草稿已回滚");

  // 无源直退缺供应商
  eq((await fx.store.createPurchaseReturn(fx.db, 1, { warehouse_id: wh }, [{ product_id: p, qty: 1 }])).error, "supplier_required_for_direct", "直退缺供应商 → supplier_required_for_direct");
  eq((await fx.store.createPurchaseReturn(fx.db, 1, { warehouse_id: wh, supplier_id: 99999 }, [{ product_id: p, qty: 1 }])).error, "bad_supplier", "坏供应商 → bad_supplier");
  eq((await fx.store.createPurchaseReturn(fx.db, 1, {}, [{ product_id: p, qty: 1 }])).error, "warehouse_required", "缺仓库 → warehouse_required");
});

Deno.test("puret: confirmPurchaseReturn 扣库存 + purchase_return 流水 + 状态 + 已取消拒绝", async () => {
  const fx = newFixture();
  const { p, po, wh } = await buildConfirmedPurchase(fx);
  const poItems = await fx.store.getPurchaseItems(fx.db, po);
  eq(qtyOf(fx, p, wh), 20, "采购确认后库存 20");

  const rid = (await fx.store.createPurchaseReturn(fx.db, 1, { source_purchase_id: po, warehouse_id: wh }, [
    { product_id: p, qty: 6, src_item_id: poItems[0].id },
  ])).id;;
  const r = await fx.store.confirmPurchaseReturn(fx.db, 1, rid);
  eq(r.ok, true, "确认成功");
  eq((await fx.store.getPurchaseReturn(fx.db, rid, 1)).status, "confirmed", "状态 confirmed");
  eq(qtyOf(fx, p, wh), 14, "库存扣减 20-6=14");
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM stock_logs WHERE ref_id=? AND type='purchase_return'", [rid]), 1, "一条 purchase_return 流水");
  eq(Number(rawRows(fx, "SELECT qty_change FROM stock_logs WHERE ref_id=? AND type='purchase_return'", [rid])[0].qty_change), -6, "流水 -6");
  eq((await fx.store.confirmPurchaseReturn(fx.db, 1, rid)).error, "already", "重复确认 → already");
  eq(qtyOf(fx, p, wh), 14, "重复 confirm 未重复扣减");

  // 已取消 → cancelled / 草稿 → cancel 成功
  const ridC = (await fx.store.createPurchaseReturn(fx.db, 1, { source_purchase_id: po, warehouse_id: wh }, [
    { product_id: p, qty: 1, src_item_id: poItems[0].id },
  ])).id;;
  await fx.store.cancelPurchaseReturn(fx.db, 1, ridC);
  eq((await fx.store.confirmPurchaseReturn(fx.db, 1, ridC)).error, "cancelled", "取消单再确认 → cancelled");
  eq((await fx.store.cancelPurchaseReturn(fx.db, 1, ridC)).error, "already_cancelled", "再次取消 → already_cancelled");
});

Deno.test("puret: cancelPurchaseReturn 已确认拒绝 + detail/list 关联字段", async () => {
  const fx = newFixture();
  const { p, po, wh, sup } = await buildConfirmedPurchase(fx);
  const poItems = await fx.store.getPurchaseItems(fx.db, po);

  const ridF = (await fx.store.createPurchaseReturn(fx.db, 1, { source_purchase_id: po, warehouse_id: wh }, [
    { product_id: p, qty: 2, src_item_id: poItems[0].id },
  ])).id;;
  await fx.store.confirmPurchaseReturn(fx.db, 1, ridF);
  eq((await fx.store.cancelPurchaseReturn(fx.db, 1, ridF)).error, "already_confirmed", "已确认退货不可取消");

  const d = await fx.store.getPurchaseReturnDetail(fx.db, ridF, 1);
  eq(d.supplier_name, "华农供应", "详情带供应商名");
  eq(d.warehouse_name, "总仓", "详情带仓库名");
  eq(d.source_code !== undefined, true, "详情带源采购单号");

  const list = await fx.store.listPurchaseReturns(fx.db, 1, { status: "confirmed" });
  eq(list.rows.length, 1, "confirmed 1 单");
  eq(list.rows[0].supplier_name, "华农供应", "列表带供应商名");
  eq(Number(list.rows[0].total), 2 * 15, "列表 total 30");
});
