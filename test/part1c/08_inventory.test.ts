// Part1c · 库存模块：listInventory / adjustInventory
// 覆盖：按仓库 / 低库存 / 搜索 / 分页 / total_qty 合计；正负调整、stock_logs、revision、负库存边界；owner 隔离。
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

Deno.test("inv: listInventory 默认列出全部商品并合计多仓 total_qty", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const w1 = await mkWarehouse(fx, 1, "总仓");
  const w2 = await mkWarehouse(fx, 1, "分仓");
  const p = await mkAutoProduct(fx, 1, cat, "苹果");
  await seedStock(fx, 1, p, w1, 10);
  await seedStock(fx, 1, p, w2, 7);

  const r = await fx.store.listInventory(fx.db, 1, {});
  eq(r.rows.length, 1, "只有 1 个商品");
  eq(r.rows[0].id, p, "商品 id 正确");
  eq(Number(r.rows[0].total_qty), 17, "total_qty 跨仓合计 10+7=17");
  eq(Number(r.rows[0].safety_stock), 5, "带出 safety_stock");
  eq(r.page, 1, "默认第 1 页");
  eq(r.pageSize, 50, "默认 pageSize 50");
});

Deno.test("inv: listInventory 按仓库过滤（只含该仓有库存行的商品）", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const w1 = await mkWarehouse(fx, 1, "总仓");
  const w2 = await mkWarehouse(fx, 1, "分仓");
  const pA = await mkAutoProduct(fx, 1, cat, "仅总仓");
  const pB = await mkAutoProduct(fx, 1, cat, "仅分仓");
  await seedStock(fx, 1, pA, w1, 3);
  await seedStock(fx, 1, pB, w2, 9);

  const r = await fx.store.listInventory(fx.db, 1, { warehouseId: w1 });
  eq(r.rows.length, 1, "仓1 过滤只含 pA");
  eq(r.rows[0].id, pA, "命中 pA");
});

Deno.test("inv: listInventory 低库存过滤（总库存 <= safety_stock）", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const w = await mkWarehouse(fx, 1, "总仓");
  const pHi = await mkAutoProduct(fx, 1, cat, "充足", 10, 20, { safety_stock: 5 });
  const pLo = await mkAutoProduct(fx, 1, cat, "短缺", 10, 20, { safety_stock: 5 });
  await seedStock(fx, 1, pHi, w, 100);
  await seedStock(fx, 1, pLo, w, 3);

  const r = await fx.store.listInventory(fx.db, 1, { lowStock: true });
  eq(r.rows.length, 1, "低库存只返回 pLo");
  eq(r.rows[0].id, pLo, "命中 pLo");
  eq(Number(r.rows[0].total_qty), 3, "total_qty=3 ≤ 安全线 5");
});

Deno.test("inv: listInventory 搜索 name / sku 模糊匹配", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const p1 = await fx.store.createProduct(fx.db, 1, {
    name: "红富士苹果", category_id: cat, sku: "SKU-APPLE", unit: "斤", cost_price: 5, sale_price: 9,
  });
  const p2 = await fx.store.createProduct(fx.db, 1, {
    name: "陕西梨", category_id: cat, sku: "SKU-PEAR", unit: "斤", cost_price: 3, sale_price: 6,
  });

  let r = await fx.store.listInventory(fx.db, 1, { q: "苹果" });
  eq(r.rows.length, 1, "按 name 搜索命中 p1");
  eq(r.rows[0].id, p1, "name 命中苹果");
  r = await fx.store.listInventory(fx.db, 1, { q: "appl" });
  eq(r.rows.length, 1, "按 sku 片段搜索命中 p1");
  eq(r.rows[0].id, p1, "sku 命中 SKU-APPLE");
});

Deno.test("inv: listInventory 分页生效（page/pageSize）", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const names = ["丙", "甲", "乙"];
  for (const n of names) await mkAutoProduct(fx, 1, cat, n);
  // ORDER BY p.name：按 UTF-8 字节序为 丙 / 乙 / 甲
  const p1 = await fx.store.listInventory(fx.db, 1, { page: 1, pageSize: 2 });
  eq(p1.rows.length, 2, "第一页 2 条");
  eq(p1.rows[0].name, "丙", "按 name 升序第一是丙");
  const p2 = await fx.store.listInventory(fx.db, 1, { page: 2, pageSize: 2 });
  eq(p2.rows.length, 1, "第二页 1 条");
  eq(p2.rows[0].name, "甲", "第二页是甲");
  eq(p1.rows[0].name !== p2.rows[0].name, true, "两页商品不重复");
  const all = await fx.store.listInventory(fx.db, 1, {});
  eq(all.rows.length, 3, "不分页全量 3 条");
});

Deno.test("inv: adjustInventory 正调整 upsert 库存 + 写 stock_logs + revision bump", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const w = await mkWarehouse(fx, 1, "总仓");
  const p = await mkAutoProduct(fx, 1, cat, "苹果");
  // revision 相对递增（建分类/仓库/商品各 bump 一次，故记录基准再对比）
  const base = await fx.store.getRevision(fx.db, 1);
  await fx.store.adjustInventory(fx.db, 1, p, w, 5, "期初");
  eq(await fx.store.getRevision(fx.db, 1), base + 1, "一次 adjust 后 revision 递增 1");
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM inventory WHERE owner=1 AND product_id=? AND warehouse_id=?", [p, w]), 1, "库存行 1 条");
  eq(Number(rawRows(fx, "SELECT qty FROM inventory WHERE product_id=?", [p])[0].qty), 5, "qty=5");

  // 再次调整叠加
  await fx.store.adjustInventory(fx.db, 1, p, w, 3, "补货");
  eq(await fx.store.getRevision(fx.db, 1), base + 2, "两次 adjust 后 revision 递增 2");
  eq(Number(rawRows(fx, "SELECT qty FROM inventory WHERE product_id=?", [p])[0].qty), 8, "qty 叠加 5+3=8");
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM inventory WHERE product_id=?", [p]), 1, "仍 1 行（upsert 不新增）");

  // stock_logs 两条，type=adjust
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM stock_logs WHERE product_id=? AND type='adjust'", [p]), 2, "两条 adjust 日志");
  const log = rawRows(fx, "SELECT type, qty_change, ref_id, owner FROM stock_logs WHERE product_id=? ORDER BY id DESC", [p])[0];
  eq(log.owner, 1, "日志带 owner");
  eq(Number(log.qty_change), 3, "第二条 +3");
  eq(Number(log.ref_id), 0, "adjust 的 ref_id=0");
});

Deno.test("inv: adjustInventory 负调整减少库存 + 负库存边界（允许为负，观察行为）", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const w = await mkWarehouse(fx, 1, "总仓");
  const p = await mkAutoProduct(fx, 1, cat, "苹果");
  await seedStock(fx, 1, p, w, 5);

  await fx.store.adjustInventory(fx.db, 1, p, w, -2, "盘亏");
  eq(Number(rawRows(fx, "SELECT qty FROM inventory WHERE product_id=?", [p])[0].qty), 3, "5-2=3");

  // 减超当前库存 → 允许变负（当前实现无下限校验，记录观察项）
  await fx.store.adjustInventory(fx.db, 1, p, w, -10, "越界");
  eq(Number(rawRows(fx, "SELECT qty FROM inventory WHERE product_id=?", [p])[0].qty), -7, "3-10=-7（负库存，无拦截）");
});

Deno.test("inv: owner 隔离 —— listInventory 与库存调整互不可见", async () => {
  const fx = newFixture();
  const cat1 = await mkCategory(fx, 1, "甲");
  const cat2 = await mkCategory(fx, 2, "乙");
  const w1 = await mkWarehouse(fx, 1, "甲仓");
  const w2 = await mkWarehouse(fx, 2, "乙仓");
  const pA = await mkAutoProduct(fx, 1, cat1, "甲的货");
  const pB = await mkAutoProduct(fx, 2, cat2, "乙的货");
  await seedStock(fx, 1, pA, w1, 11);
  await seedStock(fx, 2, pB, w2, 22);

  const r1 = await fx.store.listInventory(fx.db, 1, {});
  const r2 = await fx.store.listInventory(fx.db, 2, {});
  eq(r1.rows.length, 1, "owner=1 只见自己商品");
  eq(r1.rows[0].id, pA, "owner=1 看到甲的货");
  eq(r2.rows.length, 1, "owner=2 只见自己商品");
  eq(r2.rows[0].id, pB, "owner=2 看到乙的货");
  eq(countRows(fx, "SELECT COUNT(*) AS c FROM inventory WHERE product_id=?", [pA]), 1, "甲库存仅 owner1 1 行");
});
