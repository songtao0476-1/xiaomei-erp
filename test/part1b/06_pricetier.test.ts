// Part1b · 价格分区（价格带）模块
// 范围：listPriceTiers/createPriceTier/updatePriceTier/deletePriceTier/
//       priceFor/customerPriceMap/setProductTierPrices/batchPriceTier/priceGrid
// ⚠️ 已知疑点（本批待修）：priceFor 在"商品存在但无档价记录"时返回 0，
//   而注释与 customerPriceMap 的 COALESCE 语义都要求回落 products.sale_price。
import { newFixture, assert, eq, mkCategory, mkAutoProduct, rawRows, countRows } from "../helpers/testutil.ts";

Deno.test("tier: createPriceTier 新建 + sort 落库 + revision bump", async () => {
  const fx = newFixture();
  const revBefore = await fx.store.getRevision(fx.db, 1);
  const t = await fx.store.createPriceTier(fx.db, 1, "零售", 10);
  assert((t.id as number) > 0, "返回 {id}");
  const row = rawRows(fx, "SELECT * FROM price_tiers WHERE id=?", [t.id])[0];
  eq(row.name, "零售", "name 落库");
  eq(row.sort, 10, "sort 落库");
  eq(await fx.store.getRevision(fx.db, 1), revBefore + 1, "create 后 revision +1");
});

Deno.test("tier: 同级同名防重（duplicate）；不同 owner 同名可建", async () => {
  const fx = newFixture();
  const t1 = await fx.store.createPriceTier(fx.db, 1, "批发");
  const dup = await fx.store.createPriceTier(fx.db, 1, "批发");
  eq(dup.error, "duplicate", "同名返回 duplicate");
  eq(dup.id, t1.id, "duplicate 带已有 id");
  eq(countRows(fx, "SELECT COUNT(*) c FROM price_tiers WHERE owner=1"), 1, "owner=1 只有一个批发");

  const t2 = await fx.store.createPriceTier(fx.db, 2, "批发");
  assert(t2.id !== t1.id, "不同 owner 同名各自建");
  eq(countRows(fx, "SELECT COUNT(*) c FROM price_tiers WHERE owner=2"), 1, "owner=2 有一个批发");
});

Deno.test("tier: listPriceTiers 按 sort,id 排序 + customer_count", async () => {
  const fx = newFixture();
  const a = await fx.store.createPriceTier(fx.db, 1, "零售", 0);
  const b = await fx.store.createPriceTier(fx.db, 1, "批发", 1);
  await fx.store.createParty(fx.db, "customers", 1, { name: "客户A", tier_id: a.id });
  await fx.store.createParty(fx.db, "customers", 1, { name: "客户B", tier_id: a.id });

  const list = await fx.store.listPriceTiers(fx.db, 1);
  eq(list.length, 2, "两个等级");
  const ra = list.find((r: any) => r.id === a.id);
  const rb = list.find((r: any) => r.id === b.id);
  eq(ra.customer_count, 2, "零售档绑定 2 个客户");
  eq(rb.customer_count, 0, "批发档 0 个");
  eq(list[0].id, a.id, "sort 升序：零售在前");
  // owner 隔离
  eq((await fx.store.listPriceTiers(fx.db, 2)).length, 0, "owner=2 看不到 1 的等级");
});

Deno.test("tier: updatePriceTier 改名/改序 + owner 拦截", async () => {
  const fx = newFixture();
  const t = await fx.store.createPriceTier(fx.db, 1, "旧名", 0);
  await fx.store.updatePriceTier(fx.db, 1, t.id, { name: "新名", sort: 5 });
  let row = rawRows(fx, "SELECT * FROM price_tiers WHERE id=?", [t.id])[0];
  eq(row.name, "新名", "改名成功");
  eq(row.sort, 5, "改序成功");
  await fx.store.updatePriceTier(fx.db, 2, t.id, { name: "篡改", sort: 9 });
  row = rawRows(fx, "SELECT * FROM price_tiers WHERE id=?", [t.id])[0];
  eq(row.name, "新名", "他人 update 被 owner 拦截");
});

Deno.test("tier: setProductTierPrices 设档价（upsert）+ 空 tier 忽略 + revision bump", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const pid = await mkAutoProduct(fx, 1, cat, "苹果", 5, 10);
  const t1 = await fx.store.createPriceTier(fx.db, 1, "批发");

  // 空 tier / 空 prices 均不落库（实现每次调用都会 bumpRevision，此处不细究其 bump 次数）
  await fx.store.setProductTierPrices(fx.db, 1, pid, []);
  await fx.store.setProductTierPrices(fx.db, 1, pid, [{ tier_id: 0, price: 3 }, { price: 4 }]);
  eq(countRows(fx, "SELECT COUNT(*) c FROM product_prices WHERE product_id=?", [pid]), 0, "空/非法 tier 不落库");

  // bump 计数只统计有效写入的两次调用
  const revBefore = await fx.store.getRevision(fx.db, 1);
  await fx.store.setProductTierPrices(fx.db, 1, pid, [{ tier_id: t1.id, price: 8 }]);
  let row = rawRows(fx, "SELECT * FROM product_prices WHERE product_id=? AND tier_id=?", [pid, t1.id])[0];
  eq(row.price, 8, "档价 8 落库");

  // upsert 覆盖
  await fx.store.setProductTierPrices(fx.db, 1, pid, [{ tier_id: t1.id, price: 7.5 }]);
  row = rawRows(fx, "SELECT * FROM product_prices WHERE product_id=? AND tier_id=?", [pid, t1.id])[0];
  eq(row.price, 7.5, "重复设置覆盖为 7.5");
  eq(countRows(fx, "SELECT COUNT(*) c FROM product_prices WHERE product_id=?", [pid]), 1, "唯一约束无重复行");
  eq(await fx.store.getRevision(fx.db, 1), revBefore + 2, "两次有效设置 revision +2");
});

Deno.test("tier: priceFor —— 档价>0 用档价；档价=0 回落默认价；【无档价应回落默认价(BUG 待修)】；商品不存在→0", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const pid = await mkAutoProduct(fx, 1, cat, "苹果", 5, 10);
  const t1 = await fx.store.createPriceTier(fx.db, 1, "批发");

  // 无档价：按注释"0/无则回落默认售价" → 应为 sale_price=10（当前实现返回 0 = BUG）
  eq(await fx.store.priceFor(fx.db, 1, t1.id, pid), 10, "无档价回落到默认售价 10");

  // 档价 > 0 → 用档价
  await fx.store.setProductTierPrices(fx.db, 1, pid, [{ tier_id: t1.id, price: 8 }]);
  eq(await fx.store.priceFor(fx.db, 1, t1.id, pid), 8, "档价 8 优先");

  // 档价 = 0 → 回落默认售价
  await fx.store.setProductTierPrices(fx.db, 1, pid, [{ tier_id: t1.id, price: 0 }]);
  eq(await fx.store.priceFor(fx.db, 1, t1.id, pid), 10, "档价 0 回落默认价 10");

  // 商品不存在 → 0
  eq(await fx.store.priceFor(fx.db, 1, t1.id, 999), 0, "商品不存在返回 0");
});

Deno.test("tier: priceFor owner 隔离（他人档价不串账）", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const pid = await mkAutoProduct(fx, 1, cat, "苹果", 5, 10);
  const t1 = await fx.store.createPriceTier(fx.db, 1, "批发");
  await fx.store.createPriceTier(fx.db, 2, "他人的档");
  await fx.store.setProductTierPrices(fx.db, 1, pid, [{ tier_id: t1.id, price: 6 }]);
  // owner=2 无该商品 → 0
  eq(await fx.store.priceFor(fx.db, 2, t1.id, pid), 0, "owner=2 取 1 的档价 → 0");
});

Deno.test("tier: customerPriceMap —— 无客户/无 tier 空 map；有档价用档价，无档价回落默认价", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const p1 = await mkAutoProduct(fx, 1, cat, "苹果", 5, 10);
  const p2 = await mkAutoProduct(fx, 1, cat, "香蕉", 5, 20);
  const t1 = await fx.store.createPriceTier(fx.db, 1, "批发");
  await fx.store.setProductTierPrices(fx.db, 1, p1, [{ tier_id: t1.id, price: 8 }]);

  // 客户未绑定 tier
  const cid = await fx.store.createParty(fx.db, "customers", 1, { name: "散客" });
  let m = await fx.store.customerPriceMap(fx.db, 1, cid);
  eq(m.tier_id, null, "未绑 tier → tier_id null");
  eq(Object.keys(m.map).length, 0, "无 tier → 空 map");

  // 客户不存在
  m = await fx.store.customerPriceMap(fx.db, 1, 999);
  eq(m.customer_name, "", "客户不存在 → customer_name 空");
  eq(m.tier_id, null, "客户不存在 → tier_id null");

  // 绑定批发档：p1 档价 8，p2 无档价回落 20
  await fx.store.updateParty(fx.db, "customers", 1, cid, { name: "批发客", contact: "", phone: "", note: "", tier_id: t1.id });
  m = await fx.store.customerPriceMap(fx.db, 1, cid);
  eq(m.tier_id, t1.id, "绑定后 tier_id");
  eq(m.customer_name, "批发客", "customer_name 带回");
  eq(m.map[p1], 8, "p1 用档价 8");
  eq(m.map[p2], 20, "p2 无档价回落默认价 20");
});

Deno.test("tier: batchPriceTier factor 模式 + set(delta) 模式 + 计数", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const p1 = await mkAutoProduct(fx, 1, cat, "A", 5, 100);
  const p2 = await mkAutoProduct(fx, 1, cat, "B", 5, 200);
  const t1 = await fx.store.createPriceTier(fx.db, 1, "批发");

  // factor=0.85 → A=85, B=170
  let r = await fx.store.batchPriceTier(fx.db, 1, t1.id, { mode: "factor", factor: 0.85 });
  eq(r.ok, true, "factor 模式 ok");
  eq(r.updated, 2, "两个商品生成档价");
  eq(await fx.store.priceFor(fx.db, 1, t1.id, p1), 85, "A=100*0.85");
  eq(await fx.store.priceFor(fx.db, 1, t1.id, p2), 170, "B=200*0.85");

  // set(delta)=+10 → A=110, B=210（覆盖旧档价）
  r = await fx.store.batchPriceTier(fx.db, 1, t1.id, { mode: "set", delta: 10 });
  eq(r.updated, 2, "set 模式更新 2 个");
  eq(await fx.store.priceFor(fx.db, 1, t1.id, p1), 110, "A=100+10");
  eq(await fx.store.priceFor(fx.db, 1, t1.id, p2), 210, "B=200+10");
});

Deno.test("tier: batchPriceTier 边界 —— factor=0 全跳过；delta=0 落 base；非法 mode 不落库", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const p1 = await mkAutoProduct(fx, 1, cat, "A", 5, 100);
  const t1 = await fx.store.createPriceTier(fx.db, 1, "批发");

  // factor=0 → target=0 被跳过
  let r = await fx.store.batchPriceTier(fx.db, 1, t1.id, { mode: "factor", factor: 0 });
  eq(r.updated, 0, "factor=0 无档价落库");
  eq(countRows(fx, "SELECT COUNT(*) c FROM product_prices"), 0, "无任何档价记录");

  // delta=0 → target=base(100) 落库
  r = await fx.store.batchPriceTier(fx.db, 1, t1.id, { mode: "set", delta: 0 });
  eq(r.updated, 1, "delta=0 落 base");
  eq(await fx.store.priceFor(fx.db, 1, t1.id, p1), 100, "档价=base 100");

  // 非法 mode → target=0 跳过
  r = await fx.store.batchPriceTier(fx.db, 1, t1.id, { mode: "unknown", factor: 0.5 });
  eq(r.updated, 0, "非法 mode 跳过");
});

Deno.test("tier: [观察项] batchPriceTier 对不存在的 tier 会落孤儿档价记录", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  await mkAutoProduct(fx, 1, cat, "A", 5, 100);
  const r = await fx.store.batchPriceTier(fx.db, 1, 9999, { mode: "factor", factor: 0.8 });
  eq(r.ok, true, "不报错");
  eq(r.updated, 1, "仍生成 1 条档价");
  // 孤儿记录：指向不存在的 tier
  eq(countRows(fx, "SELECT COUNT(*) c FROM product_prices WHERE tier_id=9999"), 1, "孤儿档价落库（无 tier 存在性校验）");
});

Deno.test("tier: deletePriceTier 删除等级 + 解除客户绑定 + 清档价 + revision bump", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const pid = await mkAutoProduct(fx, 1, cat, "A", 5, 100);
  const t = await fx.store.createPriceTier(fx.db, 1, "批发");
  const cid = await fx.store.createParty(fx.db, "customers", 1, { name: "批发客", tier_id: t.id });
  await fx.store.setProductTierPrices(fx.db, 1, pid, [{ tier_id: t.id, price: 80 }]);
  const revBefore = await fx.store.getRevision(fx.db, 1);

  await fx.store.deletePriceTier(fx.db, 1, t.id);
  eq(countRows(fx, "SELECT COUNT(*) c FROM price_tiers WHERE id=?", [t.id]), 0, "等级已删");
  eq(countRows(fx, "SELECT COUNT(*) c FROM product_prices WHERE tier_id=?", [t.id]), 0, "档价已清");
  const c = rawRows(fx, "SELECT * FROM customers WHERE id=?", [cid])[0];
  eq(c.tier_id, null, "客户 tier_id 已解除");
  eq(await fx.store.getRevision(fx.db, 1), revBefore + 1, "删除后 revision +1");
});

Deno.test("tier: priceGrid 分页/模糊搜索 q/映射各档价/owner 隔离", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const t1 = await fx.store.createPriceTier(fx.db, 1, "批发", 0);
  const t2 = await fx.store.createPriceTier(fx.db, 1, "零售", 1);
  const pA = await fx.store.createProduct(fx.db, 1, { name: "红苹果", sku: "SKU-RED", sale_price: 10 });
  await fx.store.createProduct(fx.db, 1, { name: "青香蕉", sku: "SKU-GRN", sale_price: 20 });
  const pA2 = await fx.store.createProduct(fx.db, 2, { name: "他人商品", sku: "SKU-OTHER", sale_price: 30 });
  await fx.store.setProductTierPrices(fx.db, 1, pA, [{ tier_id: t1.id, price: 8 }]);

  // 全量 + 级联映射
  const g = await fx.store.priceGrid(fx.db, 1, {});
  eq(g.rows.length, 2, "owner=1 两个商品");
  eq(g.tiers.length, 2, "两个等级");
  const ra = g.rows.find((r: any) => r.id === pA);
  eq(ra.tier_prices[t1.id], 8, "红苹果 批发档 8");
  eq(ra.tier_prices[t2.id], undefined, "红苹果 零售档无价");
  eq(g.rows.find((r: any) => r.id === pA2), undefined, "他人商品不可见");

  // 分页
  const pg = await fx.store.priceGrid(fx.db, 1, { page: 2, pageSize: 1 });
  eq(pg.rows.length, 1, "第二页 1 条");
  eq(pg.page, 2, "page 回传");

  // 模糊搜索 q（name）
  const q1 = await fx.store.priceGrid(fx.db, 1, { q: "苹果" });
  eq(q1.rows.length, 1, "q=苹果 命中 1");
  eq(q1.rows[0].name, "红苹果", "命中红苹果");
  // 模糊搜索 q（sku）
  const q2 = await fx.store.priceGrid(fx.db, 1, { q: "GRN" });
  eq(q2.rows.length, 1, "q=GRN 命中 1");
  eq(q2.rows[0].name, "青香蕉", "按 sku 命中");
});
