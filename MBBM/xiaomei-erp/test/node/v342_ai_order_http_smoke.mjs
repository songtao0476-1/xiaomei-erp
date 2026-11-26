// v3.42 冒烟：AI 一句话开单 —— HTTP 全链路（鉴权 → 解析草稿 → 确认落库 → RBAC 拦截 → 边界）
import { readFileSync, readdirSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import * as S from '../../worker/src/store.js';
import worker from '../../worker/src/index.js';

const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
const migDir = new URL('../../worker/schema_migrations/', import.meta.url);
const migs = readdirSync(migDir).filter((f) => /^\d\d\d_.*\.sql$/.test(f)).sort();

let pass = 0, fail = 0;
const t = (n, c, extra = '') => { if (c) { pass++; console.log(`  OK ${n}`); } else { fail++; console.log(`  FAIL ${n} ${extra}`); } };

const O = 77;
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
  const vUid = await S.createUser(db, { email: 'v@mbbm.asia', name: '只读', biz_name: '', pass_hash: 'x' });
  db.prepare(`INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(?,?,?,?)`).bind(O, vUid, 'viewer', Date.now()).run();
  const vToken = await S.createSession(db, vUid, O);

  const wid = await S.createWarehouse(db, O, '总仓', '车间旁');
  await S.createProduct(db, O, { name: '液压滤芯', unit: '个', spec: 'HF-10', sale_price: 50, cost_price: 30 });
  await S.createProduct(db, O, { name: '轴承 6204', unit: '件', sale_price: 8.5, cost_price: 5 });
  await S.createParty(db, 'customers', O, { name: '张三机械厂', phone: '13800000000' });

  // 1) 鉴权
  let r = await api(e, 'POST', '/api/ai/order-draft', { text: '给张三机械厂开一单' }, '');
  t('未登录访问解析接口 → 401', r.status === 401, JSON.stringify(r.data));

  // 2) 解析（销售口语句）
  const raw = '给张三机械厂开一单：2个液压滤芯 单价50，4件轴承6204';
  r = await api(e, 'POST', '/api/ai/order-draft', { text: raw }, token);
  t('POST /api/ai/order-draft 已注册且 200', r.status === 200, JSON.stringify(r.data).slice(0, 220));
  const d = r.data || {};
  t('口语句识别为销售单', d.type === 'sale', d.type);
  t('客户「张三机械厂」命中客户档案', !!(d.party && d.party.id), JSON.stringify(d.party));
  t('商品「液压滤芯」匹配且数量 2', (d.items || []).some((x) => x.status === 'matched' && Number(x.qty) === 2), JSON.stringify(d.items));
  t('「单价50」被认作手填价，未污染商品名', (d.items || []).some((x) => Number(x.price) === 50 && x.price_source === 'user'), JSON.stringify((d.items || []).map((x) => [x.name, x.price, x.price_source])));
  t('规则引擎兜底（无 AI 绑定也能用）', d.engine === 'rule', d.engine);
  t('返回仓库候选供确认', Array.isArray(d.warehouses) && d.warehouses.length > 0, JSON.stringify(d.warehouses));
  t('每行可提交性明确（matched 必带 product_id，其余不落库）',
    (d.items || []).every((x) => (x.status === 'matched' ? !!x.product_id : true)), JSON.stringify(d.items));

  // 3) 确认 → 落库（草稿单）
  const items = (d.items || []).filter((x) => x.status === 'matched' && x.product_id)
    .map((x) => ({ product_id: x.product_id, qty: Number(x.qty), price: Number(x.price), unit: x.unit || '' }));
  r = await api(e, 'POST', '/api/ai/order-draft/commit', { type: 'sale', warehouse_id: wid, party_id: d.party.id, items, note: 'AI 一句话开单' }, token);
  t('确认草稿 → 返回单号与合计', r.status === 200 && r.data && r.data.code && r.data.total > 0, JSON.stringify(r.data));
  const so = db.q(`SELECT status,total,customer_id,warehouse_id,note FROM sales_orders WHERE owner=? ORDER BY id DESC LIMIT 1`, O)[0];
  t('落库为草稿单 draft（不自动过账）', so && so.status === 'draft', JSON.stringify(so));
  t('客户/仓库归属正确写入', so && so.customer_id === d.party.id && so.warehouse_id === wid, JSON.stringify(so));
  const soId = db.q(`SELECT id FROM sales_orders WHERE owner=? ORDER BY id DESC LIMIT 1`, O)[0].id;
  t('明细行数与提交一致', db.q(`SELECT COUNT(*) c FROM sales_items WHERE order_id=?`, soId)[0].c === items.length);
  t('草稿不动库存：无出入库流水', db.q(`SELECT COUNT(*) c FROM stock_logs WHERE owner=?`, O)[0].c === 0);
  t('草稿单可被销售列表查到', db.q(`SELECT COUNT(*) c FROM sales_orders WHERE owner=? AND status='draft'`, O)[0].c === 1);

  // 3b) 衔接既有流程：AI 草稿 → 人工确认 → 过账扣库存（证明不是"孤岛功能"）
  r = await api(e, 'POST', `/api/sales/${soId}/confirm`, { force: true }, token);
  t('AI 开的草稿单可直接走既有确认流程过账', r.status === 200 && r.data && r.data.ok === true, JSON.stringify(r.data));
  t('确认后单据状态转为 confirmed', db.q(`SELECT status FROM sales_orders WHERE id=?`, soId)[0].status === 'confirmed');
  t('确认后产生出入库流水（真正影响库存）', db.q(`SELECT COUNT(*) c FROM stock_logs WHERE owner=?`, O)[0].c >= items.length);

  // 4) RBAC：只读成员被拦
  r = await api(e, 'POST', '/api/ai/order-draft/commit', { type: 'sale', warehouse_id: wid, items }, vToken);
  t('只读成员提交 → 403 拦截', r.status === 403, JSON.stringify(r.data));

  // 5) 采购口语句识别
  r = await api(e, 'POST', '/api/ai/order-draft', { text: '向华兴液压采购 十箱 液压油46# 每箱380元' }, token);
  t('采购口语句识别为采购单', r.status === 200 && r.data && r.data.type === 'purchase', JSON.stringify(r.data && r.data.type));
  t('中文数字「十箱」解析为数量 10', (r.data.items || []).some((x) => Number(x.qty) === 10), JSON.stringify(r.data.items));
  t('供应商「华兴液压」未建档 → 给出待建提示而非报错', !!(r.data.party_query) && (r.data.warnings || []).length >= 0, JSON.stringify(r.data.party_query));

  // 6) 边界
  r = await api(e, 'POST', '/api/ai/order-draft', { text: '   ' }, token);
  t('空文本被拒（400）', r.status === 400, JSON.stringify(r.data));
  r = await api(e, 'POST', '/api/ai/order-draft/commit', { type: 'sale', items }, token);
  t('缺仓库提交被拒（400）', r.status === 400, JSON.stringify(r.data));
  r = await api(e, 'POST', '/api/ai/order-draft/commit', { type: 'sale', warehouse_id: wid, items: [] }, token);
  t('明细为空提交被拒（400）', r.status === 400, JSON.stringify(r.data));

  // 7) 前端接入（静态断言，防"后端有接口前端没入口"）
  const HTML = readFileSync(new URL('../../web/index.html', import.meta.url), 'utf8');
  t('前端 AI 页含「一句话开单」入口卡片', HTML.includes('一句话开单'));
  t('前端调用解析接口 /api/ai/order-draft', HTML.includes('/api/ai/order-draft') && HTML.includes("post('/api/ai/order-draft'"));
  t('前端调用确认接口 /api/ai/order-draft/commit', HTML.includes("post('/api/ai/order-draft/commit'"));
  t('草稿交互函数齐备（渲染/改数/选品/提交）',
    ['aiOrderCardHTML', 'aiOrderParse', 'aiOrderRenderDraft', 'aiOrderPick', 'aiOrderSet', 'aiOrderCommit'].every((f) => HTML.includes('function ' + f)));
  t('未匹配明细不落库（提交前按 matched 过滤）', HTML.includes("x.status==='matched'&&x.product_id"));

  console.log(`\n===== v3.42 一句话开单 HTTP 全链路：通过 ${pass} / 失败 ${fail} =====`);
  if (fail) process.exitCode = 1;
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
