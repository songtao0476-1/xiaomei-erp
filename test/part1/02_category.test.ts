// Part1 · 分类模块：list/create/update/deleteCategory（删除后 revision bump）
import { newFixture, assert, eq } from "../helpers/testutil.ts";

Deno.test("category: create→list→update→delete 全流程 + revision 递增", async () => {
  const fx = newFixture();
  const owner = 1;
  const c1 = await fx.store.createCategory(fx.db, owner, "电子", 2);
  const c2 = await fx.store.createCategory(fx.db, owner, "日用", 0);
  assert(c1 > 0 && c2 > 0, "创建返回 id");
  eq(await fx.store.getRevision(fx.db, owner), 2, "两次创建 revision=2");

  // 按 sort,id 排序：日用(sort0) → 电子(sort2)
  const list = await fx.store.listCategories(fx.db, owner);
  eq(list.length, 2, "两条分类");
  eq(list[0].name, "日用", "sort 升序首个");
  eq(list[1].name, "电子", "sort 升序第二");

  // 更新
  await fx.store.updateCategory(fx.db, owner, c1, "电子设备", 5);
  const after = await fx.store.listCategories(fx.db, owner);
  eq(after.find((c: any) => c.id === c1).name, "电子设备", "名称已更新");
  eq(after.find((c: any) => c.id === c1).sort, 5, "sort 已更新");
  eq(await fx.store.getRevision(fx.db, owner), 3, "update 后 revision=3");

  // 删除 → revision 再 +1
  await fx.store.deleteCategory(fx.db, owner, c1);
  const list2 = await fx.store.listCategories(fx.db, owner);
  eq(list2.length, 1, "删除后剩 1 条");
  eq(list2[0].id, c2, "剩余为 c2");
  eq(await fx.store.getRevision(fx.db, owner), 4, "delete 后 revision=4");
});

Deno.test("category: owner 隔离 + 删除他人分类无副作用（无该行可删）", async () => {
  const fx = newFixture();
  const c = await fx.store.createCategory(fx.db, 1, "A", 0);
  await fx.store.createCategory(fx.db, 2, "B", 0);
  // owner=1 的列表不含 B
  eq((await fx.store.listCategories(fx.db, 1)).length, 1, "owner=1 只能看到自己");
  // owner=2 删除 id=c（属于 owner=1）→ 不应影响 owner=1（SQL 带 owner 条件，delete 0 行）
  await fx.store.deleteCategory(fx.db, 2, c);
  eq((await fx.store.listCategories(fx.db, 1)).length, 1, "跨 owner 删除被 owner 条件拦截");
  // owner=2 自己的分类仍在（他删的是别人的 id）
  eq((await fx.store.listCategories(fx.db, 2)).length, 1, "owner=2 自己的分类不受影响");
});

Deno.test("category: 同 owner 重名触发唯一约束", async () => {
  const fx = newFixture();
  await fx.store.createCategory(fx.db, 1, "食品", 0);
  let threw = false;
  try {
    await fx.store.createCategory(fx.db, 1, "食品", 1);
  } catch {
    threw = true;
  }
  assert(threw, "同 owner 同分类名应抛 UNIQUE 约束");
});
