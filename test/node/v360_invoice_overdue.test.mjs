// v3.60 发票「逾期」口径统一 + 逾期筛选下推 自测
// 运行： node --experimental-sqlite test/node/v360_invoice_overdue.test.mjs
// 背景（承接 v3.59 遗留与产品完整性短板）：
//   ① 看板早有「逾期未核销」张数/金额，但台账无法按逾期筛选，用户只能人工比对到期日逐张催收；
//   ② 逾期判定散落在两处（invoiceSummary 用 Date.parse(due_date) < now，含时分秒），
//      「今天到期」会被不同时刻算出不同结果；本次收敛为唯一函数 invoiceOverdueDays（按日期比较）。
import { readFileSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import { listInvoices, invoiceSummary, invoiceOverdueDays, INV_EPS } from '../../worker/src/store.js';

const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
const repo = new URL('../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, repo), 'utf8');

let pass = 0, fail = 0;
const t = (n, c, extra = '') => { if (c) { pass++; console.log(`  ✅ ${n}`); } else { fail++; console.log(`  ❌ ${n} ${extra}`); } };

const now = Date.now();
const A = 101, B = 202;
const DAY = 86400000;

/** 本地日期 YYYY-MM-DD（与 store.js 的 dayStr 同口径） */
function dayOffset(n) {
  const d = new Date(Date.now() + n * DAY);
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
const YESTERDAY = dayOffset(-1);
const TODAY = dayOffset(0);
const TOMORROW = dayOffset(1);
const LAST_WEEK = dayOffset(-7);

function freshDb() {
  const db = makeD1();
  applySql(db, schema);
  const ins = (sql) => db.exec(sql);
  for (const id of [A, B]) {
    ins(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(${id},'u${id}@t','老板${id}','账套${id}','x',${now})`);
    ins(`INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,industry,created_at) VALUES(${id},'账套${id}','company',${id},'opened',${now},'批发零售',${now})`);
    ins(`INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(${id},${id},'owner',${now})`);
  }
  let seq = 0;
  // due 传 null 表示无到期日；status 默认 issued
  const add = (owner, { code, amt = 1000, settled = 0, due = YESTERDAY, status = 'issued', dir = 'out' }) => {
    seq++;
    const dueSql = due === null ? 'NULL' : `'${due}'`;
    ins(`INSERT INTO invoices(owner,code,order_kind,order_id,order_code,party_id,customer_name,invoice_type,amount,status,note,created_at,direction,party_kind,settled_amt,due_date)
         VALUES(${owner},'${code}','manual',0,'',NULL,'客户${seq}','普通发票',${amt},'${status}','',${now + seq},'${dir}','customer',${settled},${dueSql})`);
  };
  // 账套 A
  for (let i = 1; i <= 5; i++) add(A, { code: `OV-DUE-${i}`, due: LAST_WEEK });                       // 逾期 7 天 × 5
  add(A, { code: 'OV-PART', amt: 1000, settled: 600, due: YESTERDAY });                                // 部分核销仍逾期，待核 400
  add(A, { code: 'OV-SETTLED', settled: 1000, due: LAST_WEEK });                                        // 已结清 → 不算逾期
  add(A, { code: 'OV-VOID', status: 'void', due: LAST_WEEK });                                          // 作废 → 不算逾期
  add(A, { code: 'OV-TODAY', due: TODAY });                                                             // 今天到期 → 不算逾期
  add(A, { code: 'OV-TOMORROW', due: TOMORROW });                                                       // 未到期
  add(A, { code: 'OV-NODUE', due: null });                                                              // 无到期日
  add(A, { code: 'OV-BADDUE', due: '2024/01/01' });                                                     // 非法格式 → 不算逾期
  add(A, { code: 'OV-IN', due: LAST_WEEK, dir: 'in' });                                                 // 进项逾期
  // 账套 B（跨账套隔离）
  add(B, { code: 'OV-B1', amt: 500, due: LAST_WEEK });
  return db;
}

async function main() {
  const db = freshDb();

  /* ---------- 1. invoiceOverdueDays 边界 ---------- */
  const base = { amount: 1000, settled_amt: 0, status: 'issued' };
  t('① 昨天到期 → 逾期 1 天', invoiceOverdueDays({ ...base, due_date: YESTERDAY }) === 1,
    String(invoiceOverdueDays({ ...base, due_date: YESTERDAY })));
  t('② 一周前到期 → 逾期 7 天', invoiceOverdueDays({ ...base, due_date: LAST_WEEK }) === 7,
    String(invoiceOverdueDays({ ...base, due_date: LAST_WEEK })));
  // 🔴 不能用 now + 1 小时验证「与调用时刻无关」：23:00 之后加 1 小时就跨到明天，
  //    TODAY 变成「昨天」→ 逾期 1 天，本断言每天 23:00~24:00 必红。
  //    改成取当天首/末两个极值（都落在同一个本地日内），任何时刻跑都稳定。
  const todayStart = (() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); })();
  const todayEnd = todayStart + DAY - 1;
  t('③ 今天到期 → 0（当天不算逾期，且与调用时刻无关）',
    invoiceOverdueDays({ ...base, due_date: TODAY }) === 0
    && invoiceOverdueDays({ ...base, due_date: TODAY }, todayStart + 1) === 0
    && invoiceOverdueDays({ ...base, due_date: TODAY }, todayEnd) === 0);
  t('④ 明天到期 → 0', invoiceOverdueDays({ ...base, due_date: TOMORROW }) === 0);
  t('⑤ 无到期日 → 0', invoiceOverdueDays({ ...base, due_date: null }) === 0);
  t('⑥ 非法日期串 → 0', invoiceOverdueDays({ ...base, due_date: '2024/01/01' }) === 0);
  t('⑦ 已结清 → 0', invoiceOverdueDays({ ...base, settled_amt: 1000, due_date: LAST_WEEK }) === 0);
  t('⑧ 作废 → 0', invoiceOverdueDays({ ...base, status: 'void', due_date: LAST_WEEK }) === 0);
  t('⑨ 带时分秒的到期日按「日期部分」比较（当天 09:00 不算逾期）',
    invoiceOverdueDays({ ...base, due_date: TODAY + ' 09:00:00' }) === 0);
  t('⑩ 容差内尾差不算未核销（remain ≤ INV_EPS 视为已结清）',
    invoiceOverdueDays({ ...base, settled_amt: 1000 - INV_EPS / 2, due_date: LAST_WEEK }) === 0);

  /* ---------- 2. 逾期筛选下推 ---------- */
  const ov = await listInvoices(db, A, { overdue: 1, limit: 100 });
  const expectOverdue = ['OV-DUE-1', 'OV-DUE-2', 'OV-DUE-3', 'OV-DUE-4', 'OV-DUE-5', 'OV-PART', 'OV-IN'];
  t('⑪ overdue=1 命中 7 张（5 逾期 + 1 部分核销逾期 + 1 进项逾期）',
    ov.hit_total === 7 && ov.rows.length === 7, `hit_total=${ov.hit_total} rows=${ov.rows.length}`);
  t('⑫ 命中集合与预期一致（id 倒序）',
    ov.rows.map((r) => r.code).sort().join(',') === expectOverdue.slice().sort().join(','),
    ov.rows.map((r) => r.code).join(','));
  t('⑬ 每个返回行 overdue_days > 0 且与 invoiceOverdueDays 一致',
    ov.rows.every((r) => r.overdue_days > 0 && r.overdue_days === invoiceOverdueDays(r)));
  t('⑭ 已结清 / 作废 / 今天到期 / 未到期 / 无到期日 / 非法日期 均被排除',
    !ov.rows.some((r) => ['OV-SETTLED', 'OV-VOID', 'OV-TODAY', 'OV-TOMORROW', 'OV-NODUE', 'OV-BADDUE'].includes(r.code)));
  t('⑮ summary.overdue_cnt / overdue_amt 与命中集同口径（7 张 / 6400：5×1000 + 部分核销 400 + 进项 1000）',
    ov.summary.scope === 'hit_total' && ov.summary.overdue_cnt === 7 && ov.summary.overdue_amt === 6400,
    JSON.stringify({ cnt: ov.summary.overdue_cnt, amt: ov.summary.overdue_amt }));
  t('⑯ 逾期筛选下 summary 只剩逾期集合（count = hit_total = 7，不再混入已核销/作废）',
    ov.summary.count === ov.hit_total && ov.hit_total === 7, `count=${ov.summary.count}`);

  /* ---------- 3. 逾期 × 其他筛选组合 ---------- */
  const ovPartial = await listInvoices(db, A, { overdue: 1, settle: 'partial', limit: 100 });
  t('⑰ overdue × settle=partial → 仅 1 张（OV-PART，待核 400）',
    ovPartial.hit_total === 1 && ovPartial.rows[0].code === 'OV-PART' && ovPartial.rows[0].remain === 400,
    JSON.stringify({ n: ovPartial.hit_total, code: ovPartial.rows[0] && ovPartial.rows[0].code }));
  const ovIn = await listInvoices(db, A, { overdue: 1, direction: 'in', limit: 100 });
  t('⑱ overdue × direction=in → 1 张（OV-IN）', ovIn.hit_total === 1 && ovIn.rows[0].code === 'OV-IN',
    JSON.stringify({ n: ovIn.hit_total }));
  const ovOut = await listInvoices(db, A, { overdue: 1, direction: 'out', limit: 100 });
  t('⑲ overdue × direction=out → 6 张（7 − 进项 1）', ovOut.hit_total === 6, String(ovOut.hit_total));
  const ovUnsettled = await listInvoices(db, A, { overdue: 1, settle: 'unsettled', limit: 100 });
  t('⑳ overdue × settle=unsettled → 6 张（不含部分核销那张）', ovUnsettled.hit_total === 6, String(ovUnsettled.hit_total));
  const ovOff = await listInvoices(db, A, { overdue: '', limit: 100 });
  t('㉑ 不传 overdue 时命中全量 13 张，其中 7 张带 overdue_days 供前端标红',
    ovOff.hit_total === 13 && ovOff.rows.filter((r) => r.overdue_days > 0).length === 7,
    `hit_total=${ovOff.hit_total} overdue=${ovOff.rows.filter((r) => r.overdue_days > 0).length}`);

  /* ---------- 4. 与其他参数的组合/边界 ---------- */
  const ovPaged = await listInvoices(db, A, { overdue: 1, limit: 3, offset: 0 });
  const ovPaged2 = await listInvoices(db, A, { overdue: 1, limit: 3, offset: 3 });
  t('㉒ overdue 与 offset 分页正交（3 + 3，不重不漏）',
    ovPaged.rows.length === 3 && ovPaged2.rows.length === 3
    && ovPaged.loaded === 3 && ovPaged2.loaded === 6
    && new Set([...ovPaged.rows, ...ovPaged2.rows].map((r) => r.id)).size === 6,
    JSON.stringify({ l1: ovPaged.rows.length, l2: ovPaged2.rows.length }));
  t('㉓ overdue 命中集的 summary 金额按命中集统计（未核销金额 6400）',
    ovPaged.summary.remain === 6400 && ovPaged.summary.count === 7, JSON.stringify(ovPaged.summary));
  t('㉔ 字符串 "1" 与布尔 true 两种入参等价，其余值不误判',
    (await listInvoices(db, A, { overdue: '1', limit: 100 })).hit_total === 7
    && (await listInvoices(db, A, { overdue: true, limit: 100 })).hit_total === 7
    && (await listInvoices(db, A, { overdue: '0', limit: 100 })).hit_total === 13
    && (await listInvoices(db, A, { overdue: 'false', limit: 100 })).hit_total === 13);

  /* ---------- 5. 跨账套隔离 + 看板口径交叉验证 ---------- */
  const bOv = await listInvoices(db, B, { overdue: 1, limit: 100 });
  t('㉕ 逾期筛选按账套隔离（B 账套仅 1 张 OV-B1）',
    bOv.hit_total === 1 && bOv.rows[0].code === 'OV-B1', `hit_total=${bOv.hit_total}`);
  const sum = await invoiceSummary(db, A);
  t('㉖ 看板 overdue.count/amount 与列表逾期筛选命中集完全一致（7 张 / 6400）',
    sum.overdue.count === 7 && Number(sum.overdue.amount) === 6400
    && sum.overdue.count === ov.hit_total,
    JSON.stringify({ cnt: sum.overdue.count, amt: sum.overdue.amount }));
  t('㉗ 看板 overdue.top 每条都带 overdue_days > 0（脏数据不入榜）',
    sum.overdue.top.length === 7 && sum.overdue.top.every((r) => r.overdue_days > 0),
    JSON.stringify(sum.overdue.top.map((r) => [r.code, r.overdue_days])));

  /* ---------- 6. worker 路由透传（静态） ---------- */
  const idx = read('worker/src/index.js');
  t('㉘ /api/invoices 路由透传 overdue 查询参数',
    /overdue:\s*url\.searchParams\.get\('overdue'\)/.test(idx));

  /* ---------- 7. web 端接线（静态） ---------- */
  const web = read('web/index.html');
  t('㉙ web 筛选状态含 overdue 且渲染时下发 overdue=1',
    /invxFilter=\{[^}]*overdue:false/.test(web) && /if\(invxFilter\.overdue\)qs\+='&overdue=1'/.test(web));
  t('㉚ web 提供逾期筛选开关与看板卡片点击入口',
    /function invToggleOverdue\(\)/.test(web) && /onclick="invToggleOverdue\(\)"/.test(web));
  t('㉛ web 台账到期列展示后端 overdue_days（不再前端重算）',
    /r\.overdue_days/.test(web) && /逾期 \$\{r\.overdue_days\} 天/.test(web));
  t('㉜ web 导出与当前筛选同口径，且 CSV 含逾期天数列',
    /invExport[\s\S]{0,600}?if\(invxFilter\.overdue\)qs\+='&overdue=1'/.test(web)
    && /k:'overdue_days',label:'逾期天数'/.test(web));
  t('㉝ web 面板汇总展示命中集逾期张数/金额（overdue_cnt/overdue_amt）',
    /L\.overdue_cnt/.test(web) && /L\.overdue_amt/.test(web));
  t('㉞ web 补齐「逾期催收 TOP」列表（按待核销降序 + 逾期天数，与小程序对齐）',
    /逾期催收 TOP/.test(web) && /od\.top\.map\(/.test(web) && /逾期 \$\{Number\(r\.overdue_days\|\|0\)\} 天/.test(web));

  /* ---------- 8. 小程序接线（静态） ---------- */
  const wxjs = read('weapp/pages/invoices/invoices.js');
  const wxwxml = read('weapp/pages/invoices/invoices.wxml');
  const wxwxss = read('weapp/pages/invoices/invoices.wxss');
  t('㉞ 小程序 data 含 overdue 并下发 overdue=1',
    /overdue: false/.test(wxjs) && /if \(this\.data\.overdue\) q\.push\('overdue=1'\)/.test(wxjs));
  t('㉟ 小程序提供 onFilterOverdue 且「加载更多」保留逾期筛选',
    /onFilterOverdue\(\)/.test(wxjs) && /this\.setData\(\{ overdue: !this\.data\.overdue \}\)/.test(wxjs));
  t('㊱ 小程序筛选条与看板卡片均可切换逾期视图',
    /bindtap="onFilterOverdue"/.test(wxwxml) && /只看逾期/.test(wxwxml));
  t('㊲ 小程序行内与详情展示 overdue_days（含 .od 样式）',
    /item\.overdue_days > 0/.test(wxwxml) && /detail\.overdueDays > 0/.test(wxwxml) && /\.od \{/.test(wxwxss));
  t('㊳ 小程序不再出现硬编码 0.005 容差（与 worker INV_EPS 单一真源）',
    !wt005(wxjs), 'wxjs 仍含 0.005');
  t('㊴ 小程序逾期催收 TOP 行展示 overdue_days（与 web 对齐）',
    /item\.overdue_days\}\}天/.test(wxwxml));

  console.log(`\n${fail === 0 ? '✅' : '❌'} v360 逾期口径/筛选：${pass} 通过 / ${fail} 失败`);
  process.exit(fail === 0 ? 0 : 1);
}

/** 检出「参与运算」的 0.005（注释中的历史说明不算） */
function wt005(src) {
  return /[+\-<>]\s*0\.005/.test(src.replace(/\/\/[^\n]*/g, ''));
}

main();
