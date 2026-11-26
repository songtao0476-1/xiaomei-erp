// Part1d · 交叉/联动 + owner 隔离
// 场景：销售确认后库存精确扣减、退货后库存加回、调拨后两仓守恒、取消单防护、
//       跨模块联动成本/利润、owner 隔离贯穿（销售/调拨/退货三域）。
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

Deno.test("cross2: 采购确认 → 销售确认扣减 → 退货确认回补（库存闭环 + 利润语义锁定）", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const wh = await mkWarehouse(fx, 1, "总仓");
  const cus = await fx.store.createParty(fx.db, "customers", 1, { name: "大客户" });
  const sup = await fx.store.createParty(fx.db, "suppliers", 1, { name: "华农" });
  const p = await mkAutoProduct(fx, 1, cat, "苹果", 10, 20);

  // 采购 30 @ 12 → 成本 12，库存 30
  const po = await fx.store.createPurchase(fx.db, 1, { warehouse_id: wh, supplier_id: sup }, [{ product_id: p, qty: 30, price: 12 }]);
  await fx.store.confirmPurchase(fx.db, 1, po);
  eq(qtyOf(fx, p, wh), 30, "采购后 30");
  eq(Number((await fx.store.getProduct(fx.db, 1, p)).cost_price), 12, "成本 12");

  // 销售 10 @ 25 → 库存 20，利润 (25-12)*10=130
  const so = await fx.store.createSale(fx.db, 1, { warehouse_id: wh, customer_id: cus }, [{ product_id: p, qty: 10, price: 25 }]);
  await fx.store.confirmSale(fx.db, 1, so);
  eq(qtyOf(fx, p, wh), 20, "销售后 20");
  eq(Number((await fx.store.getSale(fx.db, so, 1)).profit), 130, "利润 130");

  // 退货 4 → 库存 24；原销售单 profit 不被改写（历史锁定 130）
  const sellItems = await fx.store.getSaleItems(fx.db, so);
  const rid = (await fx.store.createSaleReturn(fx.db, 1, { source_sale_id: so, warehouse_id: wh }, [
    { product_id: p, qty: 4, src_item_id: sellItems[0].id },
  ])).id;;
  await fx.store.confirmSaleReturn(fx.db, 1, rid);
  eq(qtyOf(fx, p, wh), 24, "退货后 20+4=24");
  eq(Number((await fx.store.getSale(fx.db, so, 1)).profit), 130, "原销售单利润不回写");
  // 退货单 total = 4*25=100（按原售价）
  eq(Number((await fx.store.getSaleReturn(fx.db, rid, 1)).total), 100, "退货单 total 100");

  // 最终流水审计：purchase +30 / sale -10 / sale_return +4
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM stock_logs WHERE type='purchase' AND qty_change=30", []), 1, "采购流水 +30");
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM stock_logs WHERE type='sale' AND qty_change=-10", []), 1, "销售流水 -10");
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM stock_logs WHERE type='sale_return' AND qty_change=4", []), 1, "退货流水 +4");
});

Deno.test("cross2: 调拨守恒 + 取消调拨守恒（取消后再销售消费，回滚仍精确）", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const wA = await mkWarehouse(fx, 1, "总仓");
  const wB = await mkWarehouse(fx, 1, "分仓");
  const p = await mkAutoProduct(fx, 1, cat, "苹果");
  await fx.store.adjustInventory(fx.db, 1, p, wA, 30, "seed");

  // 调拨 10 A→B
  const tid = await fx.store.createTransfer(fx.db, 1, { from_wh: wA, to_wh: wB }, [{ product_id: p, qty: 10 }]);
  await fx.store.confirmTransfer(fx.db, 1, tid);
  eq(qtyOf(fx, p, wA), 20, "A=20");
  eq(qtyOf(fx, p, wB), 10, "B=10");

  // 期间 B 仓又销售 4（在 B 仓扣）
  const cus = await fx.store.createParty(fx.db, "customers", 1, { name: "客户X" });
  const soB = await fx.store.createSale(fx.db, 1, { warehouse_id: wB, customer_id: cus }, [{ product_id: p, qty: 4, price: 30 }]);
  await fx.store.confirmSale(fx.db, 1, soB);
  eq(qtyOf(fx, p, wB), 6, "B 销售后 6");

  // 取消调拨：按净影响回滚 → A 回 20+10=30，B 回 6-10=-4
  await fx.store.cancelTransfer(fx.db, 1, tid);
  eq(qtyOf(fx, p, wA), 30, "A 回滚 30");
  eq(qtyOf(fx, p, wB), -4, "B 回滚到 -4（依净影响还原，体现基于流水的精确回滚）");
  const sumTot = Number(rawRows(fx, "SELECT COALESCE(SUM(qty),0) AS q FROM inventory WHERE product_id=?", [p])[0].q);
  eq(sumTot, 26, "总库存 30-4(销售)=26 守恒");
});

Deno.test("cross2: 已取消销售单再确认 → 拒绝且库存不变（防护）", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const wh = await mkWarehouse(fx, 1, "总仓");
  const p = await mkAutoProduct(fx, 1, cat, "苹果");
  await fx.store.adjustInventory(fx.db, 1, p, wh, 10, "seed");

  const so = await fx.store.createSale(fx.db, 1, { warehouse_id: wh }, [{ product_id: p, qty: 3, price: 20 }]);
  await fx.store.confirmSale(fx.db, 1, so);
  await fx.store.cancelSale(fx.db, 1, so);
  eq(qtyOf(fx, p, wh), 10, "取消后库存 10");
  eq((await fx.store.confirmSale(fx.db, 1, so)).error, "cancelled", "取消单再确认 → cancelled");
  eq(qtyOf(fx, p, wh), 10, "再确认未扣库存");
});

Deno.test("cross2: owner 隔离 —— 销售域（跨 owner 全拦截）", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "甲");
  const wh = await mkWarehouse(fx, 1, "甲仓");
  const p = await mkAutoProduct(fx, 1, cat, "甲的货", 10, 20);
  await fx.store.adjustInventory(fx.db, 1, p, wh, 10, "seed");

  const so = await fx.store.createSale(fx.db, 1, { warehouse_id: wh }, [{ product_id: p, qty: 2, price: 20 }]);
  await fx.store.confirmSale(fx.db, 1, so);

  // owner=2 视角：看不到列表、取不到单、不能确认/取消
  eq((await fx.store.listSales(fx.db, 2, {})).rows.length, 0, "owner=2 列表为空");
  eq(await fx.store.getSale(fx.db, so, 2), null, "owner=2 getSale → null");
  eq((await fx.store.confirmSale(fx.db, 2, so)).error, "not_found", "owner=2 不能确认");
  eq((await fx.store.cancelSale(fx.db, 2, so)).error, "not_found", "owner=2 不能取消");

  // owner=2 自己的销售互不影响
  const cat2 = await mkCategory(fx, 2, "乙");
  const wh2 = await mkWarehouse(fx, 2, "乙仓");
  const p2 = await mkAutoProduct(fx, 2, cat2, "乙的货", 5, 15);
  await fx.store.adjustInventory(fx.db, 2, p2, wh2, 100, "seed");
  const so2 = await fx.store.createSale(fx.db, 2, { warehouse_id: wh2 }, [{ product_id: p2, qty: 5, price: 15 }]);
  await fx.store.confirmSale(fx.db, 2, so2);
  eq(qtyOf(fx, p2, wh2), 95, "乙的库存 100-5=95");
  eq(qtyOf(fx, p, wh), 8, "甲的库存不受 owner=2 影响");
});

Deno.test("cross2: owner 隔离 —— 调拨域（跨 owner 全拦截）", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "甲");
  const wA = await mkWarehouse(fx, 1, "甲仓A");
  const wB = await mkWarehouse(fx, 1, "甲仓B");
  const p = await mkAutoProduct(fx, 1, cat, "甲的货");
  await fx.store.adjustInventory(fx.db, 1, p, wA, 20, "seed");

  const tid = await fx.store.createTransfer(fx.db, 1, { from_wh: wA, to_wh: wB }, [{ product_id: p, qty: 5 }]);
  await fx.store.confirmTransfer(fx.db, 1, tid);

  eq((await fx.store.listTransfers(fx.db, 2, {})).rows.length, 0, "owner=2 列表为空");
  eq(await fx.store.getTransfer(fx.db, tid, 2), null, "owner=2 getTransfer → null");
  eq((await fx.store.confirmTransfer(fx.db, 2, tid)).error, "not_found", "owner=2 不能确认");
  eq((await fx.store.cancelTransfer(fx.db, 2, tid)).error, "not_found", "owner=2 不能取消");
  eq(qtyOf(fx, p, wA), 15, "甲的库存不被 owner=2 动");
  eq(qtyOf(fx, p, wB), 5, "B 仓不变");
});

Deno.test("cross2: owner 隔离 —— 退货域（跨 owner 全拦截）", async () => {
  const fx = newFixture();
  // owner=1 建已确认销售并构造退货
  const cat = await mkCategory(fx, 1, "甲");
  const wh = await mkWarehouse(fx, 1, "甲仓");
  const cus = await fx.store.createParty(fx.db, "customers", 1, { name: "甲客户" });
  const p = await mkAutoProduct(fx, 1, cat, "甲的货", 12, 30);
  await fx.store.adjustInventory(fx.db, 1, p, wh, 50, "seed");
  const so = await fx.store.createSale(fx.db, 1, { warehouse_id: wh, customer_id: cus }, [{ product_id: p, qty: 10, price: 30 }]);
  await fx.store.confirmSale(fx.db, 1, so);
  const sellItems = await fx.store.getSaleItems(fx.db, so);
  const rid = (await fx.store.createSaleReturn(fx.db, 1, { source_sale_id: so, warehouse_id: wh }, [
    { product_id: p, qty: 3, src_item_id: sellItems[0].id },
  ])).id;;

  // owner=2 视角
  eq((await fx.store.returnableOfSale(fx.db, 2, so)).error, "not_found", "owner=2 不可查甲的源单");
  eq((await fx.store.listSaleReturns(fx.db, 2, {})).rows.length, 0, "owner=2 列表为空");
  eq(await fx.store.getSaleReturn(fx.db, rid, 2), null, "owner=2 getSaleReturn → null");
  eq((await fx.store.confirmSaleReturn(fx.db, 2, rid)).error, "not_found", "owner=2 不能确认甲的退货单");
  eq((await fx.store.cancelSaleReturn(fx.db, 2, rid)).error, "not_found", "owner=2 不能取消甲的退货单");

  // owner=2 自己的退货正常
  const cat2 = await mkCategory(fx, 2, "乙");
  const wh2 = await mkWarehouse(fx, 2, "乙仓");
  const cus2 = await fx.store.createParty(fx.db, "customers", 2, { name: "乙客户" });
  const p2 = await mkAutoProduct(fx, 2, cat2, "乙的货", 12, 30);
  await fx.store.adjustInventory(fx.db, 2, p2, wh2, 50, "seed");
  const so2 = await fx.store.createSale(fx.db, 2, { warehouse_id: wh2, customer_id: cus2 }, [{ product_id: p2, qty: 5, price: 30 }]);
  await fx.store.confirmSale(fx.db, 2, so2);
  const sellItems2 = await fx.store.getSaleItems(fx.db, so2);
  const rid2 = (await fx.store.createSaleReturn(fx.db, 2, { source_sale_id: so2, warehouse_id: wh2 }, [
    { product_id: p2, qty: 2, src_item_id: sellItems2[0].id },
  ])).id;;
  await fx.store.confirmSaleReturn(fx.db, 2, rid2);
  eq(qtyOf(fx, p2, wh2), 47, "乙退货回补 45+2=47");
  eq(qtyOf(fx, p, wh), 40, "甲的库存（50-10）不受影响");
});
