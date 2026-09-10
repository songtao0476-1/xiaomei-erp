// Part1b · 交叉用例 + owner 隔离
// 场景：客户绑定 tier 后 customerPriceMap 取价正确；删除 tier 释放关联商品价格；
//       不同 owner 的价格/客户互不可见。
import { newFixture, eq, mkCategory, mkAutoProduct } from "../helpers/testutil.ts";

Deno.test("cross: 客户绑定 tier 后 customerPriceMap 取价正确（档价覆盖默认价）", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const p1 = await mkAutoProduct(fx, 1, cat, "苹果", 10, 20);
  const t = await fx.store.createPriceTier(fx.db, 1, "代理", 0);
  await fx.store.setProductTierPrices(fx.db, 1, p1, [{ tier_id: t.id, price: 15 }]);
  const cid = await fx.store.createParty(fx.db, "customers", 1, { name: "代理客户", tier_id: t.id });

  const m = await fx.store.customerPriceMap(fx.db, 1, cid);
  eq(m.tier_id, t.id, "客户按 tier 取价");
  eq(m.map[p1], 15, "有档价 → 15（而非默认 20）");
  // getPartyProfile 快照一致
  const prof = await fx.store.getPartyProfile(fx.db, "customers", 1, cid);
  eq(prof.prices.map[p1], 15, "profile 快照内档价 15");
});

Deno.test("cross: 删除 tier 释放关联商品价格 + 客户回落默认售价", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const p1 = await mkAutoProduct(fx, 1, cat, "苹果", 10, 20);
  const t = await fx.store.createPriceTier(fx.db, 1, "代理", 0);
  await fx.store.setProductTierPrices(fx.db, 1, p1, [{ tier_id: t.id, price: 15 }]);
  const cid = await fx.store.createParty(fx.db, "customers", 1, { name: "代理客户", tier_id: t.id });

  await fx.store.deletePriceTier(fx.db, 1, t.id);
  // 客户 tier 解除 → customerPriceMap 空 map
  const m = await fx.store.customerPriceMap(fx.db, 1, cid);
  eq(m.tier_id, null, "删 tier 后客户 tier 解除");
  eq(Object.keys(m.map).length, 0, "tier 解除后无档价映射");
  // priceFor 应回落默认售价（该商品档价已被清档）
  eq(await fx.store.priceFor(fx.db, 1, t.id, p1), 20, "档价已清 → 回落默认售价 20");
});

Deno.test("cross: owner 隔离 —— 价格/客户互不可见，互删不影响", async () => {
  const fx = newFixture();
  // owner=1 建档 + 客户 + 商品档价
  const cat1 = await mkCategory(fx, 1, "甲");
  const pA = await mkAutoProduct(fx, 1, cat1, "甲的货", 5, 100);
  const tA = await fx.store.createPriceTier(fx.db, 1, "批发");
  const cA = await fx.store.createParty(fx.db, "customers", 1, { name: "甲客", tier_id: tA.id });
  await fx.store.setProductTierPrices(fx.db, 1, pA, [{ tier_id: tA.id, price: 80 }]);
  // owner=2 建同档名客户
  const cat2 = await mkCategory(fx, 2, "乙");
  const pB = await mkAutoProduct(fx, 2, cat2, "乙的货", 5, 200);
  await fx.store.createPriceTier(fx.db, 2, "批发");
  const cB = await fx.store.createParty(fx.db, "customers", 2, { name: "乙客" });

  // 各看各的
  eq((await fx.store.listPriceTiers(fx.db, 1)).length, 1, "owner=1 只见自己 1 个档");
  eq((await fx.store.listParties(fx.db, "customers", 1)).length, 1, "owner=1 只见自己客户");
  eq((await fx.store.listParties(fx.db, "customers", 2)).length, 1, "owner=2 只见自己客户");

  // owner=1 的档价对 owner=2 的客户不可见（owner=2 客户未绑 tier → 空 map）
  const mB = await fx.store.customerPriceMap(fx.db, 2, cB);
  eq(mB.tier_id, null, "乙客未绑档 → 空");
  // owner=2 通过价格网格也看不到 owner=1 的档价数据
  const grid1 = await fx.store.priceGrid(fx.db, 2, {});
  eq(grid1.rows.length, 1, "owner=2 网格只含自己商品");
  eq(grid1.rows[0].id, pB, "不含甲的货");

  // owner=2 删 owner=1 的档/删不到（owner 条件拦截，0 行）
  await fx.store.deletePriceTier(fx.db, 2, tA.id);
  eq((await fx.store.listPriceTiers(fx.db, 1)).length, 1, "甲的档未被乙删");
  eq((await fx.store.listPriceTiers(fx.db, 1))[0].id, tA.id, "甲的档仍在");

  // owner=1 档价仍生效
  eq((await fx.store.customerPriceMap(fx.db, 1, cA)).map[pA], 80, "甲的档价 80 仍生效");
});
