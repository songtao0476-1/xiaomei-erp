// v3.61「容差单一真源 + 业务日期时区口径」自测
// 运行： node --test test/node/v361_day_eps.test.mjs
// 背景（承接已记录遗留项 + 自主盘点出的同类短板）：
//   ① 容差漂移：收付款/退款/凭证平衡侧硬编码 0.005，与发票侧 INV_EPS(1e-6) 各写一份，
//      前端 web/index.html 又写了十几份 —— 边界上会出现「前端放行、后端拒」。
//   ② 时区口径：Workers 运行时是 UTC，而「今天」在多处用 new Date() 的本地字段（=UTC）取：
//      中国用户每天 00:00–08:00 会看到逾期少 1 天、质保到期少 1 天、单号日期是昨天、
//      报表「今日/本月」少算 8 小时、会计期间在月初错月、分享页时间早 8 小时。
//   本测试覆盖：常量单一真源、day.js 时区换算、store 发票逾期 today 覆盖、服务端各处口径接线。
import { readFileSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import {
  listInvoices, invoiceSummary, invoiceOverdueDays, INV_EPS, MONEY_EPS,
} from '../../worker/src/store.js';
import {
  SITE_TZ_OFFSET_MIN, validDay, dayStr, dayDiff, resolveToday, tzOffsetOf,
  dayStartTs, monthStartTs, monthOf, ymdCompact, fmtDateTime,
} from '../../worker/src/day.js';

const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
const repo = new URL('../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, repo), 'utf8');

let pass = 0, fail = 0;
const t = (n, c, extra = '') => { if (c) { pass++; console.log(`  ✅ ${n}`); } else { fail++; console.log(`  ❌ ${n} ${extra}`); } };

/* 关键时间锚点：UTC 2026-09-29T17:00Z = 北京 2026-09-30 01:00（正是「UTC 还是昨天」的窗口） */
const UTC_TS = Date.parse('2026-09-29T17:00:00Z');
const BJ = 480;
const H = 3600000;

/* ---------- 1. 容差常量单一真源 ---------- */
const eps = read('worker/src/eps.js');
t('① eps.js 定义两个容差常量（发票线 1e-6 / 金额结清线 0.005）',
  /export const INV_EPS = 1e-6;/.test(eps) && /export const MONEY_EPS = 0\.005;/.test(eps));
t('② store.js 从 eps.js 引入并转出（不再本地声明）',
  /import \{ INV_EPS, MONEY_EPS \} from '\.\/eps\.js';/.test(read('worker/src/store.js'))
  && !/export const INV_EPS\s*=/.test(read('worker/src/store.js')));
t('③ 运行时导出值正确', INV_EPS === 1e-6 && MONEY_EPS === 0.005,
  `${INV_EPS}/${MONEY_EPS}`);

/** 检出「参与运算」的 0.005（行注释与块注释里的历史说明不算） */
const hard = (src) => (src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
  .match(/(^|[^\d.])0\.005/g) || []).length;
const acct = read('worker/src/accounting.js');
const fpq = read('worker/src/fpq/index.js');
const web = read('web/index.html');
const wxjs = read('weapp/pages/invoices/invoices.js');
t('④ accounting.js 无 0.005 硬编码且引入 MONEY_EPS',
  hard(acct) === 0 && /import \{ MONEY_EPS \} from '\.\/eps\.js';/.test(acct), `残留 ${hard(acct)} 处`);
t('⑤ fpq/index.js 无 0.005 硬编码且引入 MONEY_EPS',
  hard(fpq) === 0 && /import \{ MONEY_EPS \} from '\.\.\/eps\.js';/.test(fpq), `残留 ${hard(fpq)} 处`);
t('⑥ web/index.html 仅保留 FX 兜底值一处 0.005（其余全走 FX.moneyEps）',
  hard(web) === 1 && /const FX=\{moneyEps:0\.005,invEps:1e-6/.test(web), `残留 ${hard(web)} 处`);
t('⑦ 小程序端不出现硬编码容差（用后端下发 inv_eps）', hard(wxjs) === 0, `残留 ${hard(wxjs)} 处`);

/* ---------- 2. day.js 时区换算 ---------- */
t('⑧ 站点默认偏移 = UTC+8', SITE_TZ_OFFSET_MIN === 480);
t('⑨ dayStr 按站点时区取日期（UTC 17:00 = 北京次日 01:00）',
  dayStr(UTC_TS, BJ) === '2026-09-30' && dayStr(UTC_TS, 0) === '2026-09-29',
  `${dayStr(UTC_TS, BJ)} / ${dayStr(UTC_TS, 0)}`);
t('⑩ validDay 只认严格 YYYY-MM-DD（含时分秒可截断，斜杠/短横线简写一律拒绝）',
  validDay('2026-09-30') === '2026-09-30' && validDay('2026-09-30 12:00:00') === '2026-09-30'
  && validDay('2026-9-30') === '' && validDay('2026/09/30') === '' && validDay(null) === '');
t('⑪ dayDiff 返回整天数（后 - 前），非法输入返回 0',
  dayDiff('2026-09-30', '2026-09-28') === 2 && dayDiff('2026-09-28', '2026-09-30') === -2
  && dayDiff('bad', '2026-09-28') === 0);
t('⑫ resolveToday：客户端日期优先，非法/缺失回落站点当天',
  resolveToday('2026-01-05', UTC_TS) === '2026-01-05'
  && resolveToday('2026/01/05', UTC_TS) === '2026-09-30'
  && resolveToday('', UTC_TS, 0) === '2026-09-29');
t('⑬ tzOffsetOf：合法值生效（含 0 = UTC 站点），非法/越界/未配置回落 UTC+8',
  tzOffsetOf({ TZ_OFFSET: '480' }) === 480 && tzOffsetOf({ TZ_OFFSET: '60' }) === 60
  && tzOffsetOf({ TZ_OFFSET: '0' }) === 0 && tzOffsetOf({ TZ_OFFSET: 0 }) === 0
  && tzOffsetOf({ TZ_OFFSET: '' }) === 480 && tzOffsetOf({}) === 480
  && tzOffsetOf({ TZ_OFFSET: 'abc' }) === 480 && tzOffsetOf({ TZ_OFFSET: '9999' }) === 480
  && tzOffsetOf(null) === 480,
  JSON.stringify([tzOffsetOf({ TZ_OFFSET: '0' }), tzOffsetOf(null)]));
const OFF = BJ * 60000;
t('⑭ dayStartTs = 站点当天 00:00；dayStartTs(…,0) = UTC 当天 00:00（两者都严格落在整日边界）',
  dayStartTs(UTC_TS, BJ) === Date.parse('2026-09-29T16:00:00Z')
  && dayStartTs(UTC_TS, 0) === Date.parse('2026-09-29T00:00:00Z')
  && UTC_TS - dayStartTs(UTC_TS, BJ) === 1 * H && UTC_TS - dayStartTs(UTC_TS, 0) === 17 * H,
  `${new Date(dayStartTs(UTC_TS, BJ)).toISOString()} / ${new Date(dayStartTs(UTC_TS, 0)).toISOString()}`);
t('⑮ 旧口径把「日界」定在北京 08:00（时区错位证据）：UTC 起点换算到北京是 08:00，新起点才是 00:00',
  new Date(dayStartTs(UTC_TS, 0) + OFF).getUTCHours() === 8
  && new Date(dayStartTs(UTC_TS, BJ) + OFF).getUTCHours() === 0
  && dayStartTs(UTC_TS, BJ) - dayStartTs(UTC_TS, 0) === 16 * H);
t('⑯ monthStartTs = 站点当月 1 日 00:00；monthOf 跨月边界正确',
  monthStartTs(UTC_TS, BJ) === Date.parse('2026-08-31T16:00:00Z')
  && monthOf(UTC_TS, BJ) === '2026-09' && monthOf(UTC_TS, 0) === '2026-09'
  && monthOf(Date.parse('2026-09-30T17:00:00Z'), BJ) === '2026-10',
  `${monthOf(Date.parse('2026-09-30T17:00:00Z'), BJ)}`);
t('⑰ ymdCompact / fmtDateTime 同口径',
  ymdCompact(UTC_TS, BJ) === '20260930' && ymdCompact(UTC_TS, 0) === '20260929'
  && fmtDateTime(UTC_TS, BJ) === '2026-09-30 01:00:00' && fmtDateTime(UTC_TS, 0) === '2026-09-29 17:00:00',
  fmtDateTime(UTC_TS, BJ));

/* ---------- 3. store 发票逾期：today 可显式覆盖 ---------- */
const inv = { amount: 1000, settled_amt: 0, status: 'issued', due_date: '2026-09-28' };
t('⑱ 显式 today 覆盖站点日期：9/28 到期，今天 10/5 → 逾期 7 天',
  invoiceOverdueDays(inv, UTC_TS, '2026-10-05') === 7,
  String(invoiceOverdueDays(inv, UTC_TS, '2026-10-05')));
t('⑲ today 传到期日当天 → 0（当天不算逾期）', invoiceOverdueDays(inv, UTC_TS, '2026-09-28') === 0);
t('⑳ today 非法 → 回落站点当天（2026-09-30）→ 逾期 2 天',
  invoiceOverdueDays(inv, UTC_TS, '2026/10/05') === 2,
  String(invoiceOverdueDays(inv, UTC_TS, '2026/10/05')));
t('㉑ 不传 today 时按站点时区（同一 UTC 时刻在 UTC+8 / UTC 两种站点下结论不同）',
  invoiceOverdueDays(inv, UTC_TS) === 2 && invoiceOverdueDays({ ...inv, due_date: '2026-09-29' }, UTC_TS) === 1);

/* ---------- 4. listInvoices：today/tz 透传 + 回显 + 容差下发 ---------- */
function freshDb() {
  const db = makeD1();
  applySql(db, schema);
  const ins = (s) => db.exec(s);
  const A = 101;
  ins(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(${A},'u${A}@t','老板','账套','x',${UTC_TS})`);
  ins(`INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,industry,created_at) VALUES(${A},'账套','company',${A},'opened',${UTC_TS},'批发零售',${UTC_TS})`);
  ins(`INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(${A},${A},'owner',${UTC_TS})`);
  const add = (code, due, settled = 0) => ins(`INSERT INTO invoices(owner,code,order_kind,order_id,order_code,party_id,customer_name,invoice_type,amount,status,note,created_at,direction,party_kind,settled_amt,due_date)
    VALUES(${A},'${code}','manual',0,'',NULL,'客户','普通发票',1000,'issued','',${UTC_TS},'out','customer',${settled},'${due}')`);
  add('F-PAST', '2026-09-28');            // 站点今天（9/30）已逾期
  add('F-FUTURE', '2026-10-10');          // 站点今天未到期
  add('F-SETTLED', '2026-09-28', 1000);   // 已结清
  return { db, A };
}

const { db, A } = freshDb();
const base = await listInvoices(db, A, { limit: 100 });
t('㉒ 列表回显本次判定口径（today / tz_offset / inv_eps / money_eps），today 默认取站点当天',
  base.today === resolveToday('', Date.now(), SITE_TZ_OFFSET_MIN)
  && base.tz_offset === 480 && base.inv_eps === INV_EPS && base.money_eps === MONEY_EPS,
  JSON.stringify({ today: base.today, tz: base.tz_offset, inv: base.inv_eps, money: base.money_eps }));
t('㉓ tz 参可切换「今天」口径（tz=0 → UTC 日期；tz=480 → 站点日期，与 resolveToday 一致）',
  (await listInvoices(db, A, { limit: 1, tz: 0 })).today === resolveToday('', Date.now(), 0)
  && (await listInvoices(db, A, { limit: 1, tz: 480 })).today === resolveToday('', Date.now(), 480));

const ov0 = await listInvoices(db, A, { overdue: 1, today: '2026-09-30', limit: 100 });
t('㉔ 指定 today=2026-09-30：仅 1 张逾期（F-PAST；F-FUTURE 未到期、F-SETTLED 已结清）',
  ov0.hit_total === 1 && ov0.rows[0].code === 'F-PAST', `hit_total=${ov0.hit_total}`);

const ovLate = await listInvoices(db, A, { overdue: 1, today: '2026-10-11', limit: 100 });
t('㉔b 指定 today=2026-10-11：F-FUTURE(10-10 到期) 也逾期，共 2 张且都带 overdue_days',
  ovLate.hit_total === 2 && ovLate.rows.every((r) => r.overdue_days > 0)
  && ovLate.rows.find((r) => r.code === 'F-FUTURE').overdue_days === 1,
  JSON.stringify(ovLate.rows.map((r) => [r.code, r.overdue_days])));

t('㉔c 传 tz=0 时回显 tz_offset=0（UTC 站点口径不会被兜底成 480）',
  (await listInvoices(db, A, { limit: 1, tz: 0 })).tz_offset === 0);

const ovFuture = await listInvoices(db, A, { overdue: 1, today: '2030-01-01', limit: 100 });
t('㉕ today 覆盖为 2030-01-01：原「未到期」的 F-FUTURE 也进逾期集合（客户端日期优先）',
  ovFuture.hit_total === 2 && ovFuture.rows.some((r) => r.code === 'F-FUTURE')
  && ovFuture.today === '2030-01-01' && ovFuture.rows.every((r) => r.overdue_days > 0),
  JSON.stringify({ n: ovFuture.hit_total, today: ovFuture.today }));

const ovNone = await listInvoices(db, A, { overdue: 1, today: '2000-01-01', limit: 100 });
t('㉖ today 覆盖为 2000-01-01：逾期集合清空（证明覆盖真的进了 SQL 条件）',
  ovNone.hit_total === 0 && ovNone.summary.overdue_cnt === 0, `hit_total=${ovNone.hit_total}`);

t('㉗ today 非法时回落站点日期（与不传 today 的结果完全一致，不会静默变成「全部逾期」）',
  JSON.stringify(await listInvoices(db, A, { overdue: 1, today: 'x/1/1', limit: 100 }))
  === JSON.stringify(await listInvoices(db, A, { overdue: 1, limit: 100 })));

const ovTz = await listInvoices(db, A, { overdue: 1, tz: 0, limit: 100 });
t('㉘ tz=0 时按 UTC 站点判定（tz_offset 必须回显 0 而不是被 || 兜成 480）',
  ovTz.tz_offset === 0 && ovTz.today === resolveToday('', Date.now(), 0)
  && ovTz.rows.every((r) => r.overdue_days === invoiceOverdueDays(r, Date.now(), ovTz.today)));

const sumFuture = await invoiceSummary(db, A, { today: '2030-01-01' });
const sumNow = await invoiceSummary(db, A, { today: '2026-09-30' });
const listSame = await listInvoices(db, A, { overdue: 1, today: '2026-09-30', limit: 100 });
t('㉙ 看板逾期口径与列表同源：today=2030 时 2 张，today=2026-09-30 时 1 张（与列表命中集一致）',
  sumFuture.overdue.count === 2 && sumNow.overdue.count === 1
  && sumNow.overdue.count === listSame.hit_total
  && sumNow.today === '2026-09-30' && sumNow.tz_offset === 480,
  JSON.stringify({ f: sumFuture.overdue.count, n: sumNow.overdue.count }));

/* ---------- 5. 服务端其它「今天」口径接线（静态契约） ---------- */
const store = read('worker/src/store.js');
const idx = read('worker/src/index.js');
const share = read('worker/src/shareRender.js');
const wrangler = read('worker/wrangler.toml');
t('㉚ store.snYmd 委托 day.js（质保到期日/过期判定不再用 UTC 日期）',
  /function snYmd\(ts\) \{\s*\n\s*return dayStr\(ts, SITE_TZ_OFFSET_MIN\);/.test(store));
t('㉛ 单号生成用 ymdCompact（非 UTC 手搓日期）',
  /const ymd = ymdCompact\(Date\.now\(\), SITE_TZ_OFFSET_MIN\);/.test(store)
  && !/d\.getFullYear\(\)\}.*getMonth/.test(store.split('async function nextCode')[1].slice(0, 400)));
t('㉜ 报表「今日/本月」起点改用 dayStartTs/monthStartTs（不再 setHours(0)/本地月初）',
  /const t0 = dayStartTs\(Date\.now\(\), SITE_TZ_OFFSET_MIN\);/.test(store)
  && /const month0 = monthStartTs\(Date\.now\(\), SITE_TZ_OFFSET_MIN\);/.test(store)
  && /const month0 = monthStartTs\(now, SITE_TZ_OFFSET_MIN\);/.test(store));
t('㉝ 会计期间 periodOf 走 monthOf（月初不再错月）',
  /function periodOf\(ts\) \{\s*\n\s*return monthOf\(/.test(read('worker/src/accounting.js')));
t('㉞ 分享页时间格式化改站点时区（fmtTs/fdt）',
  /export function fmtTs\(ts, offsetMin = SITE_TZ_OFFSET_MIN\) \{\s*\n\s*return dayStr\(ts, offsetMin\);/.test(share)
  && /const fdt = \(ts\) => fmtDateTime\(ts\);/.test(share));
t('㉟ 每日备份按站点日期分片（与账套业务日期一致）',
  (idx.match(/const date = dayStr\(Date\.now\(\), tzOffsetOf\(env\)\);/g) || []).length === 2
  && /const today = dayStr\(Date\.now\(\), tzOffsetOf\(env\)\);\s*\n\s*if \(globalThis\.__xmBackupDone === today\)/.test(idx));
t('㊱ /api/me 下发 inv_eps / money_eps / tz_offset / today',
  /inv_eps: INV_EPS/.test(idx) && /money_eps: MONEY_EPS/.test(idx)
  && /tz_offset: tzOffsetOf\(env\)/.test(idx) && /today: dayStr\(Date\.now\(\), tzOffsetOf\(env\)\)/.test(idx));
t('㊲ 发票四个读接口均透传 today / tz',
  (idx.match(/today: url\.searchParams\.get\('today'\)/g) || []).length >= 4
  && (idx.match(/tz: tzOffsetOf\(env\)/g) || []).length >= 4);
t('㊳ wrangler.toml 暴露 TZ_OFFSET=480（可部署期调整站点时区）',
  /TZ_OFFSET\s*=\s*"480"/.test(wrangler));

/* ---------- 6. 前端接线（静态契约） ---------- */
t('㊴ web 端 FX 全局（兜底 0.005/1e-6）+ fxApply 由 /api/me 覆盖 + fxQ 追 today 参数',
  /const FX=\{moneyEps:0\.005,invEps:1e-6,today:'',tzOffset:480\};/.test(web)
  && /function fxApply\(d\)\{/.test(web) && /if\(me>0&&me<1\)FX\.moneyEps=me;/.test(web)
  && /if\(ie>0&&ie<1\)FX\.invEps=ie;/.test(web)
  && /FX\.tzOffset=Number\(d\.tz_offset\)/.test(web)
  && /function fxTodayQS\(\)\{return FX\.today\?\('today='/.test(web)
  && /function fxQ\(url\)\{const t=fxTodayQS\(\);return t\?/.test(web));
t('㊵ 登录与切账套都会刷新 FX（含 applyPerms 分支）',
  (web.match(/fxApply\(/g) || []).length >= 3);
t('㊶ 发票请求（列表/看板、详情、候选）均带 today 参数',
  /get\(fxQ\('\/api\/invoices'\+qs\)\)/.test(web) && /get\(fxQ\('\/api\/invoices'\+qs\)\)/.test(web)
  && /get\(fxQ\('\/api\/invoices\/'\+id\)\)/.test(web) && /get\(fxQ\(`\/api\/invoices\/\$\{id\}\/candidates`\)\)/.test(web));

console.log(`\n${fail === 0 ? '✅' : '❌'} v361 容差单一真源 + 时区口径：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
