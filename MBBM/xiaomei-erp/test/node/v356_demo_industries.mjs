// v3.56 全行业模板演示自测：20 个行业模板逐一进入 / 切换，校验演示数据完整且随行业对应
// 运行： node test/node/v356_demo_industries.mjs
import { readFileSync, readdirSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';

const worker = (await import(new URL('../../worker/src/index.js', import.meta.url))).default;
const db = makeD1();
applySql(db, readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8'));
const migDir = new URL('../../worker/schema_migrations/', import.meta.url);
for (const f of readdirSync(migDir).filter((x) => x.endsWith('.sql')).sort()) applySql(db, readFileSync(new URL(f, migDir), 'utf8'));

const ENV = {
  DB: db,
  ASSETS: { fetch: async () => new Response('', { status: 404 }) },
  REALTIME: { idFromName: (n) => n, get: () => ({ fetch: async () => new Response('{}') }) },
  JWT_SECRET: 'test-secret',
};
const ctx = { waitUntil() {}, passThroughOnException() {} };
let TOKEN = '';
async function api(method, path, bodyObj, token) {
  const headers = { 'content-type': 'application/json' };
  const tk = token ?? TOKEN;
  if (tk) headers.authorization = 'Bearer ' + tk;
  const res = await worker.fetch(new Request('https://erp.test' + path, { method, headers, body: bodyObj === undefined ? undefined : JSON.stringify(bodyObj) }), ENV, ctx);
  let j = null; try { j = await res.json(); } catch (e) { j = null; }
  return { status: res.status, body: j };
}
const rowsOf = (r) => (r.body && (r.body.rows || r.body.items)) || [];

let pass = 0, fail = 0;
const ok = (c, msg, extra) => { if (c) { pass++; } else { fail++; console.log(`  ❌ ${msg} ${extra ?? ''}`); } };

const meta = await api('GET', '/api/demo');
const INDUSTRIES = meta.body.industries || [];
console.log(`===== v3.56 全行业模板巡检（${INDUSTRIES.length} 个模板）=====\n`);
ok(meta.body.enabled === true, '演示入口默认开启（ERP_DEMO 未置 0）');
ok(INDUSTRIES.length >= 20, `行业模板数 ${INDUSTRIES.length} >= 20`, INDUSTRIES.length);

const ent = await api('POST', '/api/demo/enter', {});
ok(ent.status === 200 && ent.body.ok === true, '一键进入演示成功');
const login = await api('POST', '/api/auth/login', { username: 'mbbm', password: '1234' });
TOKEN = login.body.token;
ok(!!TOKEN, '演示账号 mbbm/1234 可登录');

const seen = new Set();
const sigs = [];
console.log('行业模板 | 商品 | 分类 | 销售单 | 凭证 | 试算平衡 | 资产负债表 | 库存 | 首商品');
for (const ind of INDUSTRIES) {
  const sw = await api('POST', '/api/demo/industry', { industry: ind });
  const c = sw.body.counts || {};
  TOKEN = login.body.token || TOKEN;
  const prods = rowsOf(await api('GET', '/api/products?pageSize=200'));
  const tb = await api('GET', '/api/reports/trial-balance');
  const bs = await api('GET', '/api/reports/balance-sheet');
  const inv = await api('GET', '/api/inventory?pageSize=200');
  const invRows = rowsOf(inv);
  const vou = await api('GET', '/api/vouchers');
  const vRows = (vou.body && (vou.body.rows || vou.body)) || [];
  const balanced = tb.body && (tb.body.balanced === true || tb.body.tb_balanced === true || (tb.body.debit_total !== undefined && tb.body.debit_total === tb.body.credit_total));
  const names = prods.map((p) => p.name);
  const sig = names.slice().sort().join('|');
  if (sig) seen.add(sig);
  sigs.push({ ind, sig, first: names[0] || '—' });

  ok(sw.status === 200 && sw.body.industry === ind, `[${ind}] 切换接口返回 200 且行业一致`, sw.body && sw.body.error);
  ok(prods.length >= 5, `[${ind}] 商品数 ${prods.length} >= 5`);
  ok(vRows.length >= 5, `[${ind}] 凭证数 ${vRows.length} >= 5`);
  ok(balanced === true, `[${ind}] 试算平衡表平衡`, tb.body && tb.body.error);
  ok(bs.status === 200, `[${ind}] 资产负债表 200`);
  ok(inv.status === 200 && invRows.length > 0, `[${ind}] 库存接口返回 ${invRows.length} 条`);
  ok(!(sw.body.warnings || []).length, `[${ind}] 无 seed 警告`, JSON.stringify(sw.body.warnings || []));

  console.log(`${ind} | ${prods.length} | ${c.categories ?? '-'} | ${c.sales ?? '-'} | ${vRows.length} | ${balanced ? 'OK' : 'X'} | ${bs.status} | ${invRows.length} | ${names[0] || '—'}`);
}

console.log('');
ok(seen.size >= Math.ceil(INDUSTRIES.length * 0.6), `行业间商品清单存在差异（互不相同的集合 ${seen.size}/${INDUSTRIES.length}）`);
console.log(`不同商品清单集合数：${seen.size} / ${INDUSTRIES.length}`);
console.log(`\n===== 结果：通过 ${pass} / 失败 ${fail} =====`);
process.exit(fail ? 1 : 0);
