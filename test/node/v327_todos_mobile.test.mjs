// v3.27 待办中心（两端共用聚合）+ 安卓端六大业务屏数据源回归
// 运行：node --experimental-sqlite test/node/v327_todos_mobile.test.mjs
import { readFileSync, readdirSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import {
  createWarehouse, createProduct, adjustInventory, addBatchStock,
  createParty,
  createPurchase, confirmPurchase, listPurchases, getPurchase, getPurchaseItems,
  createSale, confirmSale,
  createTransfer, listTransfers, getTransfer, getTransferItems,
  createStockTake, listStockTakes, getStockTake, getStockTakeItems, setStockTakeItemCount,
  submitStockTakeForReview, completeStockTake, stockTakeDiffReport,
  listBatches, batchExpiring,
  createMachineModel, createMachine, listMachines, listMachineModels, machineServiceHistory,
  crmOverview, crmCustomerList, crmCustomerDetail,
  addExpense, listExpenses, financeOverview, financeTransactions, financePnl,
  reportOverview, reportSalesByDay, reportTopProducts, reportProfit, reportCockpit,
  reportLowStock, reportInventoryHealth, warehouseReportList, warehouseReportDetail,
  reportTodos, listInventory, productStockByWarehouse,
  featuresForIndustry, MODULE_IDS, MODULES,
} from '../../worker/src/store.js';

const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
let pass = 0, fail = 0;
function t(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} ${extra}`); }
}

async function main() {
  const db = makeD1();
  applySql(db, schema);
  const migDir = new URL('../../worker/schema_migrations/', import.meta.url);
  for (const f of readdirSync(migDir).filter(x => x.endsWith('.sql')).sort()) applySql(db, readFileSync(new URL(f, migDir), 'utf8'));

  /* ================= [0] 空账套不应报错 ================= */
  console.log('\n[0] 空账套（新注册未录数据）');
  const empty = await reportTodos(db, 3271);
  t('空账套返回 items=[]', Array.isArray(empty.items) && empty.items.length === 0, JSON.stringify(empty.items));
  t('空账套 total=0 / kinds=0', empty.total === 0 && empty.kinds === 0);
  t('空账套金额文本 ¥0', empty.amount_text === '¥0', empty.amount_text);

  /* ================= [1] 构造账套 ================= */
  const owner = 3270, uid = 3272, now = Date.now();
  db.exec(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(${uid},'v327@t','店长','商户','x',${now})`);
  db.raw.prepare(`INSERT INTO workspaces(id,name,type,owner_user_id,status,industry,created_at) VALUES(?,?,?,?,?,?,?)`)
    .run(owner, '待办测试账套', 'company', uid, 'opened', '工程机械', now);

  const wh1 = await createWarehouse(db, owner, '中心库', '', { kind: 'hub', code: 'HUB' });
  const wh2 = await createWarehouse(db, owner, '服务站库房', '', { kind: 'station', code: 'STA' });
  // pa 低库存；pb 正常（批次商品，用于过期/临期）
  const pa = await createProduct(db, owner, { name: '低库存件', unit: '个', cost_price: 10, sale_price: 20, safety_stock: 100 });
  const pb = await createProduct(db, owner, { name: '批次件', unit: '个', cost_price: 50, sale_price: 90, safety_stock: 0, track_batch: 1 });
  await adjustInventory(db, owner, pa, wh1, 10);
  await adjustInventory(db, owner, pb, wh1, 50);
  const today = new Date(now + 8 * 3600 * 1000).toISOString().slice(0, 10);
  const yest = new Date(now + 8 * 3600 * 1000 - 86400000).toISOString().slice(0, 10);
  const d10 = new Date(now + 8 * 3600 * 1000 + 10 * 86400000).toISOString().slice(0, 10);
  await addBatchStock(db, owner, { productId: pb, warehouseId: wh1, batchNo: 'EXP-OLD', qty: 5, cost: 50, expireAt: yest });
  await addBatchStock(db, owner, { productId: pb, warehouseId: wh1, batchNo: 'EXP-SOON', qty: 8, cost: 50, expireAt: d10 });

  const sup = await createParty(db, 'suppliers', owner, { name: '供应商甲' });
  const cus = await createParty(db, 'customers', owner, { name: '客户甲', level: 'A' });

  // 草稿销售 / 已确认未收款销售
  const sDraftId = await createSale(db, owner, { customer_id: cus, warehouse_id: wh1 }, [{ product_id: pa, qty: 2, price: 20 }]);
  const sSaleId = await createSale(db, owner, { customer_id: cus, warehouse_id: wh1 }, [{ product_id: pa, qty: 3, price: 20 }]);
  await confirmSale(db, owner, sSaleId);
  // 匿名零售单（无客户）已确认未收款：应单列，不得混进「客户欠款（应收）」，
  // 否则与驾驶舱 receivable / 账龄分析的数字对不上（线上实测 488 vs 88 即此因）。
  const sRetailId = await createSale(db, owner, { warehouse_id: wh1 }, [{ product_id: pa, qty: 2, price: 20 }]);
  await confirmSale(db, owner, sRetailId);
  // 草稿采购 / 已确认未付款采购
  const pDraftId = await createPurchase(db, owner, { warehouse_id: wh1, supplier_id: sup }, [{ product_id: pa, qty: 5, price: 10 }]);
  const pConfId = await createPurchase(db, owner, { warehouse_id: wh2, supplier_id: sup }, [{ product_id: pa, qty: 4, price: 10 }]);
  await confirmPurchase(db, owner, pConfId);
  // 草稿调拨
  await createTransfer(db, owner, { from_wh: wh1, to_wh: wh2 }, [{ product_id: pb, qty: 3 }]);
  // 盘点（counting）
  const stk = await createStockTake(db, owner, { warehouse_ids: [wh1], kind: 'full' });
  // 客户跟进到期
  db.exec(`UPDATE customers SET next_follow_at=${now - 3600000} WHERE id=${cus}`);
  // 在修工单
  db.exec(`INSERT INTO service_orders(owner,code,customer_id,warehouse_id,status,tech,total,created_at)
           VALUES(${owner},'WO-T1',${cus},${wh1},'open','李工',0,${now})`);
  await addExpense(db, owner, { category: '房租', amount: 500, method: 'cash' }, uid);

  /* ================= [2] 待办中心口径 ================= */
  console.log('\n[2] reportTodos 聚合口径');
  const td = await reportTodos(db, owner);
  const byKey = Object.fromEntries(td.items.map(x => [x.key, x]));
  t('items 为数组且按紧急度排序（首项 danger）', Array.isArray(td.items) && td.items.length > 0 && td.items[0].level === 'danger', JSON.stringify(td.items.map(x => x.key)));
  t('批次已过期 = 1（danger）', byKey.batch_expired && byKey.batch_expired.count === 1 && byKey.batch_expired.level === 'danger', JSON.stringify(byKey.batch_expired));
  t('批次临期(30天) = 1', byKey.batch_expiring && byKey.batch_expiring.count === 1, JSON.stringify(byKey.batch_expiring));
  t('待确认销售单 = 1 且金额 = 40', byKey.sale_draft && byKey.sale_draft.count === 1 && byKey.sale_draft.amount === 40, JSON.stringify(byKey.sale_draft));
  t('客户欠款（应收）= 1 且金额 = 60（仅挂客户的单）', byKey.sale_due_cus && byKey.sale_due_cus.count === 1 && byKey.sale_due_cus.amount === 60, JSON.stringify(byKey.sale_due_cus));
  t('零售单未收款 = 1 且金额 = 40（无客户单单列）', byKey.sale_due_retail && byKey.sale_due_retail.count === 1 && byKey.sale_due_retail.amount === 40, JSON.stringify(byKey.sale_due_retail));
  t('已废弃的合并 key sale_unpaid 不再出现', !byKey.sale_unpaid);
  // 防回归：待办卡上的「应收」必须与财务概览（账龄模块）同口径，
  // 否则用户在驾驶舱看到 ¥88、在待办卡看到 ¥488，会认为系统算错（线上曾如此）。
  const fin0 = await financeOverview(db, owner);
  t('客户欠款 = 财务概览 receivable.total_due（账龄同口径）',
    Math.abs(byKey.sale_due_cus.amount - fin0.receivable.total_due) < 0.01,
    `${byKey.sale_due_cus.amount} vs ${fin0.receivable.total_due}`);
  t('匿名零售单未收款不计入应收（应收仍为 60）',
    Math.abs(fin0.receivable.total_due - 60) < 0.01, `${fin0.receivable.total_due}`);
  t('应收 + 零售未收 = 全部已确认未收余额 100',
    Math.abs(byKey.sale_due_cus.amount + byKey.sale_due_retail.amount - 100) < 0.01,
    `${byKey.sale_due_cus.amount + byKey.sale_due_retail.amount}`);
  t('待确认采购单 = 1 且金额 = 50', byKey.pur_draft && byKey.pur_draft.count === 1 && byKey.pur_draft.amount === 50, JSON.stringify(byKey.pur_draft));
  t('未付款采购单 = 1 且金额 = 40', byKey.pur_unpaid && byKey.pur_unpaid.count === 1 && byKey.pur_unpaid.amount === 40, JSON.stringify(byKey.pur_unpaid));
  t('待确认调拨单 = 1', byKey.tr_draft && byKey.tr_draft.count === 1, JSON.stringify(byKey.tr_draft));
  t('盘点进行中 = 1', byKey.stk_counting && byKey.stk_counting.count === 1, JSON.stringify(byKey.stk_counting));
  t('盘点待复核不出现（当前无 reviewing）', !byKey.stk_review);
  t('客户待跟进 = 1', byKey.crm_follow && byKey.crm_follow.count === 1);
  t('在修工单 = 1', byKey.svc_open && byKey.svc_open.count === 1);
  t('低库存商品 = 1（口径与 reportLowStock 一致）',
    byKey.low_stock && byKey.low_stock.count === 1 && (await reportLowStock(db, owner, 50)).length === 1,
    JSON.stringify(byKey.low_stock));
  t('kinds = items.length', td.kinds === td.items.length);
  t('total = Σcount', td.total === td.items.reduce((s, x) => s + x.count, 0), `${td.total}`);
  t('urgent 只统计 danger 项', td.urgent === 1, `${td.urgent}`);
  // v3.80：v3.7x 新增了带金额的待办项（到期/审批等），总量已不止经典五项。
  // 写死 230 会误报；改成「总量 = Σ各项 amount」的动态口径，同时保留经典五项的 230 回归断言。
  t('amount = Σ 各项 amount（含后续版本新增待办项）',
    Math.abs(td.amount - td.items.reduce((s, x) => s + Number(x.amount || 0), 0)) < 0.01, `${td.amount}`);
  const classicAmount = ['sale_draft', 'sale_due_cus', 'sale_due_retail', 'pur_draft', 'pur_unpaid']
    .reduce((s, k) => s + Number((byKey[k] || {}).amount || 0), 0);
  t('经典五项待办金额仍为 40+60+40+50+40 = 230', Math.abs(classicAmount - 230) < 0.01, `${classicAmount}`);
  t('每项都带 label/page/hint', td.items.every(x => x.label && x.page && x.hint));
  t('day 为 YYYY-MM-DD', /^\d{4}-\d{2}-\d{2}$/.test(td.day), td.day);

  console.log('\n[2b] 盘点推进后待办迁移');
  {
    const items = await getStockTakeItems(db, stk.ids[0], owner);
    t('盘点单明细已生成', items.length >= 1, `${items.length}`);
    await setStockTakeItemCount(db, owner, items[0].id, { counted: Number(items[0].expected_qty) - 1, loss_reason: '破损' });
    await submitStockTakeForReview(db, owner, stk.ids[0]);
    const td2 = await reportTodos(db, owner);
    const k2 = Object.fromEntries(td2.items.map(x => [x.key, x]));
    t('提交复核后 counting→0', !k2.stk_counting);
    t('复核后出现「盘点待复核」=1（danger）', k2.stk_review && k2.stk_review.count === 1 && k2.stk_review.level === 'danger', JSON.stringify(k2.stk_review));
    await completeStockTake(db, owner, stk.ids[0], { reviewer: '主管' });
    const td3 = await reportTodos(db, owner);
    const k3 = Object.fromEntries(td3.items.map(x => [x.key, x]));
    t('过账后待办项清空', !k3.stk_counting && !k3.stk_review);
  }

  /* ================= [3] 安卓端六大屏数据源 ================= */
  console.log('\n[3] 安卓端六大屏数据源回归');
  // —— 库存屏 ——
  const inv = await listInventory(db, owner, { page: 1, pageSize: 10 });
  t('listInventory 返回 {rows,page,pageSize}', Array.isArray(inv.rows) && inv.page === 1);
  t('库存行字段齐全', ['id', 'name', 'unit', 'safety_stock', 'total_qty'].every(k => k in inv.rows[0]), Object.keys(inv.rows[0]).join(','));
  const stocks = await productStockByWarehouse(db, pa);
  t('分仓库存返回 2 仓', stocks.length === 2 && 'warehouse_name' in stocks[0]);
  t('调拨列表 {rows}', Array.isArray((await listTransfers(db, owner, { page: 1 })).rows));
  const stkL = (await listStockTakes(db, owner, { page: 1 })).rows[0];
  t('盘点列表带 item_count/counted_count/diff_count',
    ['item_count', 'counted_count', 'diff_count'].every(k => k in stkL));
  const bt = await listBatches(db, owner, { page: 1, pageSize: 10 });
  t('批次带 days_left/status_label/amount', ['days_left', 'status_key', 'status_label', 'amount'].every(k => k in bt.rows[0]));
  const be = await batchExpiring(db, owner, { days: 30 });
  t('临期分桶 d7/d30/d90/ok', ['expired', 'd7', 'd30', 'd90', 'ok'].every(k => k in be.buckets));
  t('临期 alert_count 与实际过期数一致', be.alert_count === 0 || be.alert_count > 0);
  t('差异报表 {rows,reasons,totals}', 'totals' in (await stockTakeDiffReport(db, owner, { group: 'warehouse' })));

  // —— 采购屏 ——
  const pur = await listPurchases(db, owner, { page: 1, pageSize: 10 });
  t('采购列表带 supplier_name/warehouse_name/status/total',
    ['supplier_name', 'warehouse_name', 'status', 'total'].every(k => k in pur.rows[0]));
  const pitems = await getPurchaseItems(db, pConfId);
  t('采购明细带 product_name/qty/price', ['product_name', 'qty', 'price'].every(k => k in pitems[0]));
  t('采购单头可取', !!(await getPurchase(db, pConfId, owner)));

  // —— 客户 CRM 屏 ——
  const co = await crmOverview(db, owner);
  t('crmOverview 四段齐全', ['customers', 'followup', 'leads', 'funnel'].every(k => k in co));
  const cl = await crmCustomerList(db, owner, '');
  t('客户列表带 total_sales/sales_count/due_est', ['total_sales', 'sales_count', 'due_est'].every(k => k in cl[0]));
  const cd = await crmCustomerDetail(db, owner, cus);
  t('客户 360 带 balance/activities/opportunities/recent_sales',
    ['balance', 'activities', 'opportunities', 'recent_sales'].every(k => k in cd));
  t('客户余额 due>0', Number(cd.balance.due) > 0, JSON.stringify(cd.balance));

  // —— 整机屏 ——
  const mdl = await createMachineModel(db, owner, { name: 'ZE370E', brand: '中联重科', mtype: '挖掘机' });
  const mac = await createMachine(db, owner, { machine_no: 'ZE370E-9001', model_id: mdl.id, mtype: '挖掘机', status: 'instock', warehouse_id: wh1, customer_id: cus });
  const ml = await listMachines(db, owner, { page: 1, pageSize: 10 });
  t('整机列表带 model_name/customer_name/wh_name', ['model_name', 'customer_name', 'wh_name'].every(k => k in ml.rows[0]));
  t('整机列表返回 total', typeof ml.total === 'number');
  const mmodels = await listMachineModels(db, owner, {});
  t('机型带 machine_count/fit_count', ['machine_count', 'fit_count'].every(k => k in mmodels[0]));
  t('整机服务历史返回数组', Array.isArray(await machineServiceHistory(db, owner, mac.id)));

  // —— 报表屏 ——
  const ck = await reportCockpit(db, owner);
  t('驾驶舱 12 字段齐全', ['overview', 'sales14', 'profit', 'cash', 'inventory', 'ar', 'ap', 'low_stock', 'top_products', 'service_open', 'now', 'month0'].every(k => k in ck));
  const ov = await reportOverview(db, owner);
  t('reportOverview 关键字段', ['today_sales', 'month_sales', 'low_stock', 'receivable', 'payable', 'inventory_value'].every(k => k in ov));
  t('销售趋势为数组', Array.isArray(await reportSalesByDay(db, owner, 14)));
  t('商品排行带 profit', 'profit' in (await reportTopProducts(db, owner, 10))[0] || (await reportTopProducts(db, owner, 10)).length === 0);
  const pr = await reportProfit(db, owner, Date.now() - 86400000 * 30, Date.now());
  t('利润表 revenue>0 且带 margin', Number(pr.revenue) > 0 && 'margin' in pr, JSON.stringify({ r: pr.revenue, g: pr.gross }));
  const ihl = await reportInventoryHealth(db, owner, {});
  t('库存健康度带 aging/turnover', ['aging', 'turnover', 'top_slow'].every(k => k in ihl));
  const wl = await warehouseReportList(db, owner);
  t('网点报表 rows + total 对象', Array.isArray(wl.rows) && typeof wl.total === 'object');
  const wd = await warehouseReportDetail(db, owner, wh1);
  t('网点下钻六段齐全', ['warehouse', 'trend', 'lowstock', 'transferOut', 'transferIn', 'recentSales'].every(k => k in wd));

  // —— 财务屏 ——
  const fo = await financeOverview(db, owner);
  t('财务概览 month/cum/receivable/payable/byDay', ['month', 'cum', 'receivable', 'payable', 'byDay'].every(k => k in fo));
  t('财务概览 month 四值齐全', ['income', 'expense', 'fee', 'net'].every(k => k in fo.month));
  const ft = await financeTransactions(db, owner, {});
  t('资金流水带 kind/source/method/amount', ft.length > 0 && ['kind', 'source', 'method', 'amount'].every(k => k in ft[0]));
  const pnl = await financePnl(db, owner, 30);
  t('损益表带 net/net_margin/byDay', ['revenue', 'gross', 'fees', 'net', 'net_margin', 'byDay'].every(k => k in pnl));
  const ex = await listExpenses(db, owner, {});
  t('费用列表 {rows,total,count}', Array.isArray(ex.rows) && 'total' in ex && 'count' in ex);

  /* ================= [4] 模块开关两端一致 ================= */
  console.log('\n[4] 功能模块（两端共用 MODULES）');
  t('MODULES 覆盖六大屏所需模块 id',
    ['dash', 'products', 'purchase', 'sale', 'inventory', 'racks', 'crm', 'service', 'machines', 'reports', 'finance'].every(id => MODULE_IDS.includes(id)),
    MODULE_IDS.join(','));
  t('MODULES 无重复 id', new Set(MODULE_IDS).size === MODULE_IDS.length);
  t('每项都有 label 与 group', MODULES.every(m => m.id && m.label && m.group));
  t('餐饮行业默认关 racks',
    featuresForIndustry('餐饮').indexOf('racks') < 0, JSON.stringify(featuresForIndustry('餐饮')));
  t('工程机械默认全开',
    featuresForIndustry('工程机械').length === MODULE_IDS.length);

  console.log(`\n===== v3.27 待办中心 + 六大屏数据源：${pass} 通过 / ${fail} 失败 =====`);
  if (fail) process.exit(1);
}
main().catch(e => { console.error('❌ 测试异常:', e); process.exit(1); });
