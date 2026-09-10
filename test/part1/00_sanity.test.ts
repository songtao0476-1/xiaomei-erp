// 冒烟测试：基建可用性 + 34 表完整性
import { newFixture, assert, eq } from "../helpers/testutil.ts";
import { listTables } from "../helpers/schema.ts";

Deno.test("sanity: 34 tables built from schema.sql + migrations", () => {
  const fx = newFixture();
  const tables = listTables(fx.db);
  const expect = [
    "users", "categories", "products", "warehouses", "inventory",
    "suppliers", "customers", "purchase_orders", "purchase_items",
    "sales_orders", "sales_items", "transfers", "transfer_items",
    "stock_logs", "sync_meta", "sessions", "workspaces", "workspace_members",
    "invite_codes", "invite_redemptions", "payments", "stock_takes",
    "stock_take_items", "shared_docs", "shared_signatures", "shared_events",
    "sales_returns", "sales_return_items", "price_tiers", "product_prices",
    "purchase_returns", "purchase_return_items", "statement_links", "racks",
  ];
  for (const t of expect) {
    assert(tables.includes(t), `缺少表 ${t}，实际=${tables.join(",")}`);
  }
  assert(tables.length === expect.length, `表数量 ${tables.length} != 34（实际 ${tables.join(",")}）`);
});

Deno.test("sanity: store.js importable + new列存在(material_code/model/note/unit)", async () => {
  const fx = newFixture();
  const cols = fx.db.conn.queryEntries("PRAGMA table_info(products)") as { name: string }[];
  const names = cols.map((c) => c.name);
  for (const c of ["material_code", "model", "note", "big_unit", "big_ratio"]) {
    assert(names.includes(c), `products 缺列 ${c}`);
  }
  const siCols = fx.db.conn.queryEntries("PRAGMA table_info(sales_items)") as { name: string }[];
  assert(siCols.map((c) => c.name).includes("unit"), "sales_items 缺 unit 列（002 迁移未生效）");
});

Deno.test("sanity: basic write/read via store API + revision", async () => {
  const fx = newFixture();
  const owner = 1;
  eq(await fx.store.getRevision(fx.db, owner), 0, "初始 revision=0");
  const cid = await fx.store.createCategory(fx.db, owner, "电子", 1);
  eq(await fx.store.getRevision(fx.db, owner), 1, "createCategory 后 revision=1");
  const cats = await fx.store.listCategories(fx.db, owner);
  eq(cats.length, 1, "listCategories 1 条");
  eq(cats[0].id, cid, "分类 id 一致");
  // owner 隔离：owner=2 看不到 owner=1 的分类
  eq((await fx.store.listCategories(fx.db, 2)).length, 0, "owner=2 看不到 owner=1 数据");
});
