// Part1c · 商品模块补齐（04_product.test.ts 之外路径）
// 覆盖：productStockByWarehouse 按仓汇总；updateProduct 改成本/物料编码联动；material_code→SKU 联动；
//       deleteProduct 级联清库存/流水 + in_use 保护；owner 隔离贯穿。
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

Deno.test("prod: productStockByWarehouse 按商品+全部仓库汇总（含零库存仓）", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const w1 = await mkWarehouse(fx, 1, "总仓");
  const w2 = await mkWarehouse(fx, 1, "分仓");
  const w3 = await mkWarehouse(fx, 1, "空仓");
  const p = await mkAutoProduct(fx, 1, cat, "苹果");
  await seedStock(fx, 1, p, w1, 10);
  await seedStock(fx, 1, p, w2, 4);

  const rows = await fx.store.productStockByWarehouse(fx.db, p);
  eq(rows.length, 3, "全部 3 个仓库都列出");
  const byId = new Map(rows.map((r: any) => [Number(r.warehouse_id), Number(r.qty)]));
  eq(byId.get(w1), 10, "总仓 10");
  eq(byId.get(w2), 4, "分仓 4");
  eq(byId.get(w3), 0, "空仓 qty=0");
  eq((rows[0] as any).warehouse_name, "总仓", "带仓库名");
});

Deno.test("prod: productStockByWarehouse 商品不存在 → 空数组", async () => {
  const fx = newFixture();
  const rows = await fx.store.productStockByWarehouse(fx.db, 99999);
  eq(rows.length, 0, "不存在的商品返回空数组，不抛错");
});

Deno.test("prod: updateProduct 改成本/售价/安全线生效 + owner 隔离", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const p = await mkAutoProduct(fx, 1, cat, "苹果", 10, 20);
  await fx.store.updateProduct(fx.db, 1, p, { cost_price: 8, sale_price: 18, safety_stock: 3 });
  const row = await fx.store.getProduct(fx.db, 1, p);
  eq(Number(row.cost_price), 8, "成本 8");
  eq(Number(row.sale_price), 18, "售价 18");
  eq(Number(row.safety_stock), 3, "安全线 3");

  // owner=2 改 owner=1 的商品 → 0 行，不改动
  await fx.store.updateProduct(fx.db, 2, p, { sale_price: 999 });
  const after = await fx.store.getProduct(fx.db, 1, p);
  eq(Number(after.sale_price), 18, "owner=2 改不到 owner=1 的商品");
});

Deno.test("prod: updateProduct 编辑时带非空 material_code → sku 强制同值；仅改 sku 则正常更新", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const p = await mkAutoProduct(fx, 1, cat, "苹果");
  // 改 material_code → sku 联动
  await fx.store.updateProduct(fx.db, 1, p, { material_code: "WL-001" });
  let row = await fx.store.getProduct(fx.db, 1, p);
  eq(row.material_code, "WL-001", "物料编码已更新");
  eq(row.sku, "WL-001", "SKU 被强制同步为物料编码");

  // 单独改 sku（不带 material_code）→ 按传入 sku 更新
  await fx.store.updateProduct(fx.db, 1, p, { sku: "SKU-NEW" });
  row = await fx.store.getProduct(fx.db, 1, p);
  eq(row.sku, "SKU-NEW", "仅改 sku 保持 SKU-NEW");
  eq(row.material_code, "WL-001", "物料编码不受影响");
});

Deno.test("prod: updateProduct 空 data → 直接返回不报错、不改数据", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const p = await mkAutoProduct(fx, 1, cat, "苹果");
  const ret = await fx.store.updateProduct(fx.db, 1, p, {});
  eq(ret, undefined, "空 data 返回 undefined");
  const row = await fx.store.getProduct(fx.db, 1, p);
  eq(row.name, "苹果", "数据未被改动");
});

Deno.test("prod: createProduct material_code 已填 → SKU 强制同值；未填用传入 sku", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const p1 = await fx.store.createProduct(fx.db, 1, {
    name: "带物料编码", category_id: cat, sku: "SKU-X", unit: "个", material_code: "MC-9",
  });
  eq((await fx.store.getProduct(fx.db, 1, p1)).sku, "MC-9", "物料编码覆盖传入 sku");
  const p2 = await fx.store.createProduct(fx.db, 1, {
    name: "无物料编码", category_id: cat, sku: "SKU-Y", unit: "个",
  });
  eq((await fx.store.getProduct(fx.db, 1, p2)).sku, "SKU-Y", "无物料编码用传入 sku");
});

Deno.test("prod: deleteProduct 无引用 → 物理删除 + 级联清库存/流水/档价 + revision", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const w = await mkWarehouse(fx, 1, "总仓");
  const p = await mkAutoProduct(fx, 1, cat, "临期品");
  await seedStock(fx, 1, p, w, 7);
  await fx.store.adjustInventory(fx.db, 1, p, w, 3, "补"); // 额外流水
  // 挂一个档价
  const t = await fx.store.createPriceTier(fx.db, 1, "代理");
  await fx.store.setProductTierPrices(fx.db, 1, p, [{ tier_id: t.id, price: 15 }]);
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM product_prices WHERE product_id=?", [p]), 1, "删前有档价");

  const ret = await fx.store.deleteProduct(fx.db, 1, p);
  eq(ret.ok, true, "删除成功");
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM products WHERE id=?", [p]), 0, "商品已删");
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM inventory WHERE product_id=?", [p]), 0, "库存已清");
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM stock_logs WHERE product_id=?", [p]), 0, "库存流水已清");
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM product_prices WHERE product_id=?", [p]), 0, "档价已清");
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM products WHERE id=? AND owner=1", [p]), 0, "owner=1 侧无残留");
});

Deno.test("prod: deleteProduct 已被销售明细引用 → in_use，不物理删除（保护历史台账）", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const w = await mkWarehouse(fx, 1, "总仓");
  const p = await mkAutoProduct(fx, 1, cat, "有历史的货");
  await seedStock(fx, 1, p, w, 50);
  // 建一张销售草稿单引用该商品
  const sid = await fx.store.createSale(fx.db, 1, { warehouse_id: w }, [{ product_id: p, qty: 2, price: 18 }]);

  const ret = await fx.store.deleteProduct(fx.db, 1, p);
  eq(ret.error, "in_use", "被引用 → in_use");
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM products WHERE id=?", [p]), 1, "商品保留");
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM inventory WHERE product_id=?", [p]), 1, "库存保留");
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM sales_items WHERE order_id=?", [sid]), 1, "销售明细仍在");
});
