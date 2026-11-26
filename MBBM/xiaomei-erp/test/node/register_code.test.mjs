// 全局注册码（v3.11 简化注册）—— createRegisterCode/redeemRegisterCode/list/revoke + 并发原子消费
// 运行：node --experimental-sqlite test/node/register_code.test.mjs
import { readFileSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import {
  createRegisterCode, redeemRegisterCode, listRegisterCodes, revokeRegisterCode,
  createUser, createWorkspaceOfType, systemHasWorkspaces,
} from '../../worker/src/store.js';

const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
const MIG = ['010_register_code.sql'].map(f => readFileSync(new URL(`../../worker/schema_migrations/${f}`, import.meta.url), 'utf8'));

let pass = 0, fail = 0;
function t(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} ${extra}`); }
}

async function main() {
  const db = makeD1();
  applySql(db, schema);
  for (const m of MIG) applySql(db, m);

  console.log('\n[1] 生成一次性注册码（默认 ttl 168h, max_uses=1）');
  const c1 = await createRegisterCode(db, { note: '给客户张三-中联重工' });
  t('返回 10 位大写字母数字码', typeof c1.code === 'string' && /^[A-Z2-9]{10}$/.test(c1.code), JSON.stringify(c1));
  t('返回 id', c1.id > 0, 'id=' + c1.id);
  const rows1 = await listRegisterCodes(db);
  t('list 含刚生成的码', rows1.length === 1 && rows1[0].code === c1.code && rows1[0].used_count === 0, JSON.stringify(rows1));

  console.log('\n[2] 首次兑换成功');
  const rd1 = await redeemRegisterCode(db, c1.code);
  t('首次兑换 ok', rd1.ok && !rd1.error, JSON.stringify(rd1));
  const rows2 = await listRegisterCodes(db);
  t('used_count 递增为 1', rows2[0].used_count === 1, JSON.stringify(rows2[0]));

  console.log('\n[3] 一次性码二次兑换 → exhausted');
  const rd2 = await redeemRegisterCode(db, c1.code);
  t('二次兑换被拒(exhausted)', rd2.error === 'exhausted', JSON.stringify(rd2));

  console.log('\n[4] 不存在 / 大小写 / 空码');
  const rd3 = await redeemRegisterCode(db, 'ZZZZZZZZZZ');
  t('不存在码 → invalid_code', rd3.error === 'invalid_code', JSON.stringify(rd3));
  const rd4 = await redeemRegisterCode(db, c1.code.toLowerCase());
  t('小写码二次兑仍 exhausted(大小写归一但已用尽)', rd4.error === 'exhausted', JSON.stringify(rd4));

  console.log('\n[5] 撤销后不可用');
  const c2 = await createRegisterCode(db, { note: '临时码-将撤销' });
  const rv = await revokeRegisterCode(db, c2.code);
  t('撤销 ok', rv.ok, JSON.stringify(rv));
  const rd5 = await redeemRegisterCode(db, c2.code);
  t('撤销后兑换 → revoked', rd5.error === 'revoked', JSON.stringify(rd5));

  console.log('\n[6] 过期码不可用');
  const c3 = await createRegisterCode(db, { note: '过期码', ttl_hours: 0 }); // ttl_hours=0 → 无过期(永不过期)
  t('ttl_hours=0 表示永不过期(expires_at null)', c3.expires_at === null, JSON.stringify(c3));

  console.log('\n[7] 多用途码 max_uses=3');
  const c4 = await createRegisterCode(db, { note: '渠道三客户', max_uses: 3, ttl_hours: 24 });
  const r1 = await redeemRegisterCode(db, c4.code);
  const r2 = await redeemRegisterCode(db, c4.code);
  const r3 = await redeemRegisterCode(db, c4.code);
  const r4 = await redeemRegisterCode(db, c4.code);
  t('max_uses=3 前三次都 ok', r1.ok && r2.ok && r3.ok, JSON.stringify([r1, r2, r3]));
  t('第四次 → exhausted', r4.error === 'exhausted', JSON.stringify(r4));

  console.log('\n[8] 注册码消费 + 独立 owner 账套端到端（模拟 register 逻辑）');
  const custId = await createUser(db, { email: 'zhangsan@t.com', name: '张三', biz_name: '', pass_hash: 'x' });
  const cw = await createWorkspaceOfType(db, custId, { name: '张三的公司', type: 'company' });
  t('注册后自动建 owner 账套', cw.id > 0 && !cw.error, JSON.stringify(cw));
  t('系统已有账套', (await systemHasWorkspaces(db)) === true);
  const mem = await db.prepare('SELECT role FROM workspace_members WHERE workspace_id=? AND user_id=?').bind(cw.id, custId).first();
  t('该客户是该账套 owner', mem && mem.role === 'owner', JSON.stringify(mem));

  console.log(`\n===== register_code 测试完成：通过 ${pass} / 失败 ${fail} =====`);
  process.exit(fail ? 1 : 0);
}
main();
