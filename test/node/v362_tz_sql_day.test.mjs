// v3.62「按日分组 SQL 的站点日界」自测
// 运行： node --test test/node/v362_tz_sql_day.test.mjs
// 背景（自主盘点出的同类短板，承接 v3.61 的时区口径统一）：
//   D1 运行环境 TZ=UTC，SQLite 的 'localtime' 修饰符等价于 UTC，于是
//   date(created_at/1000,'unixepoch','localtime') 分出来的「日」是 UTC 日：
//   对 UTC+8 用户，每天 16:00 之前入账的单据会被算进「前一天」，
//   报表按日趋势/现金流日线/分日对账全部与页面「今日」口径打架。
//   本测试用真 SQLite（node:sqlite）跑出实际分组行，而不是只看源码。
import { readFileSync, readdirSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import { financeOverview } from '../../worker/src/store.js';
import { dayStr, dayStartTs, ymdCompact, SITE_TZ_OFFSET_MIN } from '../../worker/src/day.js';
import { makeCode } from '../../worker/src/util.js';

const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
const repo = new URL('../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, repo), 'utf8');
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

let pass = 0, fail = 0;
const t = (n, c, extra = '') => { if (c) { pass++; console.log(`  ✅ ${n}`); } else { fail++; console.log(`  ❌ ${n} ${extra}`); } };

/* ---------- 1. 源码：SQL 日界单一入口，不再出现 'localtime' ---------- */
const store = read('worker/src/store.js');
const storeCode = strip(store);
t('① store.js 不再有参与运算的 \'localtime\'（D1 下它等同 UTC）',
  !/'localtime'/.test(storeCode), `残留 ${(storeCode.match(/'localtime'/g) || []).length} 处`);
t('② 日界 SQL 收敛到 daySql / dtSql 常量（含站点偏移秒 TZ_SHIFT_SEC）',
  /const TZ_SHIFT_SEC = SITE_TZ_OFFSET_MIN \* 60;/.test(storeCode)
  && /const daySql = \(col\) => `date\(\$\{col\}\/1000 \+ \$\{TZ_SHIFT_SEC\},'unixepoch'\)`;/.test(storeCode)
  && /const dtSql = \(col\) => `datetime\(\$\{col\}\/1000 \+ \$\{TZ_SHIFT_SEC\},'unixepoch'\)`;/.test(storeCode));
t('③ 导出单的创建时间字符串（EX_DT）也走 dtSql',
  /const EX_DT=t=>dtSql\(`\$\{t\}\.created_at`\);/.test(store));
t('④ 现金流财务概览的月初改按站点时区（原 setDate(1)+setHours(0) 等于 UTC 月初）',
  /const monthStart = monthStartTs\(now, SITE_TZ_OFFSET_MIN\);/.test(storeCode)
  && !/ms\.setHours\(0, 0, 0, 0\)/.test(storeCode));
t('⑤ util.makeCode 单号日期走 ymdCompact（与 store.nextCode 同口径，不再手搓 UTC 日期）',
  /export function makeCode\(prefix, seq\) \{\s*\n\s*return `\$\{prefix\}-\$\{ymdCompact\(Date\.now\(\), SITE_TZ_OFFSET_MIN\)\}/.test(strip(read('worker/src/util.js'))));

/* ---------- 2. 行为：真 SQLite 下的分日结果 ---------- */
const db = makeD1();
applySql(db, schema);
// 现金流概览涉及 expenses（不在 schema.sql 而在增量迁移里），补齐迁移以贴近线上库结构
const migDir = new URL('../../worker/schema_migrations/', import.meta.url);
for (const f of readdirSync(migDir).filter((x) => x.endsWith('.sql')).sort()) {
  applySql(db, readFileSync(new URL(f, migDir), 'utf8'));
}
await db.exec(`INSERT INTO payments (owner, dir, amount, method, voided, created_at) VALUES (1,'receive',123.45,'现金',0,0)`);

// 关键锚点：站点「今天 00:30」—— 此刻 UTC 还是前一天 16:30，正是会被分错的窗口
const now = Date.now();
const settleTs = dayStartTs(now, SITE_TZ_OFFSET_MIN) + 30 * 60000;
await db.exec(`UPDATE payments SET created_at=${settleTs} WHERE owner=1`);

const siteDay = dayStr(settleTs, SITE_TZ_OFFSET_MIN);
const utcDay = dayStr(settleTs, 0);

// 2.1 直接验证「旧口径确实会分错日」（证明本测试有区分度）
const raw = await db.prepare(`SELECT date(?/1000,'unixepoch') AS utc_day,
                                     date(?/1000 + ?,'unixepoch') AS site_day`)
  .bind(settleTs, settleTs, SITE_TZ_OFFSET_MIN * 60).first();
t('⑥ 同一笔款：UTC 口径分出「昨天」，站点口径分出「今天」（两种口径确有 1 天差）',
  raw.utc_day === utcDay && raw.site_day === siteDay && utcDay !== siteDay,
  JSON.stringify({ raw, siteDay, utcDay }));

// 2.2 真实接口：现金流 byDay 的日期必须等于站点日
const fin = await financeOverview(db, 1);
const hit = (fin.byDay || []).find((r) => Number(r.income) === 123.45);
t('⑦ financeOverview.byDay 把站点今天 00:30 的收款归到「站点今天」（不再是 UTC 日）',
  !!hit && hit.day === siteDay, JSON.stringify({ hit, siteDay }));

// 2.3 分日对账/团队等其它按日 SQL 也走同一表达式：抽查 reportProfitByDay 口径
const { reportProfitByDay } = await import('../../worker/src/store.js');
const profit = await reportProfitByDay(db, 1, settleTs - 86400000, settleTs + 86400000);
t('⑧ reportProfitByDay 的分日 key 与站点日一致（近 1 天窗口内只出现站点日，不出现 UTC 日）',
  Array.isArray(profit) && !profit.some((r) => r.day === utcDay),
  JSON.stringify(profit && profit.slice(0, 3)));

/* ---------- 3. 单号日期口径 ---------- */
const code = makeCode('PR', 7);
t('⑨ makeCode 生成的单号日期段 = 站点紧凑日期，序号补零 3 位',
  code === `PR-${ymdCompact(Date.now(), SITE_TZ_OFFSET_MIN)}-007`, code);

/* ---------- 4. 小程序端「今天」口径（与 Web 端 FX.today 对齐） ---------- */
const util = read('weapp/utils/util.js');
const iv = read('weapp/pages/invoices/invoices.js');
const home = read('weapp/pages/home/home.js');
t('⑩ weapp utils 暴露 todayQS / withToday（用手机本地日期，服务端仍兜底站点时区）',
  /function todayQS\(\) \{[\s\S]{0,200}d\.getFullYear\(\)/.test(util)
  && /function withToday\(url\) \{[\s\S]{0,120}indexOf\('\?'\)/.test(util)
  // v3.99：别再写死整行 exports 字面量（新增一个导出就假红）→ 断言「点名包含」
  && /module\.exports = \{[^}]*\btodayQS\b[^}]*\bwithToday\b/.test(util));
t('⑪ 发票页三处读接口（看板/列表/详情）与首页待核销卡片均带 today',
  (iv.match(/withToday\(/g) || []).length === 3 && /withToday\('\/api\/invoices\/summary'\)/.test(iv)
  && /withToday\('\/api\/invoices\?' \+ q\.join\('&'\)\)/.test(iv)
  && /withToday\('\/api\/invoices\/' \+ id\)/.test(iv)
  && /withToday\('\/api\/invoices\/summary'\)/.test(home));

console.log(`\n${fail === 0 ? '✅' : '❌'} v362 按日分组站点日界：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
