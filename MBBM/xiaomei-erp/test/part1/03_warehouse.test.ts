// Part1 · 仓库模块：list/create/update/deleteWarehouse
// ⚠️ 已知疑点：store.js deleteWarehouse 的 SQL 写成了 `WHERE id=? AND owner?`（缺 = ），此处按正确行为断言
import { newFixture, assert, eq } from "../helpers/testutil.ts";

Deno.test("warehouse: create→list→update 全流程 + owner 隔离", async () => {
  const fx = newFixture();
  const w1 = await fx.store.createWarehouse(fx.db, 1, "总仓", "A栋");
  const w2 = await fx.store.createWarehouse(fx.db, 1, "分仓");
  const wOther = await fx.store.createWarehouse(fx.db, 2, "他人仓");
  assert(w1 > 0 && w2 > 0, "返回 id");

  const list = await fx.store.listWarehouses(fx.db, 1);
  eq(list.length, 2, "owner=1 两个仓库");
  eq(list.find((w: any) => w.id === w1).location, "A栋", "location 落库");
  eq(list.find((w: any) => w.id === w2).location, "", "未填 location 默认空");
  eq((await fx.store.listWarehouses(fx.db, 2)).length, 1, "owner=2 只能看到自己的");

  await fx.store.updateWarehouse(fx.db, 1, w1, "总仓-新", "B栋");
  const upd = await fx.store.listWarehouses(fx.db, 1);
  eq(upd.find((w: any) => w.id === w1).name, "总仓-新", "名称已更新");
  eq(upd.find((w: any) => w.id === w1).location, "B栋", "位置已更新");
});

Deno.test("warehouse: deleteWarehouse 删除成功 + revision bump（回归修复后行为）", async () => {
  const fx = newFixture();
  const w1 = await fx.store.createWarehouse(fx.db, 1, "待删仓");
  const revBefore = await fx.store.getRevision(fx.db, 1);
  // 期望：正常删除，无异常抛出
  await fx.store.deleteWarehouse(fx.db, 1, w1);
  eq((await fx.store.listWarehouses(fx.db, 1)).length, 0, "仓库已删除");
  eq(await fx.store.getRevision(fx.db, 1), revBefore + 1, "删除后 revision +1");
});

Deno.test("warehouse: deleteWarehouse 带 owner 条件，不误删他人仓库", async () => {
  const fx = newFixture();
  const mine = await fx.store.createWarehouse(fx.db, 1, "我的");
  const theirs = await fx.store.createWarehouse(fx.db, 2, "别人的");
  await fx.store.deleteWarehouse(fx.db, 2, mine); // 用别人账套删我的 → 应被 owner 条件拦截
  eq((await fx.store.listWarehouses(fx.db, 1)).length, 1, "我的仓库未被他人删");
  eq((await fx.store.listWarehouses(fx.db, 2)).length, 1, "对方仓库还在");
  eq((await fx.store.listWarehouses(fx.db, 1))[0].id, mine, "我的仓库仍在");
});

Deno.test("warehouse: 不存在 id 删除不报错（delete 0 行）", async () => {
  const fx = newFixture();
  await fx.store.deleteWarehouse(fx.db, 1, 999);
  eq((await fx.store.listWarehouses(fx.db, 1)).length, 0, "无副作用");
});
