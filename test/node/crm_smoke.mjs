// CRM v4.0 冒烟测试：迁移叠加 + 客户360 / 跟进 / 线索 / 商机 / 概览
// 运行：node --experimental-sqlite test/node/crm_smoke.mjs
import { readFileSync, readdirSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import * as S from '../../worker/src/store.js';

const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
const migDir = new URL('../../worker/schema_migrations/', import.meta.url);
const migs = readdirSync(migDir).filter(f => /^\d\d\d_.*\.sql$/.test(f)).sort();
console.log('migrations:', migs.join(', '));

let pass = 0, fail = 0;
function t(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} ${extra}`); }
}

async function main() {
  const db = makeD1();
  applySql(db, schema);
  for (const f of migs) {
    const sql = readFileSync(new URL(f, migDir), 'utf8');
    applySql(db, sql);
  }
  const OWNER = 42;

  // 造客户基础数据
  db.prepare(`INSERT INTO customers(owner,name,contact,phone,note) VALUES(?,?,?,?,?)`).bind(OWNER, '测试农机行', '张三', '13800000001', '').run();
  const cid = Number(db.prepare(`SELECT last_insert_rowid() AS id`).first().id);

  // 1) 增强字段 + 客户列表聚合
  await S.crmUpdateCustomer(db, OWNER, cid, { source: '地推', industry: '农机销售', region: '华北', level: 'A', credit_limit: 50000, sales_owner: '老李', next_follow_at: Date.now() + 86400000 });
  let list = await S.crmCustomerList(db, OWNER, '');
  t('客户列表增强列写入', list.length === 1 && list[0].level === 'A' && list[0].credit_limit === 50000 && list[0].source === '地推', JSON.stringify(list[0]));
  list = await S.crmCustomerList(db, OWNER, '张三');
  t('客户列表搜索命中(contact)', list.length === 1, JSON.stringify(list.map(x => ({ name: x.name, contact: x.contact }))));

  // 2) 跟进记录 + 时间线 + 删除
  await S.addCustomerActivity(db, OWNER, cid, { kind: 'call', content: '电话沟通报价', next_follow_at: Date.now() + 86400000, created_by: 1 });
  await S.addCustomerActivity(db, OWNER, cid, { kind: 'visit', content: '上门拜访', created_by: 1 });
  let acts = await S.listCustomerActivities(db, OWNER, cid);
  t('跟进写入(2条降序)', acts.length === 2 && acts[0].content === '上门拜访', JSON.stringify(acts.map(a => a.content)));
  await S.deleteCustomerActivity(db, OWNER, acts[1].id);
  t('跟进删除', (await S.listCustomerActivities(db, OWNER, cid)).length === 1);

  // 3) 客户 360 详情
  const det = await S.crmCustomerDetail(db, OWNER, cid);
  t('360详情含档案+活动+商机+余额', det && det.level === 'A' && det.activities.length === 1 && Array.isArray(det.opportunities) && det.balance.hasOwnProperty('due'), JSON.stringify({ k: Object.keys(det).slice(0, 12) }));

  // 4) 线索：新增/更新/转客户
  const l1 = await S.createLead(db, OWNER, { name: '线索客户甲', phone: '139', source: '展会', note: '高意向', status: 'new', created_by: 1 });
  await S.updateLead(db, OWNER, l1.id, { name: '线索客户甲', phone: '139', source: '展会', note: '改备注', status: 'contacting' });
  let leads = await S.listLeads(db, OWNER);
  t('线索新增+更新', leads.length === 1 && leads[0].status === 'contacting' && leads[0].note === '改备注');
  const conv = await S.convertLeadToCustomer(db, OWNER, l1.id, { contact: '甲' });
  t('线索转客户', conv.id && conv.id !== cid);
  const conv2 = await S.convertLeadToCustomer(db, OWNER, l1.id, {});
  t('重复转客户查重拦截', conv2.error === 'duplicate_customer');

  // 5) 商机：新增/更新阶段
  const o1 = await S.createOpportunity(db, OWNER, { customer_id: cid, name: '整机大单', stage: 'qualify', amount: 120000, expect_close_at: '2026-12-31', win_rate: 0.3, note: '', created_by: 1 });
  await S.updateOpportunity(db, OWNER, o1.id, { customer_id: cid, name: '整机大单', stage: 'won', amount: 120000, expect_close_at: '2026-12-31', win_rate: 0.3, note: '' });
  let opps = await S.listOpportunities(db, OWNER);
  t('商机新增+赢单', opps.length === 1 && opps[0].stage === 'won' && opps[0].closed_at !== null && opps[0].customer_name === '测试农机行', JSON.stringify(opps[0]));

  // 6) 概览：客户分层/应收/待跟进/线索/商机漏斗
  // 造一笔已确认销售单（未结算 -> 应收）
  db.prepare(`INSERT INTO sales_orders(owner,customer_id,warehouse_id,code,total,settle,status,created_at) VALUES(?,?,?,?,?,?,?,?)`)
    .bind(OWNER, cid, 1, 'SA-TEST-1', 1000, 0, 'confirmed', Date.now() - 40 * 86400000).run();
  const ov = await S.crmOverview(db, OWNER);
  t('概览-客户总数', ov.customers.total === 2, JSON.stringify(ov));
  t('概览-等级A=1', (ov.customers.by_level.A || 0) === 1);
  t('概览-应收客户数', ov.customers.receivable === 1);
  t('概览-超期客户数(30天未清)', ov.customers.overdue === 1);
  t('概览-活跃线索=0', ov.leads.active === 0);
  t('概览-商机漏斗won', (ov.funnel.won || {}).cnt === 1);

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error('FATAL', e); process.exit(1); });
