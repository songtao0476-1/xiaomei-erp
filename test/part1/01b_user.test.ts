// Part1 · 用户模块：createUser/getUserByEmail/getUserByUsername/getUserByIdentifier/getUserById
import { newFixture, assert, eq, rawRows } from "../helpers/testutil.ts";

Deno.test("user: createUser 返回自增 id 且信息落库", async () => {
  const fx = newFixture();
  const id = await fx.store.createUser(fx.db, { email: "a@b.com", name: "张三", biz_name: "销售部", pass_hash: "sha256:xx:yy" });
  assert(id > 0, "返回 id>0");
  const row = rawRows(fx, "SELECT * FROM users WHERE id=?", [id])[0];
  eq(row.email, "a@b.com", "email");
  eq(row.name, "张三", "name");
  eq(row.biz_name, "销售部", "biz_name");
  eq(row.pass_hash, "sha256:xx:yy", "pass_hash");
  assert(Number(row.created_at) > 0, "created_at 落库");
});

Deno.test("user: 邮箱/用户名/标识符/ID 各查询路径", async () => {
  const fx = newFixture();
  const id = await fx.store.createUser(fx.db, { email: "boss@test.dev", name: "老板", pass_hash: "h" });
  // 补一个 username 用于按用户名查询
  fx.db.prepare("UPDATE users SET username=? WHERE id=?").bind("boss", id).run();

  const byEmail = await fx.store.getUserByEmail(fx.db, "boss@test.dev");
  eq(byEmail.id, id, "getUserByEmail 命中");

  const byUsername = await fx.store.getUserByUsername(fx.db, "boss");
  eq(byUsername.id, id, "getUserByUsername 命中");

  // 标识符：带 @ 按 email
  const idt1 = await fx.store.getUserByIdentifier(fx.db, "boss@test.dev");
  eq(idt1.id, id, "identifier 带@按email");
  // 不带 @ 优先 username，其次 username@mbbm.asia 邮箱
  const idt2 = await fx.store.getUserByIdentifier(fx.db, "boss");
  eq(idt2.id, id, "identifier 不带@按username");
  // username 恰好是邮箱前缀场景：username=nobody，email=nobody@mbbm.asia
  const id3 = await fx.store.createUser(fx.db, { email: "nobody@mbbm.asia", name: "nobody", pass_hash: "h" });
  const idt3 = await fx.store.getUserByIdentifier(fx.db, "nobody");
  eq(idt3.id, id3, "identifier fallback 到 @mbbm.asia 邮箱");

  const byId = await fx.store.getUserById(fx.db, id);
  eq(byId.id, id, "getUserById 命中");
  assert(typeof byId.pass_hash === "undefined", "getUserById 不返回 pass_hash");
  assert(typeof byId.username === "undefined", "getUserById 仅白名单字段");
});

Deno.test("user: 未命中返回 null + owner 无关（用户表全局）", async () => {
  const fx = newFixture();
  eq(await fx.store.getUserByEmail(fx.db, "nope@x.y"), null, "email 未命中 null");
  eq(await fx.store.getUserByUsername(fx.db, "nope"), null, "username 未命中 null");
  eq(await fx.store.getUserById(fx.db, 999), null, "id 未命中 null");
  eq(await fx.store.getUserByIdentifier(fx.db, "ghost"), null, "identifier 未命中 null");
});

Deno.test("user: 重复 email 触发 UNIQUE 约束（数据库级防重）", async () => {
  const fx = newFixture();
  await fx.store.createUser(fx.db, { email: "dup@x.com", name: "a", pass_hash: "h" });
  let threw = false;
  try {
    await fx.store.createUser(fx.db, { email: "dup@x.com", name: "b", pass_hash: "h" });
  } catch {
    threw = true;
  }
  assert(threw, "重复 email 应抛 UNIQUE 约束错误");
});
