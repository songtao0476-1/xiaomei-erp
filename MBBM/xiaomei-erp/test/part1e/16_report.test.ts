// Part1e-a · 报表域（第一批）：reportOverview / reportSalesByDay / reportTopProducts
// 覆盖：真实交易链路造数（采购确认→销售确认）核对数值口径；空库边界不抛错；owner 隔离。
import {
  newFixture,
  eq,
  assert,
  rawRows,
  mkCategory,
  mkWarehouse,
  mkAutoProduct,
  store,
} from "../helpers/testutil.ts";

const O = 1;   // 主账套
const O2 = 2;  // 隔离账套

function upd(fx: any, sql: string, ...params: unknown[]): void {
  fx.db.prepare(sql).bind(...params).run();
}

// 与 SQLite date(ts/1000,'unixepoch','localtime') 完全同口径计算本地日
function dayOf(fx: any, ts: number): string {
  const r = rawRows(fx, `SELECT date(?/1000,'unixepoch','localtime') AS d`, [ts])[0];
  return String(r.d);
}

// 建基础档案：分类/仓库/商品，返回 {cat,wh,p1,p2}
async function setupBase(fx: any, owner: number): Promise<any> {
  const cat = await mkCategory(fx, owner, "通用");
  const wh = await mkWarehouse(fx, owner, "总仓");
  const p1 = await mkAutoProduct(fx, owner, cat, "苹果", 8, 20, { safety_stock: 5 });   // cost 8 / price 20
  const p2 = await mkAutoProduct(fx, owner, cat, "香蕉", 5, 12, { safety_stock: 10 });  // cost 5 / price 12
  return { cat, wh, p1, p2 };
}

async function party(fx: any, owner: number, table: string, name: string): Promise<number> {
  return await store.createParty(fx.db, table, owner, { name });
}

// 采购并确认（items: [{product_id, qty, price}]），返回订单 id
async function purchase(fx: any, owner: number, wh: number, supplierId: number | null, items: any[]): Promise<number> {
  const pid = await store.createPurchase(
    fx.db, owner,
    { warehouse_id: wh, supplier_id: supplierId },
    items.map((it) => ({ product_id: it.product_id, qty: it.qty, price: it.price ?? 10 })),
  );
  await store.confirmPurchase(fx.db, owner, pid);
  return pid;
}

// 先补库存再销售并确认（items: [{product_id, qty, price}]），返回订单 id
// seedStock=true 时自动补足库存（用于无采购场景）；false 依赖既有库存（用于核算库存价值）
async function sale(fx: any, owner: number, wh: number, customerId: number | null, items: any[], opts: any = {}): Promise<number> {
  if (opts.seedStock !== false) {
    for (const it of items) {
      await store.adjustInventory(fx.db, owner, it.product_id, wh, Number(it.qty) * 10, "seed");
    }
  }
  const sid = await store.createSale(
    fx.db, owner,
    { warehouse_id: wh, customer_id: customerId, pay_method: customerId ? "挂账" : "", note: "销售" },
    items.map((it) => ({ product_id: it.product_id, qty: it.qty, price: it.price ?? 20 })),
  );
  await store.confirmSale(fx.db, owner, sid);
  return sid;
}

// ---- 1. 空库边界 ----
Deno.test("report: 空库下报表不抛错且返回默认值", async () => {
  const fx = newFixture();

  const ov = await store.reportOverview(fx.db, O);
  eq(Number(ov.today_sales), 0, "空库 today_sales=0");
  eq(Number(ov.month_sales), 0, "空库 month_sales=0");
  eq(Number(ov.payable), 0, "空库 payable=0");
  eq(Number(ov.receivable), 0, "空库 receivable=0");
  eq(Number(ov.inventory_value), 0, "空库 inventory_value=0");
  eq(Number(ov.low_stock), 0, "空库 low_stock=0");
  eq(Number(ov.products), 0, "空库 products=0");

  eq((await store.reportSalesByDay(fx.db, O)).length, 0, "空库按日销售为空");
  eq((await store.reportTopProducts(fx.db, O)).length, 0, "空库热销榜为空");
});

// ---- 2. reportOverview ----
Deno.test("reportOverview: 聚合口径（销售额/应付/应收/库存价值/低库存/档案数）", async () => {
  const fx = newFixture();
  const { cat, wh, p1, p2 } = await setupBase(fx, O);
  const sup = await party(fx, O, "suppliers", "供应商A");
  const cus = await party(fx, O, "customers", "客户A");

  // 采购 p1 x10 @8 → payable=80，库存 10
  await purchase(fx, O, wh, sup, [{ product_id: p1, qty: 10, price: 8 }]);
  // 销售 p1 x4 @20（有客户，今日）→ today/month=80，应收=80；售出后库存 10-4=6
  await sale(fx, O, wh, cus, [{ product_id: p1, qty: 4, price: 20 }], { seedStock: false });
  // 销售 p1 x2 @20（无客户，今日）→ today/month += 40；应收不变；库存 6-2=4
  await sale(fx, O, wh, null, [{ product_id: p1, qty: 2, price: 20 }], { seedStock: false });

  const ov = await store.reportOverview(fx.db, O);
  eq(Number(ov.products), 2, "products=2");
  eq(Number(ov.categories), 1, "categories=1");
  eq(Number(ov.warehouses), 1, "warehouses=1");
  eq(Number(ov.suppliers), 1, "suppliers=1");
  eq(Number(ov.customers), 1, "customers=1");
  eq(Number(ov.today_sales), 120, "today_sales = 80+40 = 120");
  eq(Number(ov.month_sales), 120, "month_sales = 120");
  eq(Number(ov.payable), 80, "payable = 采购 80");
  eq(Number(ov.receivable), 80, "receivable 仅计带客户销售 = 80");
  eq(Number(ov.inventory_value), 4 * 8 + 0, "inventory_value = p1库存4×8 = 32");
  // 低库存：p1 库存 4<=5（低）；p2 库存 0<=10（低）→ 2
  eq(Number(ov.low_stock), 2, "low_stock = 2（p1、p2 均 ≤ 安全库存）");
});

Deno.test("reportOverview: owner 隔离", async () => {
  const fx = newFixture();
  const { wh, p1 } = await setupBase(fx, O);
  await sale(fx, O, wh, null, [{ product_id: p1, qty: 1, price: 20 }]);

  const base2 = await setupBase(fx, O2);
  await sale(fx, O2, base2.wh, null, [{ product_id: base2.p1, qty: 5, price: 20 }]);

  const ov = await store.reportOverview(fx.db, O);
  eq(Number(ov.today_sales), 20, "O 的今日销售不受 O2 影响 = 20");
  eq(Number(ov.products), 2, "O products=2 不混 O2");
  eq(Number(ov.customers), 0, "O customers=0");
});

// ---- 3. reportSalesByDay ----
Deno.test("reportSalesByDay: 按日聚合 + days 时间窗 + owner 隔离", async () => {
  const fx = newFixture();
  const { wh, p1 } = await setupBase(fx, O);
  const now = Date.now();
  const d3 = now - 3 * 86400000;
  const d20 = now - 20 * 86400000;

  const s1 = await sale(fx, O, wh, null, [{ product_id: p1, qty: 2, price: 20 }]); // 40 → 3 天前
  const s2 = await sale(fx, O, wh, null, [{ product_id: p1, qty: 3, price: 20 }]); // 60 → 20 天前
  const s3 = await sale(fx, O, wh, null, [{ product_id: p1, qty: 4, price: 20 }]); // 80 → 今日
  upd(fx, `UPDATE sales_orders SET created_at=? WHERE id=?`, d3, s1);
  upd(fx, `UPDATE sales_orders SET created_at=? WHERE id=?`, d20, s2);

  const rows = await store.reportSalesByDay(fx.db, O, 14);
  eq(rows.length, 2, "14 天窗口只含今日与 3 天前，不含 20 天前");
  const byDay: Record<string, Record<string, unknown>> = {};
  for (const r of rows) byDay[String(r.day)] = r;
  assert(byDay[dayOf(fx, now)], "今日存在");
  eq(Number(byDay[dayOf(fx, now)].total), 80, "今日 total=80");
  eq(Number(byDay[dayOf(fx, now)].cnt), 1, "今日 cnt=1");
  assert(byDay[dayOf(fx, d3)], "3 天前存在");
  eq(Number(byDay[dayOf(fx, d3)].total), 40, "3 天前当日 total=40");
  assert(!byDay[dayOf(fx, d20)], "20 天前不在窗口内");

  const rows2 = await store.reportSalesByDay(fx.db, O, 2);
  eq(rows2.length, 1, "2 天窗口只含今日");
});

// ---- 4. reportTopProducts ----
Deno.test("reportTopProducts: 按商品聚合销量/收入/毛利 + 排序 + limit", async () => {
  const fx = newFixture();
  const { wh, p1, p2 } = await setupBase(fx, O);
  // 苹果（cost8/price20）：卖 3+2=5 个
  await sale(fx, O, wh, null, [{ product_id: p1, qty: 3, price: 20 }]);
  await sale(fx, O, wh, null, [{ product_id: p1, qty: 2, price: 20 }]);
  // 香蕉（cost5/price12）：卖 5 个 → revenue=60 < 苹果 100
  await sale(fx, O, wh, null, [{ product_id: p2, qty: 5, price: 12 }]);

  const rows = await store.reportTopProducts(fx.db, O, 10);
  eq(rows.length, 2, "两个商品都上榜");
  eq(Number(rows[0].id), p1, "按 revenue 降序，苹果第一");
  eq(Number(rows[0].qty), 5, "苹果 qty=3+2=5");
  eq(Number(rows[0].revenue), 5 * 20, "苹果 revenue=100");
  eq(Number(rows[0].profit), 5 * (20 - 8), "苹果 profit=5×12=60");
  eq(Number(rows[1].id), p2, "香蕉第二");
  eq(Number(rows[1].revenue), 5 * 12, "香蕉 revenue=60");

  const top1 = await store.reportTopProducts(fx.db, O, 1);
  eq(top1.length, 1, "limit=1 只返回 1 条");
  eq(Number(top1[0].id), p1, "limit=1 仍返回苹果");
});
