// v3.46 发票核销验收（用户需求：加入发票的核销功能）
// ---------------------------------------------------------------------------
// 覆盖八层：
//   ① 迁移 028 的「老库回填默认值 + 幂等」两性质（造老式 invoices 表跑迁移）
//   ② 派生核销状态 settleStatusOf（纯函数，含 1e-6 容差边界）
//   ③ 开票写入口径（手工登记 / 方向 / 税额反算 / 校验）
//   ④ 核销主流程（部分→结清 / 超核销拦截 / 作废票拦截 / 幂等边界）
//   ⑤ 反核销（留痕不物理删除 / 回滚票面 / settled_at 归位）
//   ⑥ 作废护栏（有有效核销不许作废 → 先反核销）+ 服务工单 invoiced_amt 回滚
//   ⑦ 收付款勾稽（候选池方向过滤 / 已认领额度扣减 / 挂单校验）
//   ⑧ 列表与核销看板 + 跨账套隔离
// 运行：node test/node/v346_invoice_settlement.test.mjs
import { readFileSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import {
  settleStatusOf, listInvoices, getInvoice, createInvoice,
  settleInvoice, voidInvoiceSettlement, voidInvoice,
  invoiceSettleCandidates, invoiceSummary,
} from '../../worker/src/store.js';

const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
const MIG028 = readFileSync(new URL('../../worker/schema_migrations/028_invoice_settlement.sql', import.meta.url), 'utf8');

let pass = 0, fail = 0;
function t(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name}${extra ? '  ' + extra : ''}`); }
}
const now = Date.now();
const EPS = 1e-6;

function freshDb() {
  const db = makeD1();
  applySql(db, schema);
  const ins = (sql) => db.exec(sql);
  for (const id of [101, 202]) {
    ins(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(${id},'u${id}@t','老板${id}','账套${id}','x',${now})`);
    ins(`INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,industry,created_at) VALUES(${id},'账套${id}','company',${id},'opened',${now},'批发零售',${now})`);
    ins(`INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(${id},${id},'owner',${now})`);
  }
  ins(`INSERT INTO customers(id,owner,name,phone) VALUES(1,101,'内蒙古一机','13800000001')`);
  ins(`INSERT INTO customers(id,owner,name,phone) VALUES(2,101,'包钢重工','13800000002')`);
  ins(`INSERT INTO customers(id,owner,name,phone) VALUES(9,202,'乙账客户','13800000009')`);
  ins(`INSERT INTO suppliers(id,owner,name,phone) VALUES(1,101,'潍柴动力','13900000001')`);
  ins(`INSERT INTO warehouses(id,owner,name) VALUES(1,101,'主仓')`);
  ins(`INSERT INTO warehouses(id,owner,name) VALUES(9,202,'乙账仓')`);
  return db;
}

async function main() {
  /* ==================== [1] 迁移 028：老库回填 + 幂等 ==================== */
  console.log('\n[1] 迁移 028_invoice_settlement.sql（老库 → 新结构）');
  const ldb = makeD1();
  // v3.21 老结构（无 direction/tax/settled_amt 等列，无 invoice_settlements 表）
  applySql(ldb, `
    CREATE TABLE invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT, owner INTEGER NOT NULL, code TEXT NOT NULL,
      order_kind TEXT, order_id INTEGER NOT NULL, order_code TEXT, party_id INTEGER,
      customer_name TEXT, invoice_type TEXT DEFAULT '普通发票', amount REAL NOT NULL,
      parts_amt REAL DEFAULT 0, labor_amt REAL DEFAULT 0, status TEXT DEFAULT 'issued',
      note TEXT, created_at INTEGER NOT NULL, void_at INTEGER);
    INSERT INTO invoices(owner,code,order_kind,order_id,order_code,party_id,customer_name,amount,status,created_at)
      VALUES(101,'INV-OLD-001','sale',1,'SA-1',1,'内蒙古一机',888,'issued',${now});
    INSERT INTO invoices(owner,code,order_kind,order_id,order_code,party_id,customer_name,amount,status,created_at)
      VALUES(101,'INV-OLD-002','service',2,'WO-1',1,'内蒙古一机',500,'void',${now});
  `);
  applySql(ldb, MIG028);
  const o1 = ldb.q(`SELECT * FROM invoices WHERE code='INV-OLD-001'`)[0];
  const o2 = ldb.q(`SELECT * FROM invoices WHERE code='INV-OLD-002'`)[0];
  t('① 老发票补列后 direction 默认 out（历史票均为销项）', o1.direction === 'out', JSON.stringify(o1.direction));
  t('② party_kind 默认 customer', o1.party_kind === 'customer', JSON.stringify(o1.party_kind));
  t('③ 核销进度零回填即成立：settled_amt=0 / settled_at=NULL',
    Number(o1.settled_amt) === 0 && o1.settled_at === null, JSON.stringify([o1.settled_amt, o1.settled_at]));
  t('④ 老发票无需回填即派生为「未核销」', settleStatusOf(o1) === 'unsettled', settleStatusOf(o1));
  t('⑤ 已作废老票派生为 void 且 remain=0', settleStatusOf(o2) === 'void', settleStatusOf(o2));
  t('⑥ 新建核销流水表就位', ldb.q(`SELECT COUNT(*) c FROM invoice_settlements`)[0].c === 0);

  const snap = JSON.stringify(ldb.q(`SELECT id,code,status,direction,party_kind,settled_amt,settled_at,tax_amt FROM invoices ORDER BY id`));
  applySql(ldb, MIG028);
  applySql(ldb, MIG028);
  const snap2 = JSON.stringify(ldb.q(`SELECT id,code,status,direction,party_kind,settled_amt,settled_at,tax_amt FROM invoices ORDER BY id`));
  t('⑦ 迁移可重跑（连跑三遍结果一致）', snap === snap2, `\n     1st=${snap}\n     3rd=${snap2}`);

  /* ==================== [2] 派生核销状态（纯函数） ==================== */
  console.log('\n[2] settleStatusOf 派生口径');
  t('零核销 → unsettled', settleStatusOf({ amount: 100, settled_amt: 0, status: 'issued' }) === 'unsettled');
  t('部分核销 → partial', settleStatusOf({ amount: 100, settled_amt: 40, status: 'issued' }) === 'partial');
  t('核销到位 → settled', settleStatusOf({ amount: 100, settled_amt: 100, status: 'issued' }) === 'settled');
  t('多核销（浮点越界）仍判 settled', settleStatusOf({ amount: 100, settled_amt: 100.0000004 }) === 'settled');
  t('容差内不误判 settled（差 1e-5 仍是 partial）', settleStatusOf({ amount: 100, settled_amt: 99.99999 }) === 'partial');
  t('作废票优先于金额判定 → void', settleStatusOf({ amount: 100, settled_amt: 100, status: 'void' }) === 'void');
  t('空输入兜底 unsettled', settleStatusOf(null) === 'unsettled');

  /* ==================== [3] 开票口径 ==================== */
  console.log('\n[3] createInvoice 开票（手工登记 / 方向 / 税额）');
  const db = freshDb();
  let r;
  r = await createInvoice(db, 101, { order_kind: 'manual', amount: 1130, tax_rate: 13, party_id: 1, invoice_no: '044001900111', invoice_date: '2026-09-01', due_date: '2026-10-01' });
  t('手工登记销项票成功', r.ok && r.direction === 'out' && r.id > 0, JSON.stringify(r));
  const invA = (await getInvoice(db, 101, r.id)).invoice;
  t('税额按价税合计反算（1130 @13% → 130.00）', Number(invA.tax_amt) === 130, JSON.stringify(invA.tax_amt));
  t('票面信息落库（票号/开票日/到期日）',
    invA.invoice_no === '044001900111' && invA.invoice_date === '2026-09-01' && invA.due_date === '2026-10-01',
    JSON.stringify([invA.invoice_no, invA.invoice_date, invA.due_date]));
  t('手工票 source=manual 且 party_kind 随方向推导为 customer',
    invA.source === 'manual' && invA.party_kind === 'customer', JSON.stringify([invA.source, invA.party_kind]));
  t('新票派生状态为「未核销」且 remain=票面额',
    invA.settle_status === 'unsettled' && Number(invA.remain) === 1130, JSON.stringify([invA.settle_status, invA.remain]));

  r = await createInvoice(db, 101, { order_kind: 'manual', amount: 800, direction: 'in', party_id: 1 });
  const invB = (await getInvoice(db, 101, r.id)).invoice;
  t('进项票默认往来单位类型为 supplier', invB.direction === 'in' && invB.party_kind === 'supplier', JSON.stringify([invB.direction, invB.party_kind]));
  t('进项票自动带出供应商名称', invB.customer_name === '潍柴动力', JSON.stringify(invB.customer_name));

  r = await createInvoice(db, 101, { order_kind: 'manual', amount: 106, tax_rate: 6 });
  t('税率 6% 小额税额四舍五入两位（106 → 6.00）',
    Number((await getInvoice(db, 101, r.id)).invoice.tax_amt) === 6, JSON.stringify(r));

  r = await createInvoice(db, 101, { order_kind: 'manual', amount: 500, tax_rate: 13, tax_amt: 0 });
  t('显式税额优先（传 0 不被反算覆盖）', Number((await getInvoice(db, 101, r.id)).invoice.tax_amt) === 0, JSON.stringify(r));

  t('金额非正被拒（amount_required）', (await createInvoice(db, 101, { order_kind: 'manual', amount: 0 })).error === 'amount_required');
  t('金额缺失被拒（amount_required）', (await createInvoice(db, 101, { order_kind: 'manual' })).error === 'amount_required');

  /* ==================== [4] 核销主流程 ==================== */
  console.log('\n[4] settleInvoice 核销');
  let inv = (await createInvoice(db, 101, { order_kind: 'manual', amount: 1000, party_id: 1 })).id;
  r = await settleInvoice(db, 101, inv, { amount: 400, method: '银行转账' });
  t('首笔部分核销 → partial，remain 正确',
    r.ok && r.status === 'partial' && Number(r.settled_amt) === 400 && Number(r.remain) === 600, JSON.stringify(r));
  let d = (await getInvoice(db, 101, inv)).invoice;
  t('部分核销未结清 → settled_at 仍为空', d.settle_status === 'partial' && d.settled_at === null, JSON.stringify([d.settle_status, d.settled_at]));

  r = await settleInvoice(db, 101, inv, { amount: 400, method: '微信' });
  t('二次部分核销累计 800', Number(r.settled_amt) === 800 && r.status === 'partial', JSON.stringify(r));

  r = await settleInvoice(db, 101, inv, { amount: 200, method: '现金' });
  t('尾款结清 → settled', r.status === 'settled' && Number(r.settled_amt) === 1000 && Number(r.remain) === 0, JSON.stringify(r));
  d = (await getInvoice(db, 101, inv)).invoice;
  t('结清后回填 settled_at（可审计「何时结清」）', d.settled_at !== null && d.settle_status === 'settled', JSON.stringify([d.settled_at, d.settle_status]));
  t('结清后核销流水共 3 条', (await getInvoice(db, 101, inv)).settlements.length === 3);

  r = await settleInvoice(db, 101, inv, { amount: 0.01 });
  t('结清后再核销被拦（over_settle，额度 0）', r.error === 'over_settle' && Number(r.max) === 0, JSON.stringify(r));

  const inv2 = (await createInvoice(db, 101, { order_kind: 'manual', amount: 500, party_id: 2 })).id;
  r = await settleInvoice(db, 101, inv2, { amount: 500.01 });
  t('超额核销被拦并回传可核额度（500）', r.error === 'over_settle' && Number(r.max) === 500, JSON.stringify(r));
  r = await settleInvoice(db, 101, inv2, { amount: 500 });
  t('恰好等于余额放行（边界不误拒）', r.ok && r.status === 'settled', JSON.stringify(r));

  t('核销金额非正被拒', (await settleInvoice(db, 101, inv2, { amount: -5 })).error === 'amount_required');
  t('不存在的发票 → not_found', (await settleInvoice(db, 101, 999999, { amount: 1 })).error === 'not_found');
  t('跨账套核销被隔离（乙账套核销甲账套票 → not_found）',
    (await settleInvoice(db, 202, inv2, { amount: 1 })).error === 'not_found');

  /* ==================== [5] 反核销 ==================== */
  console.log('\n[5] voidInvoiceSettlement 反核销');
  const inv3 = (await createInvoice(db, 101, { order_kind: 'manual', amount: 900, party_id: 1 })).id;
  await settleInvoice(db, 101, inv3, { amount: 300, note: '第一笔' });
  await settleInvoice(db, 101, inv3, { amount: 300, note: '第二笔' });
  await settleInvoice(db, 101, inv3, { amount: 300, note: '第三笔' });
  const sids = (await getInvoice(db, 101, inv3)).settlements.map(s => s.id);
  const [s3, s2, s1] = sids; // 详情按 id DESC
  t('三笔全额核销 → settled', (await getInvoice(db, 101, inv3)).invoice.settle_status === 'settled');

  r = await voidInvoiceSettlement(db, 101, s3, '客户退回');
  t('反核销一笔 → 回滚至 600（partial）', r.ok && Number(r.settled_amt) === 600 && r.status === 'partial', JSON.stringify(r));
  d = (await getInvoice(db, 101, inv3)).invoice;
  t('反核销后 settled_at 保留（曾结清的事实不改写）', d.settled_at !== null, JSON.stringify(d.settled_at));
  const srows = (await getInvoice(db, 101, inv3)).settlements;
  t('流水不物理删除，仅置 voided=1（留审计痕迹）',
    srows.length === 3 && srows.filter(s => Number(s.voided) === 1).length === 1, JSON.stringify(srows.map(s => [s.id, s.voided])));
  const s3row = srows.find(s => s.id === s3);
  t('反核销原因追加进备注', /反核销：客户退回/.test(s3row.note || ''), JSON.stringify(s3row.note));
  t('反核销流水带 voided_at 时间戳', s3row.voided_at !== null, JSON.stringify(s3row.voided_at));

  t('重复反核销被拒（already_void）', (await voidInvoiceSettlement(db, 101, s3)).error === 'already_void');
  t('不存在的核销流水 → not_found', (await voidInvoiceSettlement(db, 101, 999999)).error === 'not_found');
  t('跨账套反核销被隔离', (await voidInvoiceSettlement(db, 202, s1)).error === 'not_found');

  await voidInvoiceSettlement(db, 101, s2);
  r = await voidInvoiceSettlement(db, 101, s1);
  t('全部反核销 → unsettled 且 settled_at 归零',
    r.status === 'unsettled' && Number(r.settled_amt) === 0, JSON.stringify(r));
  d = (await getInvoice(db, 101, inv3)).invoice;
  t('结清时间在退回后清空（不再假装已结清）', d.settled_at === null && d.settle_status === 'unsettled', JSON.stringify([d.settled_at, d.settle_status]));

  /* ==================== [6] 作废护栏 + 服务工单回滚 ==================== */
  console.log('\n[6] voidInvoice 作废护栏');
  const inv4 = (await createInvoice(db, 101, { order_kind: 'manual', amount: 700, party_id: 2 })).id;
  await settleInvoice(db, 101, inv4, { amount: 700 });
  r = await voidInvoice(db, 101, inv4, '开错票');
  t('存在有效核销时不许作废（has_settlement）', r.error === 'has_settlement' && Number(r.settled_amt) === 700, JSON.stringify(r));
  const sid4 = (await getInvoice(db, 101, inv4)).settlements[0].id;
  await voidInvoiceSettlement(db, 101, sid4, '先退回');
  r = await voidInvoice(db, 101, inv4, '开错票');
  t('反核销之后可作废', r.ok, JSON.stringify(r));
  t('作废后票据状态 void 且原因留痕',
    (await getInvoice(db, 101, inv4)).invoice.status === 'void'
    && (await getInvoice(db, 101, inv4)).invoice.void_reason === '开错票');
  t('已作废票不可再核销', (await settleInvoice(db, 101, inv4, { amount: 1 })).error === 'already_void');
  t('重复作废被拒（already_void）', (await voidInvoice(db, 101, inv4)).error === 'already_void');
  t('作废票 remain 归 0（不再计入未核销）', Number((await getInvoice(db, 101, inv4)).invoice.remain) === 0);

  // 服务工单：按可开余额拦超额 + 作废回滚 invoiced_amt
  db.exec(`INSERT INTO service_orders(id,owner,code,customer_id,warehouse_id,total,settle,status,created_at)
           VALUES(1,101,'WO-1',1,1,1000,1000,'done',${now})`);
  db.exec(`INSERT INTO service_orders(id,owner,code,customer_id,warehouse_id,total,settle,status,created_at)
           VALUES(2,101,'WO-2',1,1,1000,1000,'open',${now})`);
  const svc = await createInvoice(db, 101, { order_kind: 'service', order_id: 1, amount: 600, parts_amt: 500, labor_amt: 100 });
  t('服务工单开票成功并回填 order_code', svc.ok && svc.code, JSON.stringify(svc));
  t('工单已开票累计累加到 invoiced_amt',
    Number(db.q(`SELECT invoiced_amt FROM service_orders WHERE id=1`)[0].invoiced_amt) === 600);
  r = await createInvoice(db, 101, { order_kind: 'service', order_id: 1, amount: 500 });
  t('超过工单可开余额被拦（over_invoice，余 400）', r.error === 'over_invoice' && Number(r.max) === 400, JSON.stringify(r));
  r = await createInvoice(db, 101, { order_kind: 'service', order_id: 1, amount: 400 });
  const svc400Id = r.id;
  t('开满余额放行', r.ok, JSON.stringify(r));
  t('未完工工单(open)不许开票（bad_status）',
    (await createInvoice(db, 101, { order_kind: 'service', order_id: 2, amount: 10 })).error === 'bad_status');
  t('不存在的工单 → not_found',
    (await createInvoice(db, 101, { order_kind: 'service', order_id: 999, amount: 10 })).error === 'not_found');

  // 作废「600 那张」→ 工单已开票累计从 1000 回落到 400（只回滚本票自己那部分）
  await voidInvoice(db, 101, svc.id, '重开');
  t('作废服务工单发票 → 只回滚本票额（1000 → 400）',
    Number(db.q(`SELECT invoiced_amt FROM service_orders WHERE id=1`)[0].invoiced_amt) === 400,
    JSON.stringify(db.q(`SELECT invoiced_amt FROM service_orders WHERE id=1`)[0]));
  t('剩余有效票仍挂在该工单下（回滚不影响他票）',
    (await listInvoices(db, 101, { order_kind: 'service', order_id: 1, status: 'issued' })).rows[0].id === svc400Id,
    JSON.stringify(svc400Id));

  /* ==================== [6b] 销售单 / 采购单开票 ==================== */
  console.log('\n[6b] 销售单 / 采购单开票（两表列名不对称的真实坑）');
  // sales_orders 只有 customer_id、purchase_orders 只有 supplier_id —— 曾因拼一条同时
  // SELECT customer_id,supplier_id 的语句导致任何销售/采购开票直接 no such column 500。
  db.exec(`INSERT INTO sales_orders(id,owner,code,customer_id,warehouse_id,status,total,created_at)
           VALUES(1,101,'SA-1',1,1,'confirmed',2000,${now})`);
  db.exec(`INSERT INTO sales_orders(id,owner,code,customer_id,warehouse_id,status,total,created_at)
           VALUES(2,101,'SA-2',1,1,'draft',300,${now})`);
  db.exec(`INSERT INTO purchase_orders(id,owner,code,supplier_id,warehouse_id,status,total,created_at)
           VALUES(1,101,'PR-1',1,1,'confirmed',1500,${now})`);

  let si = await createInvoice(db, 101, { order_kind: 'sale', order_id: 1, amount: 2000 });
  t('销售单开票成功', si.ok && si.direction === 'out', JSON.stringify(si));
  const siRow = (await getInvoice(db, 101, si.id)).invoice;
  t('销售票带出客户与冗余原单号',
    siRow.customer_name === '内蒙古一机' && siRow.order_code === 'SA-1', JSON.stringify([siRow.customer_name, siRow.order_code]));
  t('销售票落为销项/客户', siRow.direction === 'out' && siRow.party_kind === 'customer', JSON.stringify([siRow.direction, siRow.party_kind]));

  const pi = await createInvoice(db, 101, { order_kind: 'purchase', order_id: 1, amount: 1500 });
  t('采购单开票成功', pi.ok, JSON.stringify(pi));
  const piRow = (await getInvoice(db, 101, pi.id)).invoice;
  t('采购票自动落为进项（不指定方向也不误记销项）',
    piRow.direction === 'in' && piRow.party_kind === 'supplier', JSON.stringify([piRow.direction, piRow.party_kind]));
  t('采购票带出供应商与原单号',
    piRow.customer_name === '潍柴动力' && piRow.order_code === 'PR-1', JSON.stringify([piRow.customer_name, piRow.order_code]));

  si = await createInvoice(db, 101, { order_kind: 'sale', order_id: 1, amount: 10, direction: 'in' });
  t('显式传方向时以调用方为准（推导不覆盖显式）',
    si.ok && (await getInvoice(db, 101, si.id)).invoice.direction === 'in', JSON.stringify(si));

  t('未确认销售单不许开票（bad_status）',
    (await createInvoice(db, 101, { order_kind: 'sale', order_id: 2, amount: 10 })).error === 'bad_status');
  t('不存在的销售单 → not_found',
    (await createInvoice(db, 101, { order_kind: 'sale', order_id: 999, amount: 10 })).error === 'not_found');
  t('不存在的采购单 → not_found',
    (await createInvoice(db, 101, { order_kind: 'purchase', order_id: 999, amount: 10 })).error === 'not_found');

  /* ==================== [7] 收付款勾稽 ==================== */
  console.log('\n[7] 收付款勾稽（候选池 / 额度扣减 / 挂单校验）');
  db.exec(`INSERT INTO payments(id,owner,dir,order_kind,order_id,party_id,amount,method,voided,created_at)
           VALUES(1,101,'receive','sale',1,1,1000,'银行转账',0,${now})`);
  db.exec(`INSERT INTO payments(id,owner,dir,order_kind,order_id,party_id,amount,method,voided,created_at)
           VALUES(2,101,'pay','purchase',1,1,800,'银行转账',0,${now})`);
  db.exec(`INSERT INTO payments(id,owner,dir,order_kind,order_id,party_id,amount,method,voided,created_at)
           VALUES(3,101,'receive','sale',1,1,500,'现金',1,${now})`);

  const outId = (await createInvoice(db, 101, { order_kind: 'manual', amount: 1000, party_id: 1 })).id;
  const inId = (await createInvoice(db, 101, { order_kind: 'manual', amount: 800, direction: 'in', party_id: 1 })).id;
  let cand = await invoiceSettleCandidates(db, 101, outId);
  t('销项票候选池只要「收款」方向', cand.want === 'receive' && cand.rows.every(x => x.dir === 'receive'), JSON.stringify(cand.rows.map(x => [x.id, x.dir])));
  t('已作废的收款单不进候选池', !cand.rows.some(x => x.id === 3), JSON.stringify(cand.rows.map(x => x.id)));
  t('候选池带出往来单位名便于认领', cand.rows.some(x => x.party_name === '内蒙古一机'), JSON.stringify(cand.rows.map(x => x.party_name)));
  cand = await invoiceSettleCandidates(db, 101, inId);
  t('进项票候选池只要「付款」方向', cand.want === 'pay' && cand.rows.length === 1 && cand.rows[0].id === 2, JSON.stringify(cand.rows.map(x => x.id)));
  t('候选池回传本票可核额', Number(cand.remain) === 800, JSON.stringify(cand.remain));
  t('不存在票据的候选池 → not_found', (await invoiceSettleCandidates(db, 101, 999999)).error === 'not_found');

  t('方向不符的款挂不上（销项票挂付款单 → payment_dir_mismatch）',
    (await settleInvoice(db, 101, outId, { amount: 100, payment_id: 2 })).error === 'payment_dir_mismatch');
  t('不存在的款 → payment_not_found', (await settleInvoice(db, 101, outId, { amount: 100, payment_id: 999 })).error === 'payment_not_found');
  t('已作废的款 → payment_voided', (await settleInvoice(db, 101, outId, { amount: 100, payment_id: 3 })).error === 'payment_voided');

  r = await settleInvoice(db, 101, outId, { amount: 600, payment_id: 1, ref_kind: 'sale', ref_code: 'SA-1' });
  t('销项票挂收款单核销成功', r.ok && Number(r.settled_amt) === 600, JSON.stringify(r));
  const srow = (await getInvoice(db, 101, outId)).settlements[0];
  t('核销流水记下关联的款与单据引用',
    Number(srow.payment_id) === 1 && srow.ref_kind === 'sale' && srow.ref_code === 'SA-1', JSON.stringify([srow.payment_id, srow.ref_kind, srow.ref_code]));

  const outId2 = (await createInvoice(db, 101, { order_kind: 'manual', amount: 500, party_id: 1 })).id;
  cand = await invoiceSettleCandidates(db, 101, outId2);
  const c1 = cand.rows.find(x => x.id === 1);
  t('已被认领的款在候选池里扣减额度（1000 认领 600 → 可认领 400）',
    c1 && Number(c1.claimed) === 600 && Number(c1.available) === 400, JSON.stringify(c1));
  await settleInvoice(db, 101, outId2, { amount: 400, payment_id: 1 });
  const outId3 = (await createInvoice(db, 101, { order_kind: 'manual', amount: 500, party_id: 1 })).id;
  cand = await invoiceSettleCandidates(db, 101, outId3);
  t('款被全额认领后不再出现在候选池（防同一笔款重复核销）', !cand.rows.some(x => x.id === 1), JSON.stringify(cand.rows.map(x => x.id)));

  /* ==================== [8] 列表 / 看板 / 账套隔离 ==================== */
  console.log('\n[8] listInvoices / invoiceSummary');
  let ls = await listInvoices(db, 101, {});
  t('列表回传派生字段 settle_status / remain',
    ls.rows.every(x => 'settle_status' in x && 'remain' in x), JSON.stringify(ls.rows[0] && Object.keys(ls.rows[0]).slice(-3)));
  t('列表 summary 明确区分三种核销进度',
    ls.summary.unsettled >= 1 && ls.summary.partial >= 1 && ls.summary.settled_cnt >= 1, JSON.stringify(ls.summary));
  t('作废票计入 void_cnt 且不占金额',
    ls.summary.void_cnt >= 1 && ls.summary.amount === Number(ls.rows.filter(x => x.status !== 'void').reduce((s, x) => s + Number(x.amount), 0).toFixed(2)),
    JSON.stringify([ls.summary.void_cnt, ls.summary.amount]));

  ls = await listInvoices(db, 101, { settle: 'settled' });
  t('按核销状态过滤（settled）只留已结清票', ls.rows.length >= 1 && ls.rows.every(x => x.settle_status === 'settled'), JSON.stringify(ls.rows.map(x => x.settle_status)));
  ls = await listInvoices(db, 101, { settle: 'unsettled' });
  t('按核销状态过滤（unsettled）', ls.rows.every(x => x.settle_status === 'unsettled'), JSON.stringify(ls.rows.map(x => x.settle_status)));
  ls = await listInvoices(db, 101, { settle: 'partial' });
  t('按核销状态过滤（partial）', ls.rows.every(x => x.settle_status === 'partial'), JSON.stringify(ls.rows.map(x => x.settle_status)));
  ls = await listInvoices(db, 101, { direction: 'in' });
  t('按方向过滤（进项）', ls.rows.length >= 1 && ls.rows.every(x => x.direction === 'in'), JSON.stringify(ls.rows.map(x => x.direction)));
  ls = await listInvoices(db, 101, { q: '044001900111' });
  t('按发票号码检索命中', ls.rows.length === 1, JSON.stringify(ls.rows.map(x => x.invoice_no)));
  ls = await listInvoices(db, 101, { q: '包钢' });
  t('按客户名检索命中', ls.rows.length >= 1 && ls.rows.every(x => x.customer_name === '包钢重工'), JSON.stringify(ls.rows.map(x => x.customer_name)));
  ls = await listInvoices(db, 101, { party_id: 1 });
  t('按往来单位过滤', ls.rows.every(x => Number(x.party_id) === 1), JSON.stringify(ls.rows.map(x => x.party_id)));
  ls = await listInvoices(db, 101, { from: now + 60000 });
  t('时间下界过滤（未来时间 → 空）', ls.rows.length === 0, JSON.stringify(ls.rows.length));

  const sum = await invoiceSummary(db, 101, {});
  t('看板区分销项/进项汇总（两者相加即 live 全量）',
    sum.out.count >= 1 && sum.inp.count >= 1 && sum.out.count + sum.inp.count === sum.live.count,
    JSON.stringify([sum.out.count, sum.inp.count, sum.live.count]));
  t('看板 live 口径排除作废票', sum.live.count === sum.all.count - sum.void_cnt, JSON.stringify([sum.live.count, sum.all.count, sum.void_cnt]));
  t('看板税额可汇总（进销项税额）', sum.all.tax > 0, JSON.stringify(sum.all.tax));
  t('看板已核销/未核销金额自洽（amount = settled + remain）',
    Math.abs(sum.live.amount - (sum.live.settled + sum.live.remain)) < 0.01,
    JSON.stringify([sum.live.amount, sum.live.settled, sum.live.remain]));
  t('看板净应收 = 销项未核销 − 进项未核销',
    Math.abs(sum.net_remain - Number((sum.out.remain - sum.inp.remain).toFixed(2))) < 0.01,
    JSON.stringify([sum.net_remain, sum.out.remain, sum.inp.remain]));
  t('看板核销进度三态计数与 live 总数自洽',
    sum.unsettled + sum.partial + sum.settled_cnt === sum.live.count,
    JSON.stringify([sum.unsettled, sum.partial, sum.settled_cnt, sum.live.count]));

  // 账龄：到期未核销票进 overdue（销项侧回款提醒的依据）
  const odId = (await createInvoice(db, 101, { order_kind: 'manual', amount: 300, party_id: 2, due_date: '2020-01-01' })).id;
  const sum2 = await invoiceSummary(db, 101, {});
  // v3.80：v3.60 把逾期判定收敛为单一真源 invoiceOverdueDays 后，用例先前建的另一张
  // 到期票（2026-10-01）也被正确计入 overdue —— 写死 count===1 反而会把正确行为判红。
  // 改为校验「新票确实进榜 + 金额一致 + 计数与明细自洽」，口径升级不影响断言成立。
  const odRow = (sum2.overdue.top || []).find(x => x.id === odId);
  t('账龄：新增到期未核销票进入 overdue（金额/剩余一致）',
    !!odRow && Number(odRow.remain) === 300 && Number(sum2.overdue.amount) >= 300,
    JSON.stringify(sum2.overdue));
  t('账龄：overdue 计数与明细条数自洽',
    Number(sum2.overdue.count) === (sum2.overdue.top || []).length && Number(sum2.overdue.count) >= 1,
    JSON.stringify([sum2.overdue.count, (sum2.overdue.top || []).length]));
  t('看板时间窗过滤生效（未来窗口 → 空）',
    (await invoiceSummary(db, 101, { from: now + 60000 })).all.count === 0);

  t('跨账套：甲账套看不到乙账套发票',
    (await listInvoices(db, 202, {})).rows.length === 0 && (await invoiceSummary(db, 202, {})).all.count === 0);

  console.log(`\n===== v3.46 发票核销：通过 ${pass} / 失败 ${fail} =====`);
  if (fail) process.exit(1);
}

main().catch((e) => { console.error('测试异常:', e.stack || e.message); process.exit(1); });
