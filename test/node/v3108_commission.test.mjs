// v3.108 安卓「业绩提成」屏：后端契约 + 安卓接线 + Web 交叉一致 + 字段口径 + 变异护栏
// 运行： node test/node/v3108_commission.test.mjs
//
// 背景：后端 v3.71 已完整提供业绩提成（/api/commission/stats|detail），Web 端有独立「业绩提成」屏
// （PAGES.commission，feature:'employees'），手机端此前完全无法查看 —— 店长/老板最关心的这条链路缺失。
// v3.108 新增安卓 ScreenCommission：按业务员汇总 + 订单数/销售额/提成额/平均提成率 + 单据明细。
//
// 本用例钉死：
//   ① 后端契约：两个只读接口、销售额口径（扣券与积分）、只统计已确认单、时间窗按站点时区含整日
//   ② 安卓接线：调对接口、读对键、只读不写；不依赖 /api/hr/employees（低角色会 403）
//   ③ 注册到位：MainActivity 路由 + 标题、ScreenMine.PAGES（模块开关 employees 与 Web 同源）、版本号
//   ④ Web 交叉一致：domain/title/feature/render 四项与安卓同口径；平均提成率算法两端一致
//   ⑤ 变异护栏：删接口调用 / 菜单注册 / 路由分支 / 改提成率算法，断言必须失效
import { readFileSync } from 'node:fs';

let pass = 0, fail = 0;
const t = (n, c, extra = '') => {
  if (c) { pass++; console.log(`  ✅ ${n}`); }
  else { fail++; console.log(`  ❌ ${n} ${String(extra).slice(0, 300)}`); }
};
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

const DIR = '../../android/app/src/main/java/com/xiaomei/erp/';
const SCR  = read(DIR + 'ScreenCommission.java');
const MAIN = read(DIR + 'MainActivity.java');
const MINE = read(DIR + 'ScreenMine.java');
const GRADLE = read('../../android/app/build.gradle');
const STORE = read('../../worker/src/store.js');
const INDEX = read('../../worker/src/index.js');
const WEB  = read('../../web/index.html');

console.log('\n--- 1) 后端契约：stats / detail 两个只读接口 ---');
t('index.js：GET /api/commission/stats（from/to/emp_id）',
  /p === '\/api\/commission\/stats' && method === 'GET'/.test(INDEX));
t('index.js：GET /api/commission/detail（emp_id/from/to/limit）',
  /p === '\/api\/commission\/detail' && method === 'GET'/.test(INDEX));
t('store.commissionStats 只统计已确认单 + 仅计有业务员的单',
  /export async function commissionStats/.test(STORE) &&
  /WHERE so\.owner=\? AND so\.status='confirmed' AND so\.salesperson_emp_id IS NOT NULL/.test(STORE));
t('销售额口径 = total − coupon_discount − points_discount（扣券与积分抵扣）',
  /SUM\(so\.total - so\.coupon_discount - so\.points_discount\)/.test(STORE));
t('按业务员分组聚合 + 返回 total_sales 合计',
  /GROUP BY so\.salesperson_emp_id, e\.name ORDER BY sales_amount DESC/.test(STORE) &&
  /return \{ rows, total_sales: \+total_sales\.toFixed\(2\) \}/.test(STORE));
t('时间窗按站点时区换算且 to 含当日整天（+86399999）',
  /args\.push\(Date\.parse\(from \+ 'T00:00:00Z'\) - SITE_TZ_OFFSET_MIN \* 60000\)/.test(STORE) &&
  /\+ 86399999\)/.test(STORE));
t('store.commissionDetail 倒序取单 + limit 上限 500（防一次拉爆）',
  /ORDER BY so\.id DESC LIMIT \?/.test(STORE) &&
  /Math\.min\(limit \|\| 100, 500\)/.test(STORE));
t('两个接口均无角色门禁（只读报表，全员可看本账套提成）',
  !/\/api\/commission\/stats[\s\S]{0,200}hasPerm/.test(INDEX) &&
  !/\/api\/commission\/detail[\s\S]{0,200}hasPerm/.test(INDEX));

console.log('\n--- 2) 安卓接线：调对接口、读对字段、只读不写 ---');
t('ScreenCommission 调 GET /api/commission/stats',
  /"\/api\/commission\/stats/.test(SCR) && /Api\.get\(h, path\)/.test(SCR));
t('ScreenCommission 调 GET /api/commission/detail（带 emp_id 与 limit）',
  /"\/api\/commission\/detail/.test(SCR) && /"&emp_id=" \+ eid/.test(SCR) && /"&limit=200"/.test(SCR));
t('业务员筛选参数 emp_id 透传到 stats',
  /path \+= "&emp_id=" \+ empId/.test(SCR));
t('区间参数 from/to 透传（rangeQuery）',
  /sb\.append\("&from="\)\.append\(from\)/.test(SCR) &&
  /sb\.append\("&to="\)\.append\(to\)/.test(SCR));
t('不依赖 /api/hr/employees（该接口要 employees 权限，低角色 403）',
  !/Api\.(get|post)\(h,\s*"\/api\/hr\/employees/.test(SCR));
t('只读屏：不出现任何写请求（提成比例在开单时录入，端上不改钱）',
  !/Api\.(post|put|delete|postNoBody)\(/.test(SCR));
t('四档区间与柜台习惯一致：本月 / 上月 / 近 7 天 / 近 30 天',
  /"本月", "上月", "近 7 天", "近 30 天"/.test(SCR));
t('明细不读 salesperson_name（后端 detail SQL 未 select，Web 那里恒为「—」）',
  !/optString\("salesperson_name"/.test(SCR));

console.log('\n--- 3) 注册：路由 / 标题 / 菜单 / 版本号 ---');
t('MainActivity.buildPage 注册 commission 路由',
  /case "commission": return ScreenCommission\.build\(this, arg\);/.test(MAIN));
t('MainActivity.titleOf 标题为「业绩提成」',
  /case "commission": return "业绩提成";/.test(MAIN));
t('ScreenMine.PAGES 注册（域 hr / 模块 employees / 图标 CHART）',
  /"hr",\s*"employees",\s*"commission",\s*Ico\.CHART/.test(MINE));
// 历史功能测试的版本号用「不低于基线」：精确版本由当版测试负责 ——
// 否则每次升版都会把这些功能测试打成假红（假红和假绿一样会掩盖真问题）。
const verAtLeast = (s, base) => {
  const a = String(s).split('.').map(Number), b = String(base).split('.').map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] || 0, y = b[i] || 0;
    if (x !== y) return x > y;
  }
  return true;
};
const VC = Number((/versionCode (\d+)/.exec(GRADLE) || [])[1] || 0);
const VN = (/versionName "([\d.]+)"/.exec(GRADLE) || [])[1] || '0';
t('build.gradle 版本号不低于基线 versionCode 36 / versionName 1.23.0',
  VC >= 36 && verAtLeast(VN, '1.23.0'));

console.log('\n--- 4) Web 交叉一致：domain / title / feature / render ---');
t('Web PAGES.commission 四项与安卓同口径（hr / 业绩提成 / employees / renderCommission）',
  /commission:\{domain:'hr', title:'业绩提成'/.test(WEB) &&
  /commission:\{[\s\S]*?render:'renderCommission'/.test(WEB) &&
  /commission:\{[\s\S]*?feature:'employees'/.test(WEB));
t('Web renderCommission 调同一对接口（stats + detail）',
  /get\('\/api\/commission\/stats\?'/.test(WEB) && /get\('\/api\/commission\/detail\?'/.test(WEB));
t('平均提成率两端同算法（commission_amount / sales_amount × 100）',
  /return sales > 0 \? commission \/ sales \* 100 : 0;/.test(SCR) &&
  /Number\(r\.commission_amount\)\/Number\(r\.sales_amount\)\*100/.test(WEB));
t('Web 默认区间同样落在本月 1 号 ~ 今天',
  /const now=new Date\(\);comFrom=now\.getFullYear\(\)/.test(WEB));

console.log('\n--- 5) 字段口径守卫：端上读取键与后端返回结构一致 ---');
const statFields = ['emp_name', 'sales_amount', 'commission_amount', 'order_count', 'total_sales'];
const statHit = statFields.filter(f => SCR.includes('"' + f + '"'));
t(`汇总读取的 ${statFields.length} 个键全部命中`, statHit.length === statFields.length,
  `仅命中 ${statHit.length}/${statFields.length}`);

const detFields = ['total', 'coupon_discount', 'points_discount', 'commission_rate',
  'commission_amount', 'created_at', 'pay_method', 'member_name'];
const detHit = detFields.filter(f => SCR.includes('"' + f + '"'));
t(`明细读取的 ${detFields.length} 个键全部命中`, detHit.length === detFields.length,
  `仅命中 ${detHit.length}/${detFields.length}`);

t('提成率按百分数口径处理（3.5 表示 3.5%，不再 ×100）',
  /append\(" · 提成率 "\)\.append\(trim\(rate\)\)\.append\("%"\)/.test(SCR));

console.log('\n--- 6) 变异护栏：删接线 / 注册 / 路由、改算法，断言必须失效 ---');
const m1 = SCR.replace(/"\/api\/commission\/stats[^"]*"/, '"//removed"');
t('删掉 stats 接口调用后，接口断言失效',
  /"\/api\/commission\/stats/.test(m1) === false);

const m2 = MINE.replace(/\{"hr",\s*"employees",\s*"commission",\s*Ico\.CHART[\s\S]*?\},/, '// removed');
t('删掉 ScreenMine.PAGES 的 commission 注册行后，菜单断言失效',
  /"hr",\s*"employees",\s*"commission",\s*Ico\.CHART/.test(m2) === false);

const m3 = MAIN.replace(/case "commission": return ScreenCommission\.build\(this, arg\);/, '// removed');
t('删掉 MainActivity.buildPage 的 commission 分支后，路由断言失效',
  /case "commission": return ScreenCommission\.build/.test(m3) === false);

const m4 = SCR.replace('return sales > 0 ? commission / sales * 100 : 0;', 'return 0;');
t('把平均提成率算法改坏后，算法断言失效',
  /return sales > 0 \? commission \/ sales \* 100 : 0;/.test(m4) === false);

const m5 = SCR.replace('"&emp_id=" + eid', '"&noop=" + eid');
t('删掉明细的 emp_id 过滤后，明细归属断言失效',
  /"&emp_id=" \+ eid/.test(m5) === false);

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail ? 1 : 0);
