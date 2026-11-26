// v3.81 九批高价值功能（迁移 031~039 / v3.70~v3.78）端到端回归
// 运行： node test/node/v381_high_value_regression.test.mjs
//
// 背景：这九批功能上线时**零回归用例**，本用例第一次走真实 worker.fetch 全链路，
// 一次抓出 6 组线上 500 + 1 组金额虚高（详见各段注释）。因此本用例的断言不是
// 「接口能返回 200」，而是**逐条锁住当时踩过的坑**：
//   · 035 八个 store 函数漏 import → 整组接口 ReferenceError（往来单位页曾因此空白）
//   · D1 run() 没有 lastID / lastInsertRowid / 顶层 changes → 新建返回 id:undefined、
//     套餐明细 combo_id 触发 NOT NULL、删除成功却回 ok:false
//   · listCollectionRecords 拼了 args 却没传给 all() → datatype mismatch
//   · products 编码列叫 sku 不叫 code → 专属价列表 / 配货候选必 500
//   · JOIN 后裸 owner / valid_* 歧义 → 供应商报价列表与最优价映射必 500
//   · 037 只给主表加 deleted_at，SQL 却引用 si.deleted_at → 预测/业绩榜必 500
//   · LEFT JOIN sales_items 让单头金额按明细行数重复累加（130 元读成 260 元）
import { makeD1, applyFullSchema, sqlDiagnostics, clearSqlDiagnostics } from './d1.mjs';
import * as S from '../../worker/src/store.js';
import worker from '../../worker/src/index.js';

let pass = 0, fail = 0;
const t = (n, c, extra = '') => {
  if (c) { pass++; console.log(`  ✅ ${n}`); }
  else { fail++; console.log(`  ❌ ${n} ${String(extra).slice(0, 300)}`); }
};
const ok = r => r && r.status === 200 && !r.data?.error;
const rowsOf = d => Array.isArray(d) ? d : (d?.rows || d?.list || []);

const O = 77;
clearSqlDiagnostics();
const db = makeD1();
applyFullSchema(db);
const env = { DB: db, ASSETS: { fetch: async () => new Response('nf', { status: 404 }) }, AI: null, AI_MODEL: '', AI_FALLBACK: '' };
const serverErrors = [];
async function api(method, path, payload, token) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = 'Bearer ' + token;
  try {
    const res = await worker.fetch(new Request('https://erp.mbbm.asia' + path, {
      method, headers, body: payload !== undefined ? JSON.stringify(payload) : undefined,
    }), env);
    let data = null; try { data = await res.json(); } catch (e) { /* 非 JSON */ }
    if (res.status >= 500) serverErrors.push(`${method} ${path} -> ${res.status} ${JSON.stringify(data).slice(0, 140)}`);
    return { status: res.status, data };
  } catch (e) {
    serverErrors.push(`${method} ${path} -> THROW ${String(e && e.message || e).slice(0, 140)}`);
    return { status: 599, data: { throw: String(e && e.message || e) } };
  }
}

const uid = await S.createUser(db, { email: 'v381@mbbm.asia', name: '回归账套', biz_name: '', pass_hash: 'x' });
db.prepare('INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,created_at) VALUES(?,?,?,?,?,?,?)')
  .bind(O, '回归机械', 'company', uid, 'opened', Date.now(), Date.now()).run();
db.prepare('INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(?,?,?,?)')
  .bind(O, uid, 'owner', Date.now()).run();
const TOKEN = await S.createSession(db, uid, O);
const call = (m, p, b) => api(m, p, b, TOKEN);

const wid = await S.createWarehouse(db, O, '总仓', '');
const p1 = await S.createProduct(db, O, { name: '液压滤芯', unit: '个', spec: 'HF-10', sku: 'HF-10', sale_price: 50, cost_price: 30 });
const p2 = await S.createProduct(db, O, { name: '轴承6204', unit: '件', sku: 'BR-6204', sale_price: 10, cost_price: 4 });
const cid = await S.createParty(db, 'customers', O, { name: '甲机械厂', phone: '13800000000' });
const sid = await S.createParty(db, 'suppliers', O, { name: '乙配件', phone: '13900000000' });

console.log('\n--- 安装路径护栏（v3.80 口径）---');
t('完整安装路径无「非幂等 SQL 错误」', sqlDiagnostics().length === 0, JSON.stringify(sqlDiagnostics().slice(0, 2)));
t('031~039 九批表全部建出', ['customer_prices', 'price_history', 'approval_flows', 'doc_number_rules', 'supplier_quotes', 'goal_weeks', 'combos', 'members', 'collection_records']
  .every(x => db.q("SELECT name FROM sqlite_master WHERE type='table' AND name=?", x).length === 1));
let r = await api('GET', '/api/settings/system', undefined, '');
t('未登录访问业务接口 → 401', r.status === 401, JSON.stringify(r.data));

console.log('\n--- 031 v3.70 三档价 / 折扣 / 收入 / 转账 ---');
r = await call('POST', '/api/products', { name: '高压油管', unit: '根', sku: 'HOSE-1', sale_price: 100, cost_price: 60, retail_price: 128, wholesale_price: 88, min_sale_price: 70, max_stock: 500 });
const p3 = r.data?.id;
t('新增商品落 031 四列且返回有效 id', ok(r) && Number(p3) > 0, JSON.stringify(r.data));
const col = db.q('SELECT retail_price,wholesale_price,min_sale_price,max_stock FROM products WHERE id=?', p3)[0];
t('三档价 / 高库存上限回读一致', col && Number(col.retail_price) === 128 && Number(col.min_sale_price) === 70 && Number(col.max_stock) === 500, JSON.stringify(col));
r = await call('POST', '/api/sales', { customer_id: cid, warehouse_id: wid, discount_type: 'amount', discount_value: 10, items: [{ product_id: p1, qty: 2, price: 50 }, { product_id: p2, qty: 3, price: 10 }] });
const saleId = r.data?.id;
t('销售开单成功（2 个明细行）', ok(r) && Number(saleId) > 0, JSON.stringify(r.data));
const head = db.q('SELECT id,total,discount_type,discount_value FROM sales_orders WHERE id=?', saleId)[0];
t('单头折扣字段落库（031）', head && head.discount_type === 'amount' && Number(head.discount_value) === 10, JSON.stringify(head));
r = await call('POST', '/api/finance/incomes', { amount: 1200, category: '配件销售', note: '回归' });
t('新增其他收入返回有效 id', ok(r) && Number(r.data?.id) > 0, JSON.stringify(r.data));
r = await call('GET', '/api/finance/incomes');
t('收入列表与分类汇总可读', r.status === 200 && r.data?.total === 1200 && r.data?.rows?.[0]?.category === '配件销售', JSON.stringify(r.data).slice(0, 200));
r = await call('GET', '/api/finance/incomes/categories');
t('收入分类聚合金额正确', r.status === 200 && rowsOf(r.data).some(x => x.category === '配件销售' && Number(x.amount) === 1200), JSON.stringify(r.data));
r = await call('POST', '/api/finance/transfers', { from_method: '现金', to_method: '银行', amount: 300, note: '回归' });
t('资金转账写入（from_method/to_method 口径）', ok(r) && Number(r.data?.id) > 0, JSON.stringify(r.data));
r = await call('POST', '/api/finance/transfers', { amount: 300 });
t('转账缺收付方式被拒（不是静默入库）', r.status === 400 && r.data?.error === 'method_required', JSON.stringify(r.data));
r = await call('GET', '/api/finance/transfers');
t('转账列表金额回读', r.status === 200 && Number(r.data?.total) === 300, JSON.stringify(r.data).slice(0, 200));

console.log('\n--- 032 v3.71 会员 / 储值 / 积分 / 券 ---');
r = await call('POST', '/api/members', { name: '李四', phone: '13700000000', level: '金卡' });
const memberId = r.data?.id;
t('新增会员返回有效 id', ok(r) && Number(memberId) > 0, JSON.stringify(r.data));
r = await call('POST', '/api/members/recharge', { member_id: memberId, amount: 1000, method: '微信' });
t('储值成功且余额回读 1000', ok(r) && Number(r.data?.balance) === 1000, JSON.stringify(r.data));
r = await call('POST', '/api/members/adjust-points', { member_id: memberId, change: 50, reason: '回归' });
t('积分调整走 change 字段且返回新积分', ok(r) && Number(r.data?.points) === 50, JSON.stringify(r.data));
r = await call('GET', `/api/members/points-log?member_id=${memberId}`);
t('积分流水可查', r.status === 200 && rowsOf(r.data).length === 1, JSON.stringify(r.data).slice(0, 200));
r = await call('GET', `/api/members/recharges?member_id=${memberId}`);
t('储值流水可查', r.status === 200 && rowsOf(r.data).length === 1, JSON.stringify(r.data).slice(0, 200));
r = await call('POST', '/api/coupons', { member_id: memberId, title: '满百减二十', threshold: 100, value: 20 });
t('发券走 value 字段且返回有效 id', ok(r) && Number(r.data?.id) > 0, JSON.stringify(r.data));
r = await call('POST', '/api/coupons', { member_id: memberId, amount: 20 });
t('券面额缺失被拒', r.status === 400 && r.data?.error === 'value_required', JSON.stringify(r.data));
r = await call('GET', '/api/coupons');
t('券列表含会员名', r.status === 200 && rowsOf(r.data).some(x => x.member_name === '李四'), JSON.stringify(r.data).slice(0, 220));
r = await call('GET', '/api/commission/stats');
t('提成统计接口可用', r.status === 200, JSON.stringify(r.data).slice(0, 160));

console.log('\n--- 033 v3.72 套餐 / 云打印 ---');
r = await call('POST', '/api/combos', { name: '保养套装', price: 55, items: [{ product_id: p1, qty: 1 }, { product_id: p2, qty: 2 }] });
const comboId = r.data?.id;
t('套餐创建返回有效 id（回归 lid(r) 缺失致 combo_id 为 NULL）', ok(r) && Number(comboId) > 0, JSON.stringify(r.data));
r = await call('GET', `/api/combos/${comboId}`);
t('套餐明细完整落库（item_count=2）', r.status === 200 && rowsOf(r.data?.items).length === 2, JSON.stringify(r.data).slice(0, 260));
r = await call('GET', '/api/combos');
t('套餐列表聚合明细种类与成本', r.status === 200 && rowsOf(r.data).some(x => Number(x.item_kinds) === 2 && Number(x.cost_total) === 38), JSON.stringify(rowsOf(r.data)[0]));
r = await call('POST', '/api/print-tasks', { ref_type: 'sale', ref_id: saleId, doc_code: 'SA-1' });
const taskId = r.data?.id;
t('打印任务返回有效 id 与分享令牌', ok(r) && Number(taskId) > 0 && !!r.data?.share_token, JSON.stringify(r.data));
r = await call('POST', `/api/print-tasks/${taskId}/reprint`, {});
t('重印接口可用', r.status === 200, JSON.stringify(r.data));
r = await call('POST', `/api/print-tasks/${taskId}/finish`, { ok: true });
t('完成打印接口可用', r.status === 200, JSON.stringify(r.data));

console.log('\n--- 034 v3.73 专属价 / 促销 / 审计 ---');
r = await call('POST', '/api/customer-prices', { customer_id: cid, rows: [{ product_id: p1, price: 45 }] });
t('保存客户专属价', ok(r) && r.data?.count === 1, JSON.stringify(r.data));
r = await call('GET', `/api/customer-prices/by-customer?customer_id=${cid}`);
t('按客户取专属价映射', r.status === 200 && Number(r.data?.map?.[p1]) === 45, JSON.stringify(r.data).slice(0, 200));
r = await call('GET', '/api/customer-prices');
t('专属价全列表可用（回归 p.code 错列）', r.status === 200 && r.data?.total === 1 && 'product_code' in (r.data?.rows?.[0] || {}), JSON.stringify(r.data).slice(0, 240));
r = await call('GET', '/api/customer-prices?q=HF-10');
t('专属价按商品编码搜索可用（回归 p.code LIKE）', r.status === 200 && r.data?.total === 1, JSON.stringify(r.data).slice(0, 200));
r = await call('POST', '/api/promotions', { name: '双十一满减', promo_type: 'reduction', threshold: 1000, discount_val: 50 });
t('新建促销', ok(r), JSON.stringify(r.data));
r = await call('GET', '/api/promotions');
t('促销列表可查且类型归一', r.status === 200 && rowsOf(r.data).some(x => x.name === '双十一满减' && x.promo_type === 'reduction'), JSON.stringify(r.data).slice(0, 220));
r = await call('GET', '/api/audit-logs');
t('审计日志自动留痕', r.status === 200 && r.data?.total >= 1, JSON.stringify(r.data).slice(0, 180));

console.log('\n--- 035 v3.74 信用额度 / 目标 / 催收（整组曾 500）---');
r = await call('GET', '/api/credits/overview?kind=customer');
t('客户信用额度概览 200（回归漏 import creditOverview）', r.status === 200 && Array.isArray(r.data) && r.data.some(x => x.party_id === cid), JSON.stringify(r.data).slice(0, 220));
r = await call('GET', '/api/credits/overview?kind=supplier');
t('供应商信用额度概览 200', r.status === 200 && Array.isArray(r.data), JSON.stringify(r.data).slice(0, 180));
r = await call('POST', '/api/goals', { ym: '2026-11', sale_goal: 100000, gross_goal: 30000, collection_goal: 80000 });
const goalId = r.data?.id;
t('保存月度目标返回有效 id（回归 lastInsertRowid）', ok(r) && Number(goalId) > 0, JSON.stringify(r.data));
r = await call('GET', '/api/goals');
t('目标列表回读', r.status === 200 && rowsOf(r.data).some(x => x.ym === '2026-11' && Number(x.sale_goal) === 100000), JSON.stringify(r.data).slice(0, 220));
r = await call('GET', '/api/goals/progress?ym=2026-11');
t('目标完成度 has_goal=true', r.status === 200 && r.data?.has_goal === true && Number(r.data?.sale_goal) === 100000, JSON.stringify(r.data).slice(0, 220));
r = await call('GET', '/api/dues');
t('应收应付到期汇总可用', r.status === 200 && 'due_soon_count' in (r.data || {}), JSON.stringify(r.data).slice(0, 200));
r = await call('POST', '/api/collections', { party_kind: 'customer', party_id: cid, party_name: '甲机械厂', amount: 500, method: '电话', note: '回归' });
t('新增催收记录返回有效 id', ok(r) && Number(r.data?.id) > 0, JSON.stringify(r.data));
r = await call('GET', '/api/collections');
t('催收记录列表可用（回归 all(db,sql) 漏传 args）', r.status === 200 && rowsOf(r.data).length === 1 && Number(rowsOf(r.data)[0].amount) === 500, JSON.stringify(r.data).slice(0, 240));
r = await call('GET', `/api/collections?party_id=${cid}`);
t('催收记录按往来单位过滤生效', r.status === 200 && rowsOf(r.data).length === 1, JSON.stringify(r.data).slice(0, 200));
r = await call('GET', '/api/alert-center');
t('智能预警中心 8 类聚合可用', r.status === 200 && r.data?.counts && 'total' in r.data.counts, JSON.stringify(r.data?.counts));
r = await call('DELETE', `/api/goals/${goalId}`);
t('删除月度目标返回 ok:true（回归 r.changes 缺失）', r.status === 200 && r.data?.ok === true, JSON.stringify(r.data));

console.log('\n--- 036 v3.75 调价历史 / 附件 ---');
r = await call('POST', '/api/products/bulk-price', { ids: [p1], field: 'sale_price', mode: 'fixed', value: 66 });
const batchId = r.data?.batch_id;
t('批量调价返回批次号', ok(r) && r.data?.updated === 1 && !!batchId, JSON.stringify(r.data));
r = await call('GET', `/api/products/${p1}/price-history`);
t('调价轨迹记录旧价/新价/批次', r.status === 200 && rowsOf(r.data).some(x => Number(x.old_price) === 50 && Number(x.new_price) === 66 && x.batch_id === batchId), JSON.stringify(r.data).slice(0, 240));
r = await call('POST', '/api/attachments', { file_key: 'k1', ref_type: 'sale', ref_id: saleId, file_name: 'a.png', file_size: 100, mime: 'image/png' });
t('合法图片附件返回有效 id（回归 lastInsertRowid）', ok(r) && Number(r.data?.id) > 0, JSON.stringify(r.data));
r = await call('POST', '/api/attachments', { file_key: 'k2', ref_type: 'sale', ref_id: saleId, file_name: 'a.exe', file_size: 100, mime: 'application/x-msdownload' });
t('非法 mime 被拒', r.status === 400, JSON.stringify(r.data));
r = await call('POST', '/api/attachments', { file_key: 'k3', ref_type: 'sale', ref_id: saleId, file_name: 'big.png', file_size: 6 * 1024 * 1024, mime: 'image/png' });
t('超过 5MB 被拒', r.status === 400, JSON.stringify(r.data));
r = await call('GET', `/api/attachments?ref_type=sale&ref_id=${saleId}`);
t('附件列表仅含合法附件', r.status === 200 && rowsOf(r.data).length === 1 && rowsOf(r.data)[0].file_key === 'k1', JSON.stringify(r.data).slice(0, 220));

console.log('\n--- 037 v3.76 消息 / 模板 / 关怀 / 回收站 / 审批 ---');
await S.createMessage(db, O, { type: 'system', title: '回归消息', body: '检查未读数' });
r = await call('GET', '/api/messages/unread');
t('消息中心未读数 = 1', r.status === 200 && r.data?.n === 1, JSON.stringify(r.data));
r = await call('GET', '/api/messages?unread_only=1');
t('仅未读筛选生效', r.status === 200 && rowsOf(r.data).length === 1, JSON.stringify(r.data).slice(0, 200));
r = await call('POST', '/api/messages/read-all', {});
t('全部标记已读', r.status === 200, JSON.stringify(r.data));
r = await call('GET', '/api/messages/unread');
t('标记后未读数归零', r.status === 200 && r.data?.n === 0, JSON.stringify(r.data));
r = await call('POST', '/api/doc-templates', { name: '常用销售单', ref_type: 'sale', customer_id: cid, items: [{ product_id: p1, qty: 1 }] });
t('保存常用单据模板', r.status === 200 && r.data?.ok === true, JSON.stringify(r.data));
r = await call('GET', '/api/doc-templates');
const tplId = rowsOf(r.data)[0]?.id;
t('模板列表可查且 item_count 正确', r.status === 200 && Number(tplId) > 0 && rowsOf(r.data)[0].item_count === 1, JSON.stringify(r.data).slice(0, 220));
r = await call('POST', '/api/doc-templates/delete', { id: tplId });
t('删除模板成功', r.status === 200 && r.data?.ok === true, JSON.stringify(r.data));
r = await call('GET', '/api/drafts');
t('草稿箱接口可用', r.status === 200 && Array.isArray(rowsOf(r.data)), JSON.stringify(r.data).slice(0, 160));
r = await call('POST', '/api/care/records', { customer_id: cid, contact_way: '电话', content: '季度回访' });
t('新增客户关怀记录', r.status === 200 && r.data?.ok === true, JSON.stringify(r.data));
r = await call('GET', `/api/care/records?customer_id=${cid}`);
t('关怀记录回读', r.status === 200 && rowsOf(r.data).length === 1, JSON.stringify(r.data).slice(0, 200));
r = await call('GET', '/api/care/todos');
t('关怀待办（沉睡客户）可查', r.status === 200 && Array.isArray(rowsOf(r.data)), JSON.stringify(r.data).slice(0, 160));
db.prepare('UPDATE sales_orders SET deleted_at=? WHERE id=?').bind(Date.now(), saleId).run();
r = await call('GET', '/api/recycle');
const rec = rowsOf(r.data)[0];
t('回收站列出软删单据', r.status === 200 && rec && Number(rec.id) === saleId, JSON.stringify(r.data).slice(0, 220));
r = await call('POST', '/api/recycle/restore', { type: rec?.type, id: saleId });
t('回收站还原成功（回归 r.changes 缺失致 not_found）', r.status === 200 && r.data?.ok === true, JSON.stringify(r.data));
r = await call('GET', `/api/recycle?type=${rec?.type || 'sale'}`);
t('还原后不再出现在回收站', r.status === 200 && !rowsOf(r.data).some(x => Number(x.id) === saleId), JSON.stringify(r.data).slice(0, 180));
r = await call('POST', '/api/settings/system', { approval_enabled: 0 });
t('关闭审批总开关', r.status === 200 && Number(r.data?.approval_enabled) === 0, JSON.stringify(r.data));
r = await call('POST', '/api/approvals/submit', { ref_type: 'sale', ref_id: saleId });
t('总开关关闭时提交审批被拒（approval_disabled）', r.status === 403 && r.data?.error === 'approval_disabled', JSON.stringify(r.data));
r = await call('POST', '/api/settings/system', { approval_enabled: 1 });
t('重开审批总开关', r.status === 200 && Number(r.data?.approval_enabled) === 1, JSON.stringify(r.data));
r = await call('POST', '/api/approvals/submit', { ref_type: 'sale', ref_id: saleId, operator_name: '回归' });
t('提交审批成功', r.status === 200 && r.data?.ok === true, JSON.stringify(r.data));
r = await call('GET', '/api/approvals/count');
t('待审批计数 = 1', r.status === 200 && Number(r.data?.n) === 1, JSON.stringify(r.data));
r = await call('GET', '/api/approvals');
const flowId = rowsOf(r.data)[0]?.id;
t('审批列表可读且带单据信息', r.status === 200 && Number(flowId) > 0, JSON.stringify(r.data).slice(0, 240));
r = await call('POST', '/api/approvals/review', { id: flowId, approve: true, note: '同意' });
t('审批通过成功', r.status === 200 && r.data?.ok === true, JSON.stringify(r.data));
r = await call('GET', '/api/approvals/count');
t('审批后待办归零', r.status === 200 && Number(r.data?.n) === 0, JSON.stringify(r.data));
r = await call('GET', `/api/approvals/logs?ref_type=sale&ref_id=${saleId}`);
t('审批日志留痕（提交 + 审核两条）', r.status === 200 && rowsOf(r.data).length >= 2
  && rowsOf(r.data).some(x => x.action === 'submit') && rowsOf(r.data).some(x => x.action === 'approve'), JSON.stringify(r.data).slice(0, 240));
r = await call('GET', '/api/approvals/logs');
t('审批日志不带单据参数时按设计返回空（随单展示口径）', r.status === 200 && rowsOf(r.data).length === 0, JSON.stringify(r.data).slice(0, 160));

console.log('\n--- 038 v3.77 系统参数 / 编号规则 / 快捷收藏 / 业绩榜 ---');
r = await call('POST', '/api/settings/system', { money_digits: 3, cost_method: 'fifo', print_copies: 2 });
t('系统参数写入并回读（money_digits/cost_method）', r.status === 200 && Number(r.data?.money_digits) === 3 && r.data?.cost_method === 'fifo', JSON.stringify(r.data));
r = await call('GET', '/api/settings/system');
t('系统参数持久化', r.status === 200 && Number(r.data?.money_digits) === 3 && Number(r.data?.print_copies) === 2, JSON.stringify(r.data));
r = await call('POST', '/api/settings/doc-rules', { doc_type: 'sale', prefix: 'XS', date_format: 'YYYYMM', seq_digits: 4, include_wh: 0 });
t('保存单据编号规则', r.status === 200 && r.data?.ok === true, JSON.stringify(r.data));
r = await call('GET', '/api/settings/doc-rules');
const saleRule = (r.data?.rules || []).find(x => x.doc_type === 'sale');
t('编号规则回读且含下一号预览', r.status === 200 && saleRule?.prefix === 'XS' && saleRule?.configured === true && !!r.data?.preview, JSON.stringify(saleRule || r.data).slice(0, 240));
r = await call('POST', '/api/settings/quick-favs', { favs: ['sale', 'purchase', 'inventory'] });
t('快捷收藏写入', r.status === 200 && r.data?.ok === true, JSON.stringify(r.data));
r = await call('GET', '/api/settings/quick-favs');
t('快捷收藏回读保序', r.status === 200 && JSON.stringify(r.data?.favs) === JSON.stringify(['sale', 'purchase', 'inventory']), JSON.stringify(r.data));
r = await call('POST', '/api/settings/quick-favs', { favs: 'sale' });
t('快捷收藏非数组被拒', r.status === 400, JSON.stringify(r.data));

console.log('\n--- 039 v3.78 供应商报价 / 目标拆解 / 预测 / 驾驶舱 ---');
r = await call('POST', '/api/supplier-quotes', { supplier_id: sid, product_id: p1, price: 28, note: '报价A' });
const quoteA = r.data?.id;
t('新增供应商报价返回有效 id（回归 lid(r)）', ok(r) && Number(quoteA) > 0, JSON.stringify(r.data));
r = await call('GET', '/api/supplier-quotes');
t('报价列表可用（回归 JOIN 后裸 owner 歧义）', r.status === 200 && rowsOf(r.data).length === 1 && Number(rowsOf(r.data)[0].price) === 28, JSON.stringify(r.data).slice(0, 240));
r = await call('GET', `/api/supplier-quotes?mode=compare&product_id=${p1}`);
t('商品比价列表可用', r.status === 200 && rowsOf(r.data).length === 1, JSON.stringify(r.data).slice(0, 200));
r = await call('GET', `/api/supplier-quotes/best-map?ids=${p1}`);
t('有效期内最低报价映射可用（回归裸 owner 歧义）', r.status === 200 && Number(r.data?.map?.[p1]?.price) === 28, JSON.stringify(r.data));
const sid2 = await S.createParty(db, 'suppliers', O, { name: '丙配件', phone: '13600000000' });
r = await call('POST', '/api/supplier-quotes', { supplier_id: sid2, product_id: p1, price: 21, note: '更低价' });
t('第二条更低报价写入', r.status === 200 && Number(r.data?.id) > 0, JSON.stringify(r.data));
r = await call('GET', `/api/supplier-quotes/best-map?ids=${p1}`);
t('最低价映射指向低价供应商而非任意一行', r.status === 200 && Number(r.data?.map?.[p1]?.price) === 21 && Number(r.data?.map?.[p1]?.supplier_id) === sid2, JSON.stringify(r.data));
r = await call('DELETE', `/api/supplier-quotes?id=${quoteA}`);
t('删除报价成功', r.status === 200, JSON.stringify(r.data));
r = await call('GET', '/api/goals/split?ym=2026-11');
t('目标拆解读取（周/人）', r.status === 200 && Array.isArray(r.data?.weeks) && Array.isArray(r.data?.assign), JSON.stringify(r.data).slice(0, 180));
r = await call('GET', '/api/goals/split/suggest?ym=2026-11');
t('周权重建议返回 5 周', r.status === 200 && (r.data?.weeks || []).length === 5, JSON.stringify(r.data).slice(0, 200));
r = await call('POST', '/api/goals', { ym: '2026-11', sale_goal: 100000, gross_goal: 0, collection_goal: 0 });
t('重建月度目标供拆解使用', r.status === 200, JSON.stringify(r.data));
r = await call('POST', '/api/goals/split/weeks', { ym: '2026-11', rows: [{ week_no: 1, weight: 20 }, { week_no: 2, weight: 20 }, { week_no: 3, weight: 20 }, { week_no: 4, weight: 20 }, { week_no: 5, weight: 20 }] });
t('保存周拆解', r.status === 200, JSON.stringify(r.data));
r = await call('GET', '/api/goals/split?ym=2026-11');
t('周拆解金额按目标自动摊分（每两周 20000）', r.status === 200 && (r.data?.weeks || []).length === 5 && Number(r.data.weeks[0].amount) === 20000, JSON.stringify(r.data?.weeks?.[0] || r.data));
r = await call('GET', '/api/goals/staff-progress?ym=2026-11');
t('员工目标完成度可读', r.status === 200 && Array.isArray(rowsOf(r.data)), JSON.stringify(r.data).slice(0, 160));
r = await call('GET', '/api/reports/cockpit');
t('经营驾驶舱可读', r.status === 200 && !!r.data?.overview, JSON.stringify(r.data?.overview || r.data).slice(0, 200));
r = await call('GET', '/api/ai/sales-forecast');
t('销售预测规则引擎有 3 期外推（无 AI 绑定也回落）', r.status === 200 && (r.data?.forecast || []).length === 3, JSON.stringify(r.data?.forecast || r.data).slice(0, 220));

console.log('\n--- 跨批：单头金额不得按明细行数放大（v3.81 实证缺陷）---');
db.prepare("UPDATE sales_orders SET status='confirmed' WHERE id=?").bind(saleId).run();
const total = Number(head?.total || 0);
r = await call('GET', '/api/ai/sales-forecast');
const hist0 = (r.data?.history || [])[0];
t('销售预测月度金额 = 单头 total（非 total × 明细行数）', !!hist0 && Number(hist0.amount) === total, `total=${total} history=${JSON.stringify(hist0)}`);
t('销售预测月度数量 = 明细数量之和', !!hist0 && Number(hist0.qty) === 5, JSON.stringify(hist0));
r = await call('GET', '/api/reports/staff-ranking');
t('业绩排行 revenue = 单头 total（非翻倍）', r.status === 200 && (!rowsOf(r.data).length || Number(rowsOf(r.data)[0].revenue) === total), `total=${total} ${JSON.stringify(rowsOf(r.data)[0] || {})}`);
const sm = await S.salesMonthly(db, O, 12);
t('salesMonthly 金额 = 单头 total', sm.length === 1 && Number(sm[0].amount) === total, JSON.stringify(sm));
t('全程无 5xx / 未捕获异常（任一接口都不允许静默 500）', serverErrors.length === 0, serverErrors.join(' | '));

console.log(`\n===== v3.81 九批高价值回归：通过 ${pass} / 失败 ${fail} =====`);
if (fail) process.exit(1);
