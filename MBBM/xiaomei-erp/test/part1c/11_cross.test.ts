// Part1c · 交叉/联动 + owner 隔离
// 场景：采购确认后销售/调拨消费该库存；两单同仓库存一致性；取消单再确认的防护；recomputeAllCosts 全量成本重算；owner 隔离贯穿。
import {
  newFixture,
  eq,
  countRows,
  rawRows,
  mkCategory,
  mkWarehouse,
  mkAutoProduct,
  seedStock,
} from "../helpers/testutil.ts";

Deno.test("cross: 采购确认 → 销售确认消费库存（net 与成本正确）", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const wh = await mkWarehouse(fx, 1, "总仓");
  const cus = await fx.store.createParty(fx.db, "customers", 1, { name: "大客户" });
  const p = await mkAutoProduct(fx, 1, cat, "苹果", 10, 20);

  // 采购 10 @ 15
  const po = await fx.store.createPurchase(fx.db, 1, { warehouse_id: wh }, [{ product_id: p, qty: 10, price: 15 }]);
  await fx.store.confirmPurchase(fx.db, 1, po);
  eq(Number(rawRows(fx, "SELECT qty FROM inventory WHERE product_id=?", [p])[0].qty), 10, "采购后 10");
  eq(Number((await fx.store.getProduct(fx.db, 1, p)).cost_price), 15, "成本升至 15");

  // 销售 2 @ 30
  const so = await fx.store.createSale(fx.db, 1, { warehouse_id: wh, customer_id: cus }, [{ product_id: p, qty: 2, price: 30 }]);
  eq((await fx.store.confirmSale(fx.db, 1, so)).ok, true, "销售确认成功");
  eq(Number(rawRows(fx, "SELECT qty FROM inventory WHERE product_id=?", [p])[0].qty), 8, "10-2=8");
  const sale = await fx.store.getSale(fx.db, so, 1);
  eq(Number(sale.total), 60, "销售总额 2*30=60");
  eq(Number(sale.profit), 30, "毛利 (30-15)*2=30（用确认后成本 15）");
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM stock_logs WHERE ref_id=? AND type='sale'", [so]), 1, "销售流水已写");
});

Deno.test("cross: 采购确认 → 调拨确认（出仓减、入仓加，总库存不变）", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const wA = await mkWarehouse(fx, 1, "总仓");
  const wB = await mkWarehouse(fx, 1, "分仓");
  const p = await mkAutoProduct(fx, 1, cat, "苹果");

  const po = await fx.store.createPurchase(fx.db, 1, { warehouse_id: wA }, [{ product_id: p, qty: 20, price: 8 }]);
  await fx.store.confirmPurchase(fx.db, 1, po);

  const tr = await fx.store.createTransfer(fx.db, 1, { from_wh: wA, to_wh: wB }, [{ product_id: p, qty: 6 }]);
  eq((await fx.store.confirmTransfer(fx.db, 1, tr)).ok, true, "调拨确认成功");

  eq(Number(rawRows(fx, "SELECT qty FROM inventory WHERE product_id=? AND warehouse_id=?", [p, wA])[0].qty), 14, "总仓 20-6=14");
  eq(Number(rawRows(fx, "SELECT qty FROM inventory WHERE product_id=? AND warehouse_id=?", [p, wB])[0].qty), 6, "分仓 0+6=6");
  eq(Number(rawRows(fx, "SELECT COALESCE(SUM(qty),0) AS q FROM inventory WHERE product_id=?", [p])[0].q), 20, "总库存仍 20");
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM stock_logs WHERE ref_id=? AND type IN ('transfer_out','transfer_in')", [tr]), 2, "调拨产生 transfer_out + transfer_in 两条流水");
});

Deno.test("cross: 两笔同商品同仓采购叠加一致（单价不同分别入账）", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const wh = await mkWarehouse(fx, 1, "总仓");
  const p = await mkAutoProduct(fx, 1, cat, "苹果", 0, 30);

  const o1 = await fx.store.createPurchase(fx.db, 1, { warehouse_id: wh }, [{ product_id: p, qty: 5, price: 10 }]);
  const o2 = await fx.store.createPurchase(fx.db, 1, { warehouse_id: wh }, [{ product_id: p, qty: 5, price: 20 }]);
  await fx.store.confirmPurchase(fx.db, 1, o1);
  await fx.store.confirmPurchase(fx.db, 1, o2);

  eq(Number(rawRows(fx, "SELECT qty FROM inventory WHERE product_id=? AND warehouse_id=?", [p, wh])[0].qty), 10, "同仓叠加 5+5=10");
  eq(Number((await fx.store.getProduct(fx.db, 1, p)).cost_price), 15, "加权成本 (5*10+5*20)/10=15");
  // 两张单各自的流水隔离、ref_id 正确
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM stock_logs WHERE ref_id=? AND type='purchase'", [o1]), 1, "o1 一条流水");
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM stock_logs WHERE ref_id=? AND type='purchase'", [o2]), 1, "o2 一条流水");
});

Deno.test("cross: 已取消的采购单再次确认 → 应拒绝并不重复入库（防护验证）", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const wh = await mkWarehouse(fx, 1, "总仓");
  const p = await mkAutoProduct(fx, 1, cat, "苹果");

  const oid = await fx.store.createPurchase(fx.db, 1, { warehouse_id: wh }, [{ product_id: p, qty: 8, price: 5 }]);
  await fx.store.confirmPurchase(fx.db, 1, oid);
  await fx.store.cancelPurchase(fx.db, 1, oid);
  eq(Number(rawRows(fx, "SELECT COALESCE((SELECT qty FROM inventory WHERE product_id=?),0) AS q", [p])[0].q), 0, "取消后库存 0");

  // 已取消单不应被再次确认（预期：返回错误，库存保持 0）
  const ret = await fx.store.confirmPurchase(fx.db, 1, oid);
  eq(Number(rawRows(fx, "SELECT COALESCE((SELECT qty FROM inventory WHERE product_id=?),0) AS q", [p])[0].q), 0, "取消单再确认不得重复入库");
  eq(ret !== undefined && ret.ok === true, false, "取消单再确认应被拒绝，而非 ok");
});

Deno.test("cross: recomputeAllCosts 全量重算（可执行 + updated 计数 + 结果稳定）", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const wh1 = await mkWarehouse(fx, 1, "总仓");
  const p1 = await mkAutoProduct(fx, 1, cat, "苹果", 10, 20);
  const p2 = await mkAutoProduct(fx, 1, cat, "梨", 10, 20);

  // 苹果两笔采购；梨一笔
  const a1 = await fx.store.createPurchase(fx.db, 1, { warehouse_id: wh1 }, [{ product_id: p1, qty: 10, price: 15 }]);
  const a2 = await fx.store.createPurchase(fx.db, 1, { warehouse_id: wh1 }, [{ product_id: p1, qty: 10, price: 20 }]);
  const b1 = await fx.store.createPurchase(fx.db, 1, { warehouse_id: wh1 }, [{ product_id: p2, qty: 4, price: 12 }]);
  await fx.store.confirmPurchase(fx.db, 1, a1);
  await fx.store.confirmPurchase(fx.db, 1, b1);
  eq(Number((await fx.store.getProduct(fx.db, 1, p1)).cost_price), 15, "确认后苹果成本 15");
  eq(Number((await fx.store.getProduct(fx.db, 1, p2)).cost_price), 12, "确认后梨成本 12");

  await fx.store.confirmPurchase(fx.db, 1, a2); // 苹果第二笔后成本 17.5
  const r = await fx.store.recomputeAllCosts(fx.db, 1);
  eq(r.ok, true, "重算成功");
  eq(Number(r.updated), 3, "按已确认采购明细行数重算：苹果2笔 + 梨1笔 = 3");

  // 重算后成本与直接移动加权一致（苹果 17.5 / 梨 12）
  eq(Number((await fx.store.getProduct(fx.db, 1, p1)).cost_price), 17.5, "苹果重算后 17.5");
  eq(Number((await fx.store.getProduct(fx.db, 1, p2)).cost_price), 12, "梨重算后 12");
});

Deno.test("cross: owner 隔离 —— 采购/确认/取消跨 owner 全部被拦截", async () => {
  const fx = newFixture();
  const cat1 = await mkCategory(fx, 1, "甲");
  const w1 = await mkWarehouse(fx, 1, "甲仓");
  const p = await mkAutoProduct(fx, 1, cat1, "甲的货");

  const oid = await fx.store.createPurchase(fx.db, 1, { warehouse_id: w1 }, [{ product_id: p, qty: 7, price: 4 }]);
  await fx.store.confirmPurchase(fx.db, 1, oid);
  eq(Number(rawRows(fx, "SELECT qty FROM inventory WHERE product_id=?", [p])[0].qty), 7, "甲确认后库存 7");

  // owner=2 视角
  eq((await fx.store.listPurchases(fx.db, 2, {})).rows.length, 0, "owner=2 看不到甲的采购单");
  eq((await fx.store.confirmPurchase(fx.db, 2, oid)).error, "not_found", "owner=2 不能确认甲的单");
  eq((await fx.store.cancelPurchase(fx.db, 2, oid)).error, "not_found", "owner=2 不能取消甲的单");
  eq(Number(rawRows(fx, "SELECT qty FROM inventory WHERE product_id=?", [p])[0].qty), 7, "甲的库存不受 owner=2 影响");

  // owner=2 自己的采购互不影响
  const cat2 = await mkCategory(fx, 2, "乙");
  const w2 = await mkWarehouse(fx, 2, "乙仓");
  const p2 = await mkAutoProduct(fx, 2, cat2, "乙的货");
  const o2 = await fx.store.createPurchase(fx.db, 2, { warehouse_id: w2 }, [{ product_id: p2, qty: 3, price: 6 }]);
  await fx.store.confirmPurchase(fx.db, 2, o2);
  eq(Number(rawRows(fx, "SELECT qty FROM inventory WHERE product_id=?", [p2])[0].qty), 3, "乙的库存 3");
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM inventory WHERE product_id=?", [p]), 1, "甲的库存仅 1 行");
});

Deno.test("cross: recomputeAllCosts owner 隔离（不触碰他人商品成本）", async () => {
  const fx = newFixture();
  const cat1 = await mkCategory(fx, 1, "甲");
  const w1 = await mkWarehouse(fx, 1, "甲仓");
  const pA = await mkAutoProduct(fx, 1, cat1, "甲的货", 10, 20);
  const cat2 = await mkCategory(fx, 2, "乙");
  const w2 = await mkWarehouse(fx, 2, "乙仓");
  const pB = await mkAutoProduct(fx, 2, cat2, "乙的货", 99, 200);

  const oA = await fx.store.createPurchase(fx.db, 1, { warehouse_id: w1 }, [{ product_id: pA, qty: 5, price: 12 }]);
  const oB = await fx.store.createPurchase(fx.db, 2, { warehouse_id: w2 }, [{ product_id: pB, qty: 5, price: 30 }]);
  await fx.store.confirmPurchase(fx.db, 1, oA);
  await fx.store.confirmPurchase(fx.db, 2, oB);

  const r = await fx.store.recomputeAllCosts(fx.db, 1);
  eq(r.updated, 1, "owner=1 只重算自己 1 个商品");
  eq(Number((await fx.store.getProduct(fx.db, 1, pA)).cost_price), 12, "甲的商品成本已重算");
  eq(Number((await fx.store.getProduct(fx.db, 2, pB)).cost_price), 30, "乙的商品成本不被影响(保持确认后值)");
});
