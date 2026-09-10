// 数据结构探针：为安卓端六大业务屏 dump 真实返回结构（离线，不联网）
// 运行：node --experimental-sqlite test/node/probe_mobile_api.mjs [--full]
import { readFileSync, readdirSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import {
  createWarehouse, createProduct, adjustInventory,
  initBatchesFromStock, addBatchStock, listBatches, batchExpiring,
  createParty, listParties,
  createPurchase, confirmPurchase, listPurchases, getPurchase, getPurchaseItems,
  createSale, confirmSale,
  createTransfer, confirmTransfer, listTransfers, getTransfer, getTransferItems,
  createStockTake, listStockTakes, getStockTake, getStockTakeItems, setStockTakeItemCount,
  submitStockTakeForReview, completeStockTake, stockTakeDiffReport,
  createMachineModel, createMachine, listMachines, listMachineModels, machineServiceHistory,
  crmOverview, crmCustomerList, crmCustomerDetail,
  addExpense, listExpenses, expensesByCategory, financeOverview, financeTransactions, financePnl,
  reportOverview, reportSalesByDay, reportTopProducts, reportProfit, reportProfitByDay,
  reportCockpit, reportLowStock, reportInventoryHealth, warehouseReportList, warehouseReportDetail,
  listInventory, listRacks, rackView, rackStats, agingReport, EXPENSE_CATEGORIES,
  productStockByWarehouse,
} from '../../worker/src/store.js';

const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
const FULL = process.argv.includes('--full');
const out = [];
function head(t) { out.push('\n######## ' + t); }
function dump(label, v, maxLen = FULL ? 4000 : 900) {
  if (v === undefined) { out.push(`— ${label}: undefined`); return; }
  if (Array.isArray(v)) {
    const k = v.length ? Object.keys(v[0]).join(',') : '(empty)';
    out.push(`— ${label}: Array(${v.length}) keys=[${k}]`);
    if (v.length) out.push('   [0] ' + clip(JSON.stringify(v[0]), maxLen));
  } else if (v && typeof v === 'object') {
    out.push(`— ${label}: Object keys=[${Object.keys(v).join(',')}]`);
    out.push('   ' + clip(JSON.stringify(v), maxLen));
  } else {
    out.push(`— ${label}: ${JSON.stringify(v)}`);
  }
}
const clip = (s, n) => (s.length > n ? s.slice(0, n) + ' …' : s);

async function main() {
  const db = makeD1();
  applySql(db, schema);
  const migDir = new URL('../../worker/schema_migrations/', import.meta.url);
  for (const f of readdirSync(migDir).filter(x => x.endsWith('.sql')).sort()) applySql(db, readFileSync(new URL(f, migDir), 'utf8'));

  const owner = 9901, uid = 9902, now = Date.now();
  db.exec(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(${uid},'p@t','探针','商户','x',${now})`);
  db.raw.prepare(`INSERT INTO workspaces(id,name,type,owner_user_id,status,industry,created_at) VALUES(?,?,?,?,?,?,?)`)
    .run(owner, '探针账套', 'company', uid, 'opened', '工程机械', now);

  // ---------- 基础数据 ----------
  const wh1 = await createWarehouse(db, owner, '中心库', '园区A', { kind: 'hub', code: 'HUB' });
  const wh2 = await createWarehouse(db, owner, '服务站库房', '园区B', { kind: 'station', code: 'STA', parent_id: wh1 });
  const p1 = await createProduct(db, owner, { name: '液压滤芯', unit: '个', cost_price: 120, sale_price: 200, material_code: 'MC-HY001', safety_stock: 30, track_batch: 1, shelf_life_days: 365, category_id: null });
  const p2 = await createProduct(db, owner, { name: '斗齿', unit: '个', cost_price: 80, sale_price: 150, barcode: '6901234567890', safety_stock: 100 });
  const p3 = await createProduct(db, owner, { name: '机油桶', unit: '桶', cost_price: 300, sale_price: 420, safety_stock: 20 });
  const p4 = await createProduct(db, owner, { name: '行走马达', unit: '台', cost_price: 8800, sale_price: 12800, material_code: 'MC-WM001' });
  await adjustInventory(db, owner, p1, wh1, 200);
  await adjustInventory(db, owner, p2, wh1, 60);
  await adjustInventory(db, owner, p3, wh2, 8);
  await adjustInventory(db, owner, p4, wh1, 4);
  await initBatchesFromStock(db, owner, {});
  await addBatchStock(db, owner, { productId: p1, warehouseId: wh1, batchNo: 'B260201', qty: 40, cost: 118, expireAt: '2026-12-31', refType: 'purchase' });
  await addBatchStock(db, owner, { productId: p1, warehouseId: wh1, batchNo: 'B260101', qty: 10, cost: 115, expireAt: '2026-09-20', refType: 'purchase' });

  const sup = await createParty(db, 'suppliers', owner, { name: '中联备件供应处', phone: '13800000001', addr: '长沙' });
  const cus = await createParty(db, 'customers', owner, { name: '内蒙服务站', phone: '13900000001', addr: '呼和浩特', level: 'A' });
  const cus2 = await createParty(db, 'customers', owner, { name: '包头工程队', phone: '13900000002', level: 'B' });

  // ---------- 单据 ----------
  const pid = await createPurchase(db, owner, { warehouse_id: wh1, supplier_id: sup }, [
    { product_id: p2, qty: 40, price: 78 }, { product_id: p3, qty: 12, price: 295 }]);
  await confirmPurchase(db, owner, pid);
  const sid = await createSale(db, owner, { customer_id: cus, warehouse_id: wh1 }, [
    { product_id: p1, qty: 20, price: 200 }, { product_id: p2, qty: 10, price: 155 }]);
  await confirmSale(db, owner, sid);
  const sid2 = await createSale(db, owner, { customer_id: cus2, warehouse_id: wh1 }, [
    { product_id: p4, qty: 1, price: 12600 }]);
  await confirmSale(db, owner, sid2);
  const tid = await createTransfer(db, owner, { from_wh: wh1, to_wh: wh2, note: '服务站补货' }, [{ product_id: p2, qty: 15 }]);
  await confirmTransfer(db, owner, tid);

  const stk = await createStockTake(db, owner, { warehouse_ids: [wh1], kind: 'full', operator_name: '张工', note: '月末盘点' });
  dump('createStockTake 返回', stk);
  const takeId = stk.ids[0];
  {
    const t = await getStockTake(db, takeId, owner);
    const items = await getStockTakeItems(db, takeId, owner);
    dump('getStockTake', t);
    dump('getStockTakeItems', items);
    if (items.length) {
      // 制造一条盘亏
      await setStockTakeItemCount(db, owner, items[0].id, { counted: Number(items[0].book_qty || items[0].qty || 0) - 2, loss_reason: '破损' });
      await submitStockTakeForReview(db, owner, takeId);
      await completeStockTake(db, owner, takeId, { reviewer: '主管', loss_note: '盘亏 2 件' });
    }
  }

  const mdl = await createMachineModel(db, owner, { name: 'ZE370E', brand: '中联重科', mtype: '挖掘机' });
  const mac = await createMachine(db, owner, { machine_no: 'ZE370E-0001', model_id: mdl.id, mtype: '挖掘机', status: 'instock', warehouse_id: wh1, customer_id: cus });
  const mac2 = await createMachine(db, owner, { machine_no: 'ZTC250-0088', model_id: null, mtype: '起重机', status: 'sold', customer_id: cus });

  await addExpense(db, owner, { category: (EXPENSE_CATEGORIES[0] && (EXPENSE_CATEGORIES[0].id || EXPENSE_CATEGORIES[0])) || '运费', amount: 1200, method: 'wechat', note: '发货运费', happened_at: now }, uid);
  await addExpense(db, owner, { category: '差旅', amount: 860, method: 'cash', note: '服务站出差', happened_at: now - 86400000 * 3 }, uid);

  // 客户跟进/商机
  db.exec(`INSERT INTO customer_activities(owner,customer_id,kind,content,next_follow_at,created_at,created_by)
           VALUES(${owner},${cus},'visit','上门拜访，确认配件需求',${now + 86400000 * 2},${now},${uid})`);
  db.exec(`INSERT INTO customer_leads(owner,name,phone,source,status,note,created_at)
           VALUES(${owner},'鄂尔多斯矿业','13700000001','展会','new','意向采购整机',${now})`);
  db.exec(`INSERT INTO customer_opportunities(owner,customer_id,name,amount,stage,expect_close_at,win_rate,note,created_at,created_by)
           VALUES(${owner},${cus},'2026 年配件年框',86000,'negotiate','2026-10-01',60,'年采购框架',${now},${uid})`);

  // ---------- dump ----------
  head('库存屏');
  dump('listInventory(page1)', await listInventory(db, owner, { page: 1, pageSize: 5 }));
  dump('listInventory(warehouseId)', await listInventory(db, owner, { warehouseId: wh1, page: 1, pageSize: 5 }));
  dump('listInventory(lowStock)', await listInventory(db, owner, { lowStock: true, page: 1, pageSize: 5 }));
  dump('listInventory(q=滤)', await listInventory(db, owner, { q: '滤', page: 1, pageSize: 5 }));
  dump('reportLowStock', await reportLowStock(db, owner, 20));
  dump('productStockByWarehouse(p1)', await productStockByWarehouse(db, p1));
  dump('reportInventoryHealth', await reportInventoryHealth(db, owner, {}));
  dump('listRacks', await listRacks(db, owner, {}));
  dump('rackView', await rackView(db, owner, { page: 1 }));
  dump('rackStats', await rackStats(db, owner, {}));

  head('调拨 / 盘点 / 批次');
  dump('listTransfers', await listTransfers(db, owner, { page: 1 }));
  dump('getTransfer', await getTransfer(db, tid, owner));
  dump('getTransferItems', await getTransferItems(db, tid));
  dump('listStockTakes', await listStockTakes(db, owner, { page: 1, pageSize: 5 }));
  dump('getStockTake(完成)', await getStockTake(db, takeId, owner));
  dump('getStockTakeItems(完成)', await getStockTakeItems(db, takeId, owner));
  dump('stockTakeDiffReport', await stockTakeDiffReport(db, owner, { group: 'warehouse' }));
  dump('listBatches', await listBatches(db, owner, { page: 1, pageSize: 5 }));
  dump('batchExpiring(30)', await batchExpiring(db, owner, { days: 30 }));

  head('采购屏');
  dump('listPurchases', await listPurchases(db, owner, { page: 1, pageSize: 5 }));
  dump('getPurchase', await getPurchase(db, pid, owner));
  dump('getPurchaseItems', await getPurchaseItems(db, pid));
  dump('listParties(suppliers)', await listParties(db, 'suppliers', owner));

  head('客户 CRM 屏');
  dump('listParties(customers)', await listParties(db, 'customers', owner));
  dump('crmOverview', await crmOverview(db, owner));
  dump('crmCustomerList', await crmCustomerList(db, owner, ''));
  dump('crmCustomerDetail', await crmCustomerDetail(db, owner, cus));

  head('整机档案屏');
  dump('listMachineModels', await listMachineModels(db, owner, {}));
  dump('listMachines', await listMachines(db, owner, { page: 1, pageSize: 5 }));
  dump('machineServiceHistory', await machineServiceHistory(db, owner, mac.id));

  head('报表屏');
  dump('reportCockpit', await reportCockpit(db, owner));
  dump('reportOverview', await reportOverview(db, owner));
  dump('reportSalesByDay(14)', await reportSalesByDay(db, owner, 14));
  dump('reportTopProducts(10)', await reportTopProducts(db, owner, 10));
  dump('reportProfit(30d)', await reportProfit(db, owner, Date.now() - 86400000 * 30, Date.now()));
  dump('reportProfitByDay(14d)', await reportProfitByDay(db, owner, Date.now() - 86400000 * 14, Date.now()));
  dump('warehouseReportList', await warehouseReportList(db, owner));
  dump('warehouseReportDetail', await warehouseReportDetail(db, owner, wh1));

  head('财务屏');
  dump('financeOverview', await financeOverview(db, owner));
  dump('financeTransactions', await financeTransactions(db, owner, {}));
  dump('financePnl(30d)', await financePnl(db, owner, 30));
  dump('listExpenses', await listExpenses(db, owner, {}));
  dump('expensesByCategory', await expensesByCategory(db, owner, 0, now));
  dump('agingReport(customer)', await agingReport(db, owner, 'customer'));
  dump('EXPENSE_CATEGORIES', EXPENSE_CATEGORIES);

  console.log(out.join('\n'));
  console.log('\n✅ probe 完成');
}
main().catch(e => { console.error('❌ probe 失败:', e); process.exit(1); });
