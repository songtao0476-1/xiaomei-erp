// v3.43 冒烟：一句话开单「零跳转闭环」—— HTTP 全链路
// 就地建档 / 别名自学习 / 别名台账 / RBAC 拦截 / 边界
import { readFileSync, readdirSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import * as S from '../../worker/src/store.js';
import worker from '../../worker/src/index.js';

const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
const migDir = new URL('../../worker/schema_migrations/', import.meta.url);
const migs = readdirSync(migDir).filter((f) => /^\d\d\d_.*\.sql$/.test(f)).sort();

let pass = 0, fail = 0;
const t = (n, c, extra = '') => { if (c) { pass++; console.log(`  OK ${n}`); } else { fail++; console.log(`  FAIL ${n} ${extra}`); } };

const O = 78;
const env = (db) => ({ DB: db, ASSETS: { fetch: async () => new Response('nf', { status: 404 }) }, AI: null, AI_MODEL: '', AI_FALLBACK: '' });

async function api(e, method, path, payload, token) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = 'Bearer ' + token;
  const res = await worker.fetch(new Request('https://erp.mbbm.asia' + path, {
    method, headers, body: payload ? JSON.stringify(payload) : undefined,
  }), e);
  let data = null; try { data = await res.json(); } catch (err) { /* 非 JSON */ }
  return { status: res.status, data };
}

async function main() {
  const db = makeD1();
  applySql(db, schema);
  for (const f of migs) applySql(db, readFileSync(new URL(f, migDir), 'utf8'));
  const e = env(db);

  const uid = await S.createUser(db, { email: 'boss@mbbm.asia', name: '老板', biz_name: '', pass_hash: 'x' });
  db.prepare(`INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,created_at) VALUES(?,?,?,?,?,?,?)`)
    .bind(O, '松涛机械', 'company', uid, 'opened', Date.now(), Date.now()).run();
  db.prepare(`INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(?,?,?,?)`).bind(O, uid, 'owner', Date.now()).run();
  const token = await S.createSession(db, uid, O);
  const vUid = await S.createUser(db, { email: 'v2@mbbm.asia', name: '只读', biz_name: '', pass_hash: 'x' });
  db.prepare(`INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(?,?,?,?)`).bind(O, vUid, 'viewer', Date.now()).run();
  const vToken = await S.createSession(db, vUid, O);

  await S.createWarehouse(db, O, '总仓', '车间旁');
  const pF = await S.createProduct(db, O, { name: '液压滤芯', unit: '个', spec: 'HF-10', sale_price: 50, cost_price: 30 });
  await S.createProduct(db, O, { name: '滤芯总成', unit: '个', sale_price: 150, cost_price: 90 });
  await S.createParty(db, 'customers', O, { name: '张三机械厂', phone: '13800000000' });

  /* ============ [1] 基线：别名未绑 → 「滤芯」歧义 ============ */
  console.log('\n[1] 基线（无别名）');
  let r = await api(e, 'POST', '/api/ai/order-draft', { text: '给张三机械厂开一单：2个滤芯' }, token);
  t('解析接口 200', r.status === 200, JSON.stringify(r.data).slice(0, 200));
  t('「滤芯」判为歧义待挑', (r.data.items || [])[0].status === 'ambiguous', JSON.stringify(r.data.items));

  /* ============ [2] 鉴权与 RBAC ============ */
  console.log('\n[2] 鉴权 / RBAC');
  r = await api(e, 'POST', '/api/ai/order-draft/quick-create', { scope: 'product', name: '随便' }, '');
  t('未登录 quick-create → 401', r.status === 401, JSON.stringify(r.data));
  r = await api(e, 'POST', '/api/ai/order-draft/quick-create', { scope: 'product', name: '随便' }, vToken);
  t('viewer 建档 → 403', r.status === 403, JSON.stringify(r.data));
  r = await api(e, 'POST', '/api/ai/aliases', { scope: 'product', ref_id: pF, alias: '滤芯' }, vToken);
  t('viewer 记别名 → 403', r.status === 403, JSON.stringify(r.data));
  r = await api(e, 'POST', '/api/ai/aliases/forget', { scope: 'product', ref_id: pF, alias: '滤芯' }, vToken);
  t('viewer 忘别名 → 403', r.status === 403, JSON.stringify(r.data));

  /* ============ [3] 别名自学习：手动挑完后记住 ============ */
  console.log('\n[3] 别名自学习');
  r = await api(e, 'POST', '/api/ai/aliases', { scope: 'product', ref_id: pF, alias: '滤芯', raw: '滤芯' }, token);
  t('记别名 200 且 ok', r.status === 200 && r.data.ok === true, JSON.stringify(r.data));
  r = await api(e, 'GET', '/api/ai/aliases', null, token);
  t('台账可列出该条', r.status === 200 && (r.data.items || []).some((x) => x.alias === '滤芯' && Number(x.ref_id) === pF), JSON.stringify(r.data));
  r = await api(e, 'POST', '/api/ai/aliases', { scope: 'product', ref_id: pF, alias: 'x' }, token);
  t('单字别名被拒存 but 返回 ok:false', r.status === 200 && r.data.ok === false && r.data.skipped === 'alias_too_short', JSON.stringify(r.data));

  r = await api(e, 'POST', '/api/ai/order-draft', { text: '给张三机械厂开一单：2个滤芯' }, token);
  const it0 = (r.data.items || [])[0] || {};
  t('再解析：直接命中「液压滤芯」', it0.status === 'matched' && it0.product_name === '液压滤芯', JSON.stringify(it0));
  t('带 alias_hit 标记', it0.alias_hit === true, JSON.stringify(it0));

  /* ============ [4] 就地建档并回填 ============ */
  console.log('\n[4] 就地建档');
  r = await api(e, 'POST', '/api/ai/order-draft/quick-create',
    { scope: 'product', name: '液压油46#', alias: '液压油', raw: '液压油', unit: '箱', price: 380, type: 'sale' }, token);
  t('建档 200 created=true', r.status === 200 && r.data.created === true, JSON.stringify(r.data));
  t('返回 id/售价/单位', Number(r.data.sale_price) === 380 && r.data.unit === '箱' && r.data.id > 0, JSON.stringify(r.data));
  t('口述名已记入别名', r.data.alias_saved === true, JSON.stringify(r.data));

  r = await api(e, 'POST', '/api/ai/order-draft', { text: '给张三机械厂开一单：3箱 液压油' }, token);
  const it1 = (r.data.items || [])[0] || {};
  t('建档后一句话即命中新商品', it1.status === 'matched' && it1.product_name === '液压油46#', JSON.stringify(it1));
  t('售价自动带出 380', Number(it1.price) === 380, JSON.stringify(it1));

  r = await api(e, 'POST', '/api/ai/order-draft/quick-create', { scope: 'customer', name: '李四修理厂', alias: '李四', raw: '李四' }, token);
  t('就地新建客户', r.status === 200 && r.data.created === true, JSON.stringify(r.data));
  r = await api(e, 'POST', '/api/ai/order-draft', { text: '给李四开一单：1箱 液压油' }, token);
  t('新客户别名命中', !!(r.data.party && r.data.party.name === '李四修理厂'), JSON.stringify(r.data.party));

  r = await api(e, 'POST', '/api/ai/order-draft/quick-create', { scope: 'supplier', name: '华兴液压设备', alias: '华兴设备', raw: '华兴设备' }, token);
  t('就地新建供应商', r.status === 200 && r.data.created === true, JSON.stringify(r.data));

  /* ============ [5] 边界 ============ */
  console.log('\n[5] 边界');
  r = await api(e, 'POST', '/api/ai/order-draft/quick-create', { scope: 'product', name: '' }, token);
  t('空名 → 400', r.status === 400, JSON.stringify(r.data));
  r = await api(e, 'POST', '/api/ai/order-draft/quick-create', { scope: 'robot', name: 'x' }, token);
  t('非法 scope → 400', r.status === 400, JSON.stringify(r.data));
  r = await api(e, 'POST', '/api/ai/order-draft/quick-create', { scope: 'product', name: '液压油46#' }, token);
  t('同名商品复用不重复建', r.status === 200 && r.data.created === false, JSON.stringify(r.data));

  /* ============ [6] 忘掉别名 → 回到歧义 ============ */
  console.log('\n[6] 忘记别名');
  r = await api(e, 'POST', '/api/ai/aliases/forget', { scope: 'product', ref_id: pF, alias: '滤芯' }, token);
  t('忘记接口 200 ok', r.status === 200 && r.data.ok === 1, JSON.stringify(r.data));
  r = await api(e, 'POST', '/api/ai/order-draft', { text: '给张三机械厂开一单：2个滤芯' }, token);
  t('忘掉后回到歧义（不误命中）', (r.data.items || [])[0].status === 'ambiguous', JSON.stringify(r.data.items));
  r = await api(e, 'GET', '/api/ai/aliases?scope=product', null, token);
  t('scope 过滤生效', r.status === 200 && (r.data.items || []).every((x) => x.scope === 'product') && !(r.data.items || []).some((x) => x.alias === '滤芯'), JSON.stringify(r.data.items));

  console.log(`\n===== v3.43 冒烟：${pass} 通过 / ${fail} 失败 =====`);
  if (fail) process.exitCode = 1;
}
main();
