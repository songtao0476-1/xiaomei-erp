// Part1 · 商品模块：listProducts/getProduct/productStockByWarehouse/createProduct/
//   findProductByCode/updateProduct/deleteProduct
// ⚠️ 已知疑点：listProducts lowStock 分支在无 GROUP BY 时追加 HAVING（SQLite 会报
//   "HAVING clause on a non-aggregate query"），此处按正确行为断言
import { newFixture, assert, eq, seedStock, mkAutoProduct, mkCategory, mkWarehouse, rawRows, countRows } from "../helpers/testutil.ts";

Deno.test("product: createProduct 物编强制做 SKU + 默认字段/多币种 convertRatio", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "食品");
  const id = await fx.store.createProduct(fx.db, 1, {
    name: "可乐",
    sku: "SHOULD-IGNORE",
    category_id: cat,
    material_code: "MAT-001",
    unit: "瓶", cost_price: 3, sale_price: 5, safety_stock: 10,
  });
  const row = rawRows(fx, "SELECT * FROM products WHERE id=?", [id])[0];
  eq(row.sku, "MAT-001", "物编已填 → SKU 强制同值（忽略传入 sku）");
  eq(row.material_code, "MAT-001", "material_code 落库");
  eq(row.category_id, cat, "category_id 落库");
  eq(row.unit, "瓶", "unit 落库");
  eq(row.cost_price, 3, "cost_price");
  eq(row.sale_price, 5, "sale_price");
  eq(row.safety_stock, 10, "safety_stock");

  // 无 big_unit → convertRatio=1
  const p = await fx.store.getProduct(fx.db, 1, id);
  eq(p.convertRatio, 1, "无大单位时 convertRatio=1");
  eq(p.total_qty, 0, "默认库存 0");
});

Deno.test("product: multiRatio —— 启用大单位返回换算比", async () => {
  const fx = newFixture();
  const id = await fx.store.createProduct(fx.db, 1, {
    name: "箱装水", sku: "SKU-BOX", big_unit: "箱", big_ratio: 12, sale_price: 120,
  });
  const p = await fx.store.getProduct(fx.db, 1, id);
  eq(p.convertRatio, 12, "big_unit+ratio→12");
  eq(p.big_unit, "箱", "big_unit");
  // ratio<=0 视为 1
  const id2 = await fx.store.createProduct(fx.db, 1, {
    name: "散装水", sku: "SKU-LOOSE", big_unit: "箱", big_ratio: 0,
  });
  eq((await fx.store.getProduct(fx.db, 1, id2)).convertRatio, 1, "ratio<=0→1");
});

Deno.test("product: listProducts 分页/分类过滤/search/排序", async () => {
  const fx = newFixture();
  const c1 = await mkCategory(fx, 1, "电子");
  const c2 = await mkCategory(fx, 1, "日用");
  const p1 = await mkAutoProduct(fx, 1, c1, "手机", 100, 200);
  await mkAutoProduct(fx, 1, c2, "毛巾", 5, 10);
  const p3 = await mkAutoProduct(fx, 1, c1, "耳机", 20, 40);

  // 全部
  const all = await fx.store.listProducts(fx.db, 1, {});
  eq(all.total, 3, "共 3 个商品");
  eq(all.rows.length, 3, "页内 3 条");

  // 分类过滤
  const byCat = await fx.store.listProducts(fx.db, 1, { categoryId: c1 });
  eq(byCat.total, 2, "电子 2 个");

  // 搜索 q
  const q = await fx.store.listProducts(fx.db, 1, { q: "耳" });
  eq(q.total, 1, "搜索'耳'命中 1");
  eq(q.rows[0].name, "耳机", "命中耳机");

  // 分页 pageSize=2 → 2 页
  const pg1 = await fx.store.listProducts(fx.db, 1, { page: 1, pageSize: 2 });
  eq(pg1.rows.length, 2, "第一页 2 条");
  const pg2 = await fx.store.listProducts(fx.db, 1, { page: 2, pageSize: 2 });
  eq(pg2.rows.length, 1, "第二页 1 条");
  eq(pg2.total, 3, "total 恒为 3");
});

Deno.test("product: listProducts 低库存筛选（HAVING 正确性）", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "日杂");
  const wh = await mkWarehouse(fx, 1, "总仓");
  // 低库存商品：safety_stock=10，库存 3
  const lowId = await mkAutoProduct(fx, 1, cat, "低库存款", 1, 2, { safety_stock: 10 });
  // 充足商品：safety_stock=10，库存 100
  const okId = await mkAutoProduct(fx, 1, cat, "充足款", 1, 2, { safety_stock: 10 });
  await seedStock(fx, 1, lowId, wh, 3);
  await seedStock(fx, 1, okId, wh, 100);

  // 不传 lowStock：全部
  eq((await fx.store.listProducts(fx.db, 1, {})).total, 2, "全量 2");
  // 传 lowStock：仅低库存款
  const low = await fx.store.listProducts(fx.db, 1, { lowStock: true });
  eq(low.total, 1, "低库存筛选 1 条");
  eq(low.rows[0].name, "低库存款", "命中低库存商品");
});

Deno.test("product: 仓库过滤（warehouseId）+ total_qty 全仓汇总", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const wh1 = await mkWarehouse(fx, 1, "A仓");
  const wh2 = await mkWarehouse(fx, 1, "B仓");
  const pid = await mkAutoProduct(fx, 1, cat, "跨仓商品");
  await seedStock(fx, 1, pid, wh1, 5);
  await seedStock(fx, 1, pid, wh2, 15);
  // total_qty = 20（全仓）
  const p = await fx.store.getProduct(fx.db, 1, pid);
  eq(p.total_qty, 20, "total_qty 跨仓汇总 20");
  // 仓库过滤：只查A仓商品（有库存即命中）
  const inWh1 = await fx.store.listProducts(fx.db, 1, { warehouseId: wh1 });
  eq(inWh1.total, 1, "A仓过滤命中");
});

Deno.test("product: productStockByWarehouse 按仓库存（左连接含 0 仓）", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const wh1 = await mkWarehouse(fx, 1, "A仓");
  const wh2 = await mkWarehouse(fx, 1, "B仓");
  const pid = await mkAutoProduct(fx, 1, cat, "分仓商品");
  await seedStock(fx, 1, pid, wh1, 8);
  const rows = await fx.store.productStockByWarehouse(fx.db, pid);
  eq(rows.length, 2, "两个仓库均返回");
  eq(rows.find((r: any) => r.warehouse_id === wh1).qty, 8, "A仓 8");
  eq(rows.find((r: any) => r.warehouse_id === wh2).qty, 0, "B仓 0（左连接补零）");
});

Deno.test("product: findProductByCode 优先 barcode 其次 sku/material_code", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const pid = await fx.store.createProduct(fx.db, 1, {
    name: "扫码款", sku: "SKU-CODE", barcode: "6901234567890", sale_price: 9,
  });
  const byBarcode = await fx.store.findProductByCode(fx.db, 1, "6901234567890");
  eq(byBarcode.id, pid, "barcode 命中");
  const bySku = await fx.store.findProductByCode(fx.db, 1, "SKU-CODE");
  eq(bySku.id, pid, "sku 命中");
  eq(await fx.store.findProductByCode(fx.db, 1, "  "), null, "空白 code 返回 null");
  eq(await fx.store.findProductByCode(fx.db, 1, "NOPE"), null, "未命中 null");
});

Deno.test("product: updateProduct 局部更新 + 物编强制 SKU + owner 隔离", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const pid = await fx.store.createProduct(fx.db, 1, { name: "旧名", sku: "S1", sale_price: 5 });
  // 仅更新名称
  await fx.store.updateProduct(fx.db, 1, pid, { name: "新名" });
  let p = await fx.store.getProduct(fx.db, 1, pid);
  eq(p.name, "新名", "名称更新");
  eq(p.sku, "S1", "sku 未变");
  eq(p.sale_price, 5, "sale_price 未变");

  // 带物编 → sku 强制覆盖
  await fx.store.updateProduct(fx.db, 1, pid, { material_code: "MAT-9" });
  p = await fx.store.getProduct(fx.db, 1, pid);
  eq(p.sku, "MAT-9", "编辑带物编→sku 同值");
  eq(p.material_code, "MAT-9", "物编落库");

  // owner 隔离：自动创一个只读断言（update 他人无副作用）
  await fx.store.createProduct(fx.db, 2, { name: "他人", sku: "S2" });
  await fx.store.updateProduct(fx.db, 2, pid, { name: "篡改" }); // pid 属 owner=1 → 0 行
  eq((await fx.store.getProduct(fx.db, 1, pid)).name, "新名", "他人 update 被 owner 拦截，名称未变");
});

Deno.test("product: deleteProduct —— 未被引用可删 + 清理库存/价目/流水；被销售明细引用返回 in_use", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const wh = await mkWarehouse(fx, 1, "总仓");
  const pid = await mkAutoProduct(fx, 1, cat, "可删商品");
  await seedStock(fx, 1, pid, wh, 5);
  await fx.store.setProductTierPrices(fx.db, 1, pid, [{ tier_id: 0, price: 3 }]); // no-op 应自动剔除
  // 直接插入一条档价记录用于验证清理
  fx.db.prepare("INSERT INTO product_prices(owner,product_id,tier_id,price) VALUES(?,?,?,?)")
    .bind(1, pid, 1, 9).run();
  const r1 = await fx.store.deleteProduct(fx.db, 1, pid);
  eq(r1.ok, true, "未引用删除 ok");
  eq((await fx.store.getProduct(fx.db, 1, pid)), null, "商品已删");
  eq(countRows(fx, "SELECT COUNT(*) c FROM inventory WHERE product_id=?", [pid]), 0, "库存已清");
  eq(countRows(fx, "SELECT COUNT(*) c FROM product_prices WHERE product_id=?", [pid]), 0, "档价已清");
  eq(countRows(fx, "SELECT COUNT(*) c FROM stock_logs WHERE product_id=?", [pid]), 0, "流水已清");

  // ---- 被销售引用（历史台账）→ in_use ----
  const pid2 = await mkAutoProduct(fx, 1, cat, "被引用商品");
  const cus = await fx.store.createParty(fx.db, "customers", 1, { name: "客户A" });
  const saleId = await fx.store.createSale(fx.db, 1, { customer_id: cus, warehouse_id: wh }, [
    { product_id: pid2, qty: 2, price: 10 },
  ]);
  await fx.store.confirmSale(fx.db, 1, saleId);
  const r2 = await fx.store.deleteProduct(fx.db, 1, pid2);
  eq(r2.error, "in_use", "被销售明细引用 → in_use");
  assert(await fx.store.getProduct(fx.db, 1, pid2), "商品应保留未删");
  // 但库存/价目/流水应仍被清理（deleteProduct 先清后判）
  eq(countRows(fx, "SELECT COUNT(*) c FROM inventory WHERE product_id=?", [pid2]), 0, "库存已清(引用场景)");
});

Deno.test("product: owner 隔离 —— listProducts/getProduct 互不可见", async () => {
  const fx = newFixture();
  const cat1 = await mkCategory(fx, 1, "甲");
  const cat2 = await mkCategory(fx, 2, "乙");
  await mkAutoProduct(fx, 1, cat1, "甲的货");
  await mkAutoProduct(fx, 2, cat2, "乙的货");
  eq((await fx.store.listProducts(fx.db, 1, {})).total, 1, "owner=1 只见 1 个");
  eq((await fx.store.listProducts(fx.db, 2, {})).total, 1, "owner=2 只见 1 个");
  eq((await fx.store.listProducts(fx.db, 1, { q: "乙的货" })).total, 0, "搜索跨账套不命中");
});
