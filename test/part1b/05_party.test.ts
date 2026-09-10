// Part1b · 往来单位模块（customers / suppliers 两表通用）
// 范围：listParties/createParty/updateParty/deleteParty/getPartyProfile
// ⚠️ 观察项：deleteParty 无 in_use 保护（对比 deleteProduct），客户被销售单引用时
//   历史单 customer_id 会悬空（FK OFF 不拦截）——记为观察项，不在本批强制修改。
import { newFixture, assert, eq, mkCategory, mkAutoProduct, mkWarehouse, rawRows, countRows } from "../helpers/testutil.ts";

function mkCustomer(fx: any, owner: number, data: Record<string, unknown>) {
  return fx.store.createParty(fx.db, "customers", owner, data);
}
function mkSupplier(fx: any, owner: number, data: Record<string, unknown>) {
  return fx.store.createParty(fx.db, "suppliers", owner, data);
}

Deno.test("party: createParty 客户全字段 + tier_id 关联；供应商无 tier_id", async () => {
  const fx = newFixture();
  const tier = await fx.store.createPriceTier(fx.db, 1, "批发");
  const cid = await mkCustomer(fx, 1, { name: "客户A", contact: "张三", phone: "138", note: "老客户", tier_id: tier.id });
  const c = rawRows(fx, "SELECT * FROM customers WHERE id=?", [cid])[0];
  assert((cid as number) > 0, "客户返回 id");
  eq(c.name, "客户A", "name");
  eq(c.contact, "张三", "contact");
  eq(c.phone, "138", "phone");
  eq(c.note, "老客户", "note");
  eq(c.tier_id, tier.id, "tier_id 关联落库");

  const sid = await mkSupplier(fx, 1, { name: "供应商X", contact: "李四" });
  const s = rawRows(fx, "SELECT * FROM suppliers WHERE id=?", [sid])[0];
  eq(s.name, "供应商X", "供应商 name");
  eq(s.contact, "李四", "供应商 contact");
  eq((s as any).tier_id, undefined, "suppliers 无 tier_id 列");
});

Deno.test("party: createParty 未填可选字段默认空串/null + revision bump", async () => {
  const fx = newFixture();
  const revBefore = await fx.store.getRevision(fx.db, 1);
  const cid = await mkCustomer(fx, 1, { name: "极简客户" });
  const c = rawRows(fx, "SELECT * FROM customers WHERE id=?", [cid])[0];
  eq(c.contact, "", "contact 默认空串");
  eq(c.phone, "", "phone 默认空串");
  eq(c.tier_id, null, "未绑 tier → null");
  eq(await fx.store.getRevision(fx.db, 1), revBefore + 1, "create 后 revision +1");
});

Deno.test("party: listParties 客户带 tier_name 关联，供应商裸行；owner 隔离", async () => {
  const fx = newFixture();
  const t1 = await fx.store.createPriceTier(fx.db, 1, "零售");
  const c1 = await mkCustomer(fx, 1, { name: "集团客户", tier_id: t1.id });
  await mkCustomer(fx, 1, { name: "散客" });
  await mkCustomer(fx, 2, { name: "他人客户" });
  await mkSupplier(fx, 1, { name: "友商A" });
  await mkSupplier(fx, 2, { name: "他人供应商" });

  const cus = await fx.store.listParties(fx.db, "customers", 1);
  eq(cus.length, 2, "owner=1 两个客户");
  const g = cus.find((r: any) => r.id === c1);
  eq(g.tier_name, "零售", "customers 左连 tier_name");
  eq(g.name, "集团客户", "客户名");
  // 供应商：无 tier_name
  const sup = await fx.store.listParties(fx.db, "suppliers", 1);
  eq(sup.length, 1, "owner=1 一个供应商");
  eq((sup[0] as any).tier_name, undefined, "suppliers 无 tier_name");
  eq((await fx.store.listParties(fx.db, "customers", 2)).length, 1, "owner=2 只见自己客户");
  eq((await fx.store.listParties(fx.db, "suppliers", 2)).length, 1, "owner=2 只见自己供应商");
});

Deno.test("party: updateParty 全量更新 + owner 拦截 + revision bump", async () => {
  const fx = newFixture();
  const t2 = await fx.store.createPriceTier(fx.db, 1, "代理");
  const cid = await mkCustomer(fx, 1, { name: "客户", contact: "旧", phone: "1", note: "", tier_id: null });
  const revBefore = await fx.store.getRevision(fx.db, 1);
  await fx.store.updateParty(fx.db, "customers", 1, cid, { name: "客户-新", contact: "新联系人", phone: "2", note: "改", tier_id: t2.id });
  const c = rawRows(fx, "SELECT * FROM customers WHERE id=?", [cid])[0];
  eq(c.name, "客户-新", "名称更新");
  eq(c.contact, "新联系人", "contact 更新");
  eq(c.phone, "2", "phone 更新");
  eq(c.tier_id, t2.id, "tier_id 更新");
  eq(await fx.store.getRevision(fx.db, 1), revBefore + 1, "update 后 revision +1");

  // owner 拦截：他人 update 我的客户 → 0 行
  await fx.store.updateParty(fx.db, "customers", 2, cid, { name: "篡改", contact: "", phone: "", note: "" });
  eq((rawRows(fx, "SELECT * FROM customers WHERE id=?", [cid])[0] as any).name, "客户-新", "他人 update 被 owner 拦截");
});

Deno.test("party: deleteParty 删除成功 + revision bump；他人删除被拦截；不存在不报错", async () => {
  const fx = newFixture();
  const cid = await mkCustomer(fx, 1, { name: "待删客户" });
  const sid = await mkSupplier(fx, 1, { name: "待删供应商" });
  const revBefore = await fx.store.getRevision(fx.db, 1);

  // 他人删除 → 0 行（拦截）
  await fx.store.deleteParty(fx.db, "customers", 2, cid);
  eq(countRows(fx, "SELECT COUNT(*) c FROM customers WHERE id=?", [cid]), 1, "他人 delete 被 owner 拦截");

  await fx.store.deleteParty(fx.db, "customers", 1, cid);
  eq(countRows(fx, "SELECT COUNT(*) c FROM customers WHERE id=?", [cid]), 0, "客户已删");
  await fx.store.deleteParty(fx.db, "suppliers", 1, sid);
  eq(countRows(fx, "SELECT COUNT(*) c FROM suppliers WHERE id=?", [sid]), 0, "供应商已删");

  // 不存在 id → 不报错
  await fx.store.deleteParty(fx.db, "customers", 1, 999);
  // 本用例内对 owner=1 的 revision 共 3 次 bump（他人删除 bump 的是 owner=2 的 revision）
  eq(await fx.store.getRevision(fx.db, 1), revBefore + 3, "owner=1 的 3 次 delete 调用各 bump 一次");
});

Deno.test("party: getPartyProfile 客户带 tier_name + 价目快照；供应商裸行；不存在 null", async () => {
  const fx = newFixture();
  const tier = await fx.store.createPriceTier(fx.db, 1, "批发");
  const cat = await mkCategory(fx, 1, "通用");
  const pid = await mkAutoProduct(fx, 1, cat, "苹果", 5, 10);
  const cid = await mkCustomer(fx, 1, { name: "贵客", tier_id: tier.id });
  await fx.store.setProductTierPrices(fx.db, 1, pid, [{ tier_id: tier.id, price: 8 }]);

  const prof = await fx.store.getPartyProfile(fx.db, "customers", 1, cid);
  eq(prof.name, "贵客", "客户名");
  eq(prof.tier_name, "批发", "tier_name 解析");
  eq(prof.prices.tier_id, tier.id, "快照 tier_id");
  eq(prof.prices.map[pid], 8, "快照 map 内档价 8");

  // 供应商裸行
  const sid = await mkSupplier(fx, 1, { name: "原料商" });
  const sp = await fx.store.getPartyProfile(fx.db, "suppliers", 1, sid);
  eq(sp.name, "原料商", "供应商裸行");
  eq((sp as any).prices, undefined, "供应商无 prices 快照");

  // 不存在 / owner 隔离
  eq(await fx.store.getPartyProfile(fx.db, "customers", 1, 999), null, "不存在返回 null");
  eq(await fx.store.getPartyProfile(fx.db, "customers", 2, cid), null, "他人客户不可见");
});

Deno.test("party: [观察项] 被销售单引用的客户删除后 customer_id 悬空", async () => {
  const fx = newFixture();
  const cat = await mkCategory(fx, 1, "通用");
  const wh = await mkWarehouse(fx, 1, "总仓");
  const pid = await mkAutoProduct(fx, 1, cat, "货");
  const cid = await mkCustomer(fx, 1, { name: "有单客户" });
  const saleId = await fx.store.createSale(fx.db, 1, { customer_id: cid, warehouse_id: wh }, [
    { product_id: pid, qty: 1, price: 10 },
  ]);
  // deleteParty 无 in_use 保护 → 直接删除成功
  await fx.store.deleteParty(fx.db, "customers", 1, cid);
  eq(countRows(fx, "SELECT COUNT(*) c FROM customers WHERE id=?", [cid]), 0, "客户被直接删除（无 in_use 保护）");
  // 历史销售单引用悬空
  const so = await fx.store.getSale(fx.db, saleId, 1);
  eq(so.customer_id, cid, "历史单 customer_id 保留（悬空）");
});
