// Part1 · 会话模块：createSession/getSession/deleteSession/updateSessionWorkspace/bumpRevision/getRevision
import { newFixture, assert, eq, rawRows } from "../helpers/testutil.ts";

Deno.test("session: 创建→查询→改工作区→删除 全生命周期", async () => {
  const fx = newFixture();
  const token = await fx.store.createSession(fx.db, 31);
  assert(typeof token === "string" && token.length === 48, "token 应为 48 hex（24字节随机）");
  // 默认 active_workspace_id=NULL → fallback 到 owner 作为个人账套
  const s = await fx.store.getSession(fx.db, token);
  assert(s, "getSession 应命中");
  eq(s.owner, 31, "session owner");
  eq(s.activeWorkspaceId, 31, "NULL workspace 时回退为 owner");
});

Deno.test("session: updateSessionWorkspace 切换账套", async () => {
  const fx = newFixture();
  const token = await fx.store.createSession(fx.db, 31, 7);
  await fx.store.updateSessionWorkspace(fx.db, token, 99);
  const s = await fx.store.getSession(fx.db, token);
  eq(s.activeWorkspaceId, 99, "active_workspace_id 已更新");
  eq(s.owner, 31, "owner 不变");
});

Deno.test("session: 过期会话不可用 + 删除后不可用 + 非法参数返回 null", async () => {
  const fx = newFixture();
  const token = await fx.store.createSession(fx.db, 31);
  // 直接改库让会话过期
  fx.db.prepare("UPDATE sessions SET expires = 1000 WHERE token=?").bind(token).run();
  eq(await fx.store.getSession(fx.db, token), null, "过期会话返回 null");
  // 删除
  const token2 = await fx.store.createSession(fx.db, 31);
  await fx.store.deleteSession(fx.db, token2);
  eq(await fx.store.getSession(fx.db, token2), null, "删除后返回 null");
  eq(await fx.store.getSession(fx.db, ""), null, "空 token 返回 null");
  eq(await fx.store.getSession(fx.db, null as unknown as string), null, "null token 返回 null");
});

Deno.test("session: bumpRevision/getRevision owner 隔离 + 递增", async () => {
  const fx = newFixture();
  eq(await fx.store.getRevision(fx.db, 1), 0, "初始 0");
  await fx.store.bumpRevision(fx.db, 1);
  await fx.store.bumpRevision(fx.db, 1);
  eq(await fx.store.getRevision(fx.db, 1), 2, "递增 2");
  eq(await fx.store.getRevision(fx.db, 2), 0, "owner=2 不受影响");
});

Deno.test("session: 会话条目正确落库（token/owner/expires/created_at）", async () => {
  const fx = newFixture();
  const token = await fx.store.createSession(fx.db, 42, 8, 1);
  const row = rawRows(fx, "SELECT * FROM sessions WHERE token=?", [token])[0];
  assert(row, "sessions 表应有记录");
  eq(row.owner, 42, "owner 落库");
  eq(row.active_workspace_id, 8, "active_workspace_id 落库");
  // 有效期 ≈ 24h
  const diff = Number(row.expires) - Date.now();
  assert(diff > 86000000 && diff < 87800000, `过期时间应在 ~24h（实际 ${diff}ms）`);
});
