// CRM v4.0 冒烟测试：迁移叠加 + 客户360 / 跟进 / 线索 / 商机 / 概览
// 运行：node --experimental-sqlite test/node/crm_smoke.mjs
import { readFileSync, readdirSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import * as S from '../../worker/src/store.js';
import { moduleOfPath } from '../../worker/src/moduleGate.js';
import { renderStatementHtml } from '../../worker/src/statementRender.js';
import { renderShareHtml, renderPrintShareHtml } from '../../worker/src/shareRender.js';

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
  // P2-5：已 converted 的线索再转，错误码应为 lead_already_converted（不再是笼统的同名客户）
  t('重复转客户查重拦截', conv2.error === 'lead_already_converted', JSON.stringify(conv2));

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

  // 7) v4.x 缺陷回归：P1-1 商机阶段白名单 / P1-2 删除 0 行 / 前后端阶段字典一致
  const bad = await S.createOpportunity(db, OWNER, { customer_id: cid, name: '非法阶段商机', stage: 'bogus', amount: 1 });
  t('P1-1 新增商机拒绝非法阶段', bad.error === 'invalid_stage', JSON.stringify(bad));
  const o2 = await S.createOpportunity(db, OWNER, { customer_id: cid, name: '提案商机', stage: 'proposal', amount: 100, win_rate: 0.5, created_by: 1 });
  t('P1-1 proposal 阶段可正常落库', !!o2.id, JSON.stringify(o2));
  await S.updateOpportunity(db, OWNER, o2.id, { customer_id: cid, name: '提案商机', amount: 100, win_rate: 0.5, note: '只改备注' });
  const o2x = (await S.listOpportunities(db, OWNER)).find(o => o.id === o2.id);
  t('P1-1 编辑未传阶段保持原阶段(proposal)', !!o2x && o2x.stage === 'proposal', JSON.stringify(o2x));
  const badUp = await S.updateOpportunity(db, OWNER, o2.id, { customer_id: cid, name: '提案商机', stage: 'bogus' });
  t('P1-1 编辑传非法阶段被拒', badUp.error === 'invalid_stage', JSON.stringify(badUp));
  const delZero = await S.deleteCustomerActivity(db, OWNER, 999999);
  t('P1-2 删除不存在跟进返回 changes=0', delZero && delZero.changes === 0, JSON.stringify(delZero));
  const delOppZero = await S.deleteOpportunity(db, OWNER, 999999);
  t('P2-6 删除不存在商机返回 changes=0', delOppZero && delOppZero.changes === 0, JSON.stringify(delOppZero));
  const html = readFileSync(new URL('../../web/index.html', import.meta.url), 'utf8');
  const feKeys = [...((html.match(/const CRM_STAGE_DEF=\[([\s\S]*?)\];/) || [, ''])[1]).matchAll(/k:'([^']+)'/g)].map(m => m[1]);
  t('P1-1 阶段字典前后端一致', feKeys.join(',') === S.CRM_OPP_STAGES.join(','), JSON.stringify({ feKeys, be: S.CRM_OPP_STAGES }));

  // 8) 复测残留缺陷回归：P1-1b 未识别阶段不得回传 / P2-2b 软删客户过滤 / SIDE-1 行内编辑兜底
  const saveOppSrc = (html.match(/async function saveOpp\(e\)\{([\s\S]*?)\n\}/) || [, ''])[1];
  const stageCond = (saveOppSrc.match(/if\((!CRM_STAGE_DEF[\s\S]*?)\)\{?delete body\.stage/) || [, ''])[1];
  const dropsStage = v => new Function('CRM_STAGE_DEF', 'body', `return (${stageCond})`)(feKeys.map(k => ({ k })), { stage: v });
  t('P1-1b 字典外阶段不回传后端(视作不修改)',
    !!stageCond && dropsStage('legacy_stage_x') === true && dropsStage('') === true && dropsStage('proposal') === false,
    JSON.stringify({ stageCond, x: dropsStage('legacy_stage_x'), ok: dropsStage('proposal') }));
  // 阶段被丢弃时成交日必须一并丢弃，否则会向后端回传无阶段对应的 closed_at
  t('P1-1b 阶段丢弃时成交日一并丢弃', /delete body\.stage;delete body\.closed_at/.test(saveOppSrc), saveOppSrc.slice(0, 120));

  // P1-1b 后端：显式 stage 才校验白名单；未传 stage 必须保留历史字典外阶段原值，其它字段可正常保存
  db.prepare(`INSERT INTO customer_opportunities(owner,customer_id,name,stage,amount,expect_close_at,win_rate,note,created_at,created_by) VALUES(?,?,?,?,?,?,?,?,?,?)`)
    .bind(OWNER, cid, '历史未知阶段商机', 'legacy_stage_x', 10000, '', 0.3, '基线备注', Date.now(), 1).run();
  const lgId = Number(db.prepare(`SELECT last_insert_rowid() AS id`).first().id);
  const lgUp = await S.updateOpportunity(db, OWNER, lgId, { customer_id: cid, name: '历史未知阶段商机', amount: 10000, win_rate: 0.3, note: '只改备注' });
  const lgRow = db.prepare(`SELECT stage, note FROM customer_opportunities WHERE id=?`).bind(lgId).first();
  t('P1-1b 未识别阶段商机不传 stage 可正常保存', lgUp && lgUp.ok === true && lgRow.stage === 'legacy_stage_x' && lgRow.note === '只改备注', JSON.stringify({ lgUp, lgRow }));
  t('P1-1b 未识别阶段商机显式传非法 stage 仍被拒', (await S.updateOpportunity(db, OWNER, lgId, { customer_id: cid, name: '历史未知阶段商机', stage: 'bogus' })).error === 'invalid_stage');
  t('P1-1b 显式传合法 stage 可正常升级', (await S.updateOpportunity(db, OWNER, lgId, { customer_id: cid, name: '历史未知阶段商机', stage: 'quote' })).ok === true && db.prepare(`SELECT stage FROM customer_opportunities WHERE id=?`).bind(lgId).first().stage === 'quote');

  db.prepare(`INSERT INTO customers(owner,name,contact,phone,note,deleted_at) VALUES(?,?,?,?,?,?)`).bind(OWNER, '软删客户乙', '李四', '13800000002', '', null).run();
  const cid2 = Number(db.prepare(`SELECT last_insert_rowid() AS id`).first().id);
  const totalBefore = (await S.crmOverview(db, OWNER)).customers.total;
  const listBefore = await S.crmCustomerList(db, OWNER, '');
  t('P2-2b 软删客户前可被列表查到', totalBefore >= 2 && listBefore.map(x => Number(x.id)).includes(cid2), JSON.stringify({ totalBefore }));
  const delCus = await S.softDeleteParty(db, 'customers', OWNER, cid2);
  t('P2-2b 软删客户成功', !!(delCus && delCus.ok === true), JSON.stringify(delCus));
  const listAfterDel = await S.crmCustomerList(db, OWNER, '');
  t('P2-2b CRM客户列表过滤软删客户', !listAfterDel.some(x => Number(x.id) === cid2), JSON.stringify(listAfterDel.map(x => x.id)));
  const searchAfterDel = await S.crmCustomerList(db, OWNER, '软删客户乙');
  t('P2-2b CRM列表搜索同样过滤软删客户', searchAfterDel.length === 0, JSON.stringify(searchAfterDel.map(x => x.name)));
  t('P2-2b 软删客户 360 详情返回 null', (await S.crmCustomerDetail(db, OWNER, cid2)) === null);
  t('P2-2b 概览客户总数已扣减软删客户', (await S.crmOverview(db, OWNER)).customers.total === totalBefore - 1, JSON.stringify({ totalBefore, now: (await S.crmOverview(db, OWNER)).customers.total }));

  const editPartySrc = (html.match(/async function editParty\(type,id\)\{([\s\S]*?)\n\}/) || [, ''])[1];
  t('SIDE-1 行内编辑缓存缺失时按 id 取详情并兜底提示',
    /await get\(/.test(editPartySrc) && /openPartyModal\(type,p\)/.test(editPartySrc) && /toastErr\('未找到该单位/.test(editPartySrc),
    editPartySrc.slice(0, 200));

  // ============ P3 收尾（体验/口径）============
  // ---- P3-1 已赢单商机卡片显示实际成交日 closed_at，而非「预计成交」----
  const oppCardSrc = (html.match(/const done=\(o\.stage==='won'\|\|o\.stage==='lost'\);([\s\S]{0,600}?)\)\(\)\}/) || [, ''])[1];
  t('P3-1 商机卡片按阶段区分成交/丢单并取 closed_at',
      /o\.closed_at/.test(oppCardSrc) && /fmtDay\(o\.closed_at\)/.test(oppCardSrc) && /成交/.test(oppCardSrc),
      oppCardSrc.slice(0, 160));
  t('P3-1 已关闭商机不再无条件显示「预计…成交」',
      !/<div[^>]*>预计\$\{esc\(o\.expect_close_at\)\}成交<\/div>/.test(html) || /无实际成交日记录/.test(html));
  const wonRows = db.prepare(`SELECT id, stage, closed_at FROM customer_opportunities WHERE id=?`).bind(lgId).first();
  await S.updateOpportunity(db, OWNER, lgId, { customer_id: cid, name: '历史未知阶段商机', stage: 'won', amount: 10000 });
  const wonRow = db.prepare(`SELECT stage, closed_at FROM customer_opportunities WHERE id=?`).bind(lgId).first();
  const oppList = await S.listOpportunities(db, OWNER);
  const oppRow2 = (oppList || []).find(x => Number(x.id) === Number(lgId)) || {};
  t('P3-1 赢单写入 closed_at 且列表接口带回该字段',
      wonRow.stage === 'won' && Number(wonRow.closed_at) > 0 && Number(oppRow2.closed_at) === Number(wonRow.closed_at),
      JSON.stringify({ wonRow, oppClosed: oppRow2.closed_at }));

  // ---- P3-2 禁用模块接口不再被 CRM 切页请求（前端预判 + 后端门禁同口径）----
  const ensureBaseSrc = (html.match(/async function ensureBase\(\)\{([\s\S]*?)\n\}/) || [, ''])[1];
  t('P3-2 基础缓存按模块开关预判，products 未启用不再请求 /api/categories、/api/products',
      /featureOn\('products'\)/.test(ensureBaseSrc) && (ensureBaseSrc.match(/featureOn\('products'\)/g) || []).length >= 2,
      ensureBaseSrc.slice(0, 200));
  t('P3-2 仓库缓存按 inventory 模块预判', /featureOn\('inventory'\)/.test(ensureBaseSrc));
  const mp = q => (moduleOfPath(q) || {}).module;
  t('P3-2 前端 feature id 与后端模块 id 同口径（products / inventory）',
      mp('/api/products') === 'products' && mp('/api/warehouses') === 'inventory' && mp('/api/categories') === 'products',
      JSON.stringify({ p: mp('/api/products'), w: mp('/api/warehouses'), c: mp('/api/categories') }));

  // ---- P3-3 短链/二维码域名取实际请求地址，不再硬编码 erp.mbbm.asia ----
  db.prepare(`INSERT INTO workspaces(name,type,owner_user_id,status,created_at) VALUES(?,?,?,?,?)`).bind('P3测试账套', 'company', OWNER, 'opened', Date.now()).run();
  const p3ws = Number(db.prepare(`SELECT last_insert_rowid() AS id`).first().id);
  db.prepare(`INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(?,?,?,?)`).bind(p3ws, OWNER, 'owner', Date.now()).run();
  const invBase = await S.createInvite(db, p3ws, OWNER, { role: 'operator', baseUrl: 'http://127.0.0.1:8788' });
  const invNoBase = await S.createInvite(db, p3ws, OWNER, { role: 'operator' });
  t('P3-3 邀请链接使用调用方实际域名', String(invBase.url).startsWith('http://127.0.0.1:8788/?invite='), String(invBase.url));
  t('P3-3 未传域名时不拼接 erp.mbbm.asia（回退相对路径）',
      !String(invNoBase.url).includes('erp.mbbm.asia') && String(invNoBase.url).startsWith('/?invite='), String(invNoBase.url));
  // 对账单渲染：用最小 st 结构验证页脚 host 跟随 pageUrl（其余渲染分支不参与断言）
  let stHtml = '';
  try {
    stHtml = renderStatementHtml({
      workspace: { name: 'P3测试账套' }, generated_at: Date.now(), direction: '应收',
      party: { name: 'P3对账单位' }, total: 0, settled: 0, return_total: 0, due: 0,
      order_count: 0, rows: [], orders: [],
    }, 'http://127.0.0.1:8788/statement/s/abc');
  } catch (e) { stHtml = 'RENDER_THROW:' + e.message; }
  t('P3-3 对账单页脚域名取当前请求 host 且不含硬编码域名',
      stHtml.includes('127.0.0.1:8788') && !stHtml.includes('erp.mbbm.asia'), stHtml.slice(0, 120));
  const shareSrcFile = readFileSync(new URL('../../worker/src/shareRender.js', import.meta.url), 'utf8');
  const stSrcFile = readFileSync(new URL('../../worker/src/statementRender.js', import.meta.url), 'utf8');
  t('P3-3 渲染层源码已无 erp.mbbm.asia 硬编码',
      !shareSrcFile.includes('erp.mbbm.asia') && !stSrcFile.includes('erp.mbbm.asia'));
  t('P3-3 分享页/打印分享页域名按 pageUrl 推导',
      /P3_HOST/.test(shareSrcFile) && /renderPrintShareHtml\(t, pageUrl = ''\)/.test(shareSrcFile));

  // ---- P3-4 新增客户后 CRM 列表即时刷新（保存 → 重绘 → 重拉 crmData 链路完整）----
  const savePartySrc = (html.match(/async function saveParty\(e,type\)\{([\s\S]*?)\n\}/) || [, ''])[1];
  const refreshSrc = (html.match(/async function refreshPartiesPage\(\)\{([\s\S]*?)\n\}/) || [, ''])[1];
  const renderCrmSrc = (html.match(/async function renderCrm\(\)\{([\s\S]*?)\n\}/) || [, ''])[1];
  t('P3-4 保存客户后 await 重绘往来页',
      /await refreshPartiesPage\(\)/.test(savePartySrc), savePartySrc.slice(-160));
  t('P3-4 CRM 页重绘走 renderCrm（重进数据源）',
      /state\.page==='crm'/.test(refreshSrc) && /return renderCrm\(\)/.test(refreshSrc), refreshSrc.slice(0, 160));
  t('P3-4 renderCrm 重拉 /api/crm/customers 并覆盖 crmData.customers',
      /get\('\/api\/crm\/customers'\)/.test(renderCrmSrc) && /crmData=\{[\s\S]*customers:/.test(renderCrmSrc));
  const newCid = Number(db.prepare(`INSERT INTO customers(owner,name,contact,phone,note) VALUES(?,?,?,?,?)`).bind(OWNER, 'P3-4新客户', '李四', '13900000002', '').run().meta?.last_row_id ?? 0);
  const afterAdd = await S.crmCustomerList(db, OWNER, 'P3-4新客户');
  t('P3-4 新建客户立即出现在 CRM 客户列表数据源中', afterAdd.length === 1 && afterAdd[0].name === 'P3-4新客户', JSON.stringify(afterAdd.map(x => x.name)));

  // ---- P4-1 客户重名拦截（duplicate_customer 三端一致）----
  const dupA = await S.createParty(db, 'customers', OWNER, { name: '重名客户甲', contact: '张三', phone: '13700000001', note: '' });
  t('P4-1 新增客户成功', Number(dupA) > 0, String(dupA));
  const dupHit = await S.findPartyByName(db, 'customers', OWNER, '重名客户甲');
  t('P4-1 同名客户可被查重命中', !!dupHit && Number(dupHit.id) === Number(dupA), JSON.stringify(dupHit));
  const dupSelf = await S.findPartyByName(db, 'customers', OWNER, '重名客户甲', Number(dupA));
  t('P4-1 编辑自身同名不算重名（excludeId 排除自身）', dupSelf === null, JSON.stringify(dupSelf));
  const dupOther = await S.findPartyByName(db, 'suppliers', OWNER, '重名客户甲');
  t('P4-1 供应商与客户同名互不影响（按表隔离）', dupOther === null, JSON.stringify(dupOther));
  const dupC = await S.createParty(db, 'customers', OWNER, { name: '重名客户乙', contact: '', phone: '', note: '' });
  t('P4-1 编辑成他人同名会被查重命中', Number((await S.findPartyByName(db, 'customers', OWNER, '重名客户甲', Number(dupC)))?.id) === Number(dupA));
  await S.softDeleteParty(db, 'customers', OWNER, Number(dupA));
  const dupAfterDel = await S.findPartyByName(db, 'customers', OWNER, '重名客户甲');
  t('P4-1 软删后同名可重建（仅比对未删除记录）', dupAfterDel === null, JSON.stringify(dupAfterDel));
  const errSrc = readFileSync(new URL('../../worker/src/index.js', import.meta.url), 'utf8');
  const reqSrc = readFileSync(new URL('../../weapp/utils/request.js', import.meta.url), 'utf8');
  const dupText = '已存在同名客户/供应商';
  const dupRouteHits = (errSrc.match(/fail\('duplicate_customer', 409\)/g) || []).length;
  t('P4-1 新建与编辑两条路由均拦截重名', dupRouteHits === 2, String(dupRouteHits));
  t('P4-1 duplicate_customer 三端中文文案一致',
      new RegExp(`duplicate_customer:\\s*'${dupText}'`).test(errSrc) &&
      new RegExp(`duplicate_customer:'${dupText}'`).test(html) &&
      new RegExp(`duplicate_customer:\\s*'${dupText}'`).test(reqSrc));

  // ---- P4-2 已赢单/已丢单商机的成交日语义 ----
  const p42Won1 = await S.createOpportunity(db, OWNER, { customer_id: cid, name: 'P4-2赢单商机', stage: 'won', amount: 5000 });
  const p42WonRow = db.prepare(`SELECT closed_at FROM customer_opportunities WHERE id=?`).bind(p42Won1.id).first();
  t('P4-2 新建即赢单未传成交日时自动落当前时间', p42WonRow && Number(p42WonRow.closed_at) > 0, JSON.stringify(p42WonRow));
  const p42Won2 = await S.createOpportunity(db, OWNER, { customer_id: cid, name: 'P4-2指定成交日', stage: 'lost', closed_at: '2026-10-01' });
  const p42WcRow = db.prepare(`SELECT closed_at FROM customer_opportunities WHERE id=?`).bind(p42Won2.id).first();
  const wcDay = new Date(Number(p42WcRow.closed_at));
  t('P4-2 新建时可按 YYYY-MM-DD 指定成交日', wcDay.getFullYear() === 2026 && wcDay.getMonth() === 9 && wcDay.getDate() === 1, JSON.stringify(p42WcRow));
  const badClosed = await S.createOpportunity(db, OWNER, { customer_id: cid, name: 'P4-2非法成交日', stage: 'won', closed_at: '2026/10/01x' });
  t('P4-2 非法成交日返回 bad_closed_at', badClosed.error === 'bad_closed_at', JSON.stringify(badClosed));
  const reopen = await S.updateOpportunity(db, OWNER, p42Won1.id, { customer_id: cid, name: 'P4-2赢单商机', stage: 'qualify' });
  const p42ReopenRow = db.prepare(`SELECT stage, closed_at FROM customer_opportunities WHERE id=?`).bind(p42Won1.id).first();
  t('P4-2 从结案阶段退回进行中时清空成交日', reopen.ok === true && p42ReopenRow.stage === 'qualify' && !p42ReopenRow.closed_at, JSON.stringify(p42ReopenRow));
  const rewin = await S.updateOpportunity(db, OWNER, p42Won1.id, { customer_id: cid, name: 'P4-2赢单商机', stage: 'won', closed_at: Date.parse('2026-09-09T00:00:00') });
  const p42RewinRow = db.prepare(`SELECT closed_at FROM customer_opportunities WHERE id=?`).bind(p42Won1.id).first();
  t('P4-2 再次赢单可用毫秒时间戳指定成交日', rewin.ok === true && Number(p42RewinRow.closed_at) === Date.parse('2026-09-09T00:00:00'), JSON.stringify(p42RewinRow));
  const p42KeepUp = await S.updateOpportunity(db, OWNER, p42WcRow && p42Won2.id, { customer_id: cid, name: 'P4-2指定成交日', note: '只改备注' });
  const p42KeepRow = db.prepare(`SELECT closed_at FROM customer_opportunities WHERE id=?`).bind(p42Won2.id).first();
  t('P4-2 已结案商机只改备注时成交日保持不变', p42KeepUp.ok === true && Number(p42KeepRow.closed_at) === Number(p42WcRow.closed_at), JSON.stringify(p42KeepRow));
  t('P4-2 前端弹窗含成交日字段与随阶段切换逻辑',
      /id="oppClosedWrap"/.test(html) && /id="opp_closed"/.test(html) && /function oppStageSync\(/.test(html) && /onchange="oppStageSync\(\)"/.test(html));
  t('P4-2 前端提交按结案阶段回传 closed_at',
      /stg==='won'\|\|stg==='lost'/.test(saveOppSrc) && /body\.closed_at=cv/.test(saveOppSrc), saveOppSrc.slice(0, 300));

  // ---- P4-3 小程序 BASE / wrangler 域名按环境切换（生产默认不变）----
  t('P4-3 小程序保留生产默认域名', /const DEFAULT_BASE = 'https:\/\/erp\.mbbm\.asia'/.test(reqSrc));
  t('P4-3 小程序支持存储覆盖与运行环境覆盖',
      /xm_api_base/.test(reqSrc) && /envVersion/.test(reqSrc) && /ENV_BASE/.test(reqSrc) && /const BASE = resolveBase\(\)/.test(reqSrc));
  t('P4-3 生产默认值回退链完整（release→DEFAULT_BASE）', /release: DEFAULT_BASE/.test(reqSrc) && /ENV_BASE\[env\] \|\| DEFAULT_BASE/.test(reqSrc));
  const tomlSrc = readFileSync(new URL('../../worker/wrangler.toml', import.meta.url), 'utf8');
  const prevToml = readFileSync(new URL('../../worker/wrangler.preview.toml', import.meta.url), 'utf8');
  t('P4-3 生产 wrangler.toml 域名配置未被改动',
      /routes = \[\s*\{ pattern = "erp\.mbbm\.asia", custom_domain = true \}\s*\]/.test(tomlSrc));
  t('P4-3 预览配置独立且不绑定生产域名',
      /name = "xiaomei-erp-preview"/.test(prevToml) && !/erp\.mbbm\.asia/.test(prevToml.replace(/#.*/g, '')) && /workers_dev = true/.test(prevToml));

  // ---- P4-4 工作台/促销页禁用模块 403 噪音清理 ----
  t('P4-4 工作台 aging 请求按 finance 模块预判',
      /const aging=featureOn\('finance'\)\?await get\('\/api\/finance\/aging'\)/.test(html));
  t('P4-4 工作台 wait-io 请求按 reports 模块预判',
      /featureOn\('reports'\)\?await get\('\/api\/reports\/wait-io\?limit=8'\)/.test(html));
  // 财务页自身（feature='finance'）内的 aging 调用不算噪音，其余调用点必须带模块判据
  const agLines = html.split('\n').filter(l => /get\('\/api\/finance\/aging'\)/.test(l));
  const agUnguarded = agLines.filter(l => !/featureOn\('finance'\)/.test(l));
  t('P4-4 除财务页外 aging 请求均带 finance 判据',
      agLines.length >= 2 && agUnguarded.length === 1 && /ar:/.test(agUnguarded[0]), JSON.stringify(agUnguarded));
  const htmlLines = html.split('\n');
  const ptHits = htmlLines.map((l, i) => ({ l, i })).filter(x => /get\('\/api\/price-tiers/.test(x.l));
  const nearGuard = (i, key) => htmlLines.slice(Math.max(0, i - 3), i + 1).some(l => l.includes(`featureOn('${key}')`));
  const ptBare = ptHits.filter(x => !nearGuard(x.i, 'products'));
  // 登录首屏：基础缓存预取必须在功能开关应用之后，否则 features 未就绪会按「全开」放行而撞 403
  t('P4-4 基础缓存预取等待功能开关就绪（登录首屏无 403）',
      /const pBase=\(async\(\)=>\{try\{await pFeat\}/.test(html));
  t('P4-4 价格录入入口受 products 模块判据保护',
      /function openPriceEntry\(\)\{[\s\S]{0,200}?featureOn\('products'\)/.test(html));
  t('P4-4 启动链路裸 Promise 均已 catch（无未捕获错误）',
      /dashPrefetch\(\)\.catch\(/.test(html) && !/^\s{2}dashPrefetch\(\);\s/m.test(html));
  t('P4-4 价格阶梯读取请求全部带 products 判据',
      ptHits.length >= 3 && ptBare.length === 0,
      JSON.stringify({ total: ptHits.length, bare: ptBare.map(x => x.i) }));

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error('FATAL', e); process.exit(1); });
