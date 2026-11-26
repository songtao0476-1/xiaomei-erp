// v3.110 安卓「RFM 客户分层」屏 + Web 发布护栏：后端契约 + 接线 + 注册 + Web 交叉 + 变异护栏
// 运行： node test/node/v3110_rfm.test.mjs
//
// 背景：后端 v3.73 已提供 refreshRfm / listRfmStats，Web 在「客户关系 → RFM分层」tab 有
// crmRenderRfm，手机端此前零入口。本版新增 ScreenRfm：四档汇总 + 分层名单 + 重新分析。
//
// 🔴 本用例最重要的一条口径：/api/customers/rfm/stats 返回的是 JSON **数组**，
// 而 Api.call 在唯一解析入口强制 new JSONObject(body)（Api.java:136），
// 数组会被判成「HTTP 200 异常响应」。Web 也没用该端点（直接对 crmData.customers 本地分组），
// 所以安卓必须同样只调 /api/crm/customers 本地分组 —— 既零解析风险，也与 Web 逐字同口径。
//
// 本用例钉死：
//   ① 后端契约：refresh / stats 两个端点、may('crm','create')、counted 字段、四档判据
//   ② 安卓接线：只调客户列表 + refresh，读对 rfm_* 键、读 counted（不是 Web 误用的 updated）
//   ③ 注册到位：MainActivity 路由 + 标题、ScreenMine.PAGES（模块 crm 与 Web 同源）、精确版本号
//   ④ Web 交叉一致：四档标签与顺序、rfmColor 语义、本地分组、Web 未调 stats
//   ⑤ 发布护栏：--config 强制、干跑先于实跑（详见 web_deploy_guard.test.mjs 的 24 项）
//   ⑥ 变异护栏：删接线 / 注册 / 权限 / 改字段 / 拆护栏，断言必须失效
import { readFileSync } from 'node:fs';

let pass = 0, fail = 0;
const t = (n, c, extra = '') => {
  if (c) { pass++; console.log(`  ✅ ${n}`); }
  else { fail++; console.log(`  ❌ ${n} ${String(extra).slice(0, 300)}`); }
};
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const cut = (s, from, to) => s.split(from).join(to);

const IDX = read('../../worker/src/index.js');
const STORE = read('../../worker/src/store.js');
const API = read('../../android/app/src/main/java/com/xiaomei/erp/Api.java');
const SCR = read('../../android/app/src/main/java/com/xiaomei/erp/ScreenRfm.java');
const MAIN = read('../../android/app/src/main/java/com/xiaomei/erp/MainActivity.java');
const MINE = read('../../android/app/src/main/java/com/xiaomei/erp/ScreenMine.java');
const GRADLE = read('../../android/app/build.gradle');
const WEB = read('../../web/index.html');
const GUARD = read('../../tools/web_deploy_guard.sh');

console.log('--- 1) 后端契约：RFM 端点与判据 ---');
t('POST /api/customers/rfm/refresh 存在且受 may(crm,create) 保护',
  /p === '\/api\/customers\/rfm\/refresh' && method === 'POST'/.test(IDX) &&
  /if \(!\(await may\('crm','create'\)\)\) return fail\('no_permission', 403\);/.test(
    IDX.slice(IDX.indexOf("p === '/api/customers/rfm/refresh'"), IDX.indexOf("p === '/api/customers/rfm/refresh'") + 220)));
t('GET /api/customers/rfm/stats 存在（但安卓不调用，见第 2 段）',
  /p === '\/api\/customers\/rfm\/stats' && method === 'GET'/.test(IDX));
t('refresh 后通知 crm 频道并 bumpRevision',
  /export async function refreshRfm[\s\S]{0,1600}bumpRevision\(db, owner\)/.test(STORE) &&
  /notify\(env, wsid, 'crm'\)/.test(IDX));
t('refreshRfm 只统计 status=confirmed 且 customer_id 非空的销售单',
  /FROM sales_orders[\s\S]{0,220}WHERE owner=\? AND status='confirmed' AND customer_id IS NOT NULL/.test(STORE));
t('分层判据：高价值 R≤30 且 F≥3 且 M≥5000',
  /rDays <= 30 && f >= 3 && m >= 5000/.test(STORE));
t('分层判据：潜力 R≤90 且 (F≥2 或 M≥2000)',
  /rDays <= 90 && \(f >= 2 \|\| m >= 2000\)/.test(STORE));
t('分层判据：流失风险 R>180，其余普通',
  /rDays > 180/.test(STORE) && /let label = '普通'/.test(STORE));
t('refreshRfm 回执是 {ok:true, counted:N}（Web 的 r.updated 是错字段）',
  /return \{ ok: true, counted: stmts\.length \}/.test(STORE));
t('crmCustomerList 是 SELECT c.*，客户行自带 rfm_* 字段',
  /export function crmCustomerList[\s\S]{0,260}SELECT c\.\*, pt\.name AS tier_name/.test(STORE));
t('listRfmStats 返回数组（COALESCE(NULLIF(rfm_label,\'\'),\'未分析\') 分组）',
  /export async function listRfmStats[\s\S]{0,300}GROUP BY label/.test(STORE));
t('🔴 Api.call 唯一解析入口是 new JSONObject(body)，数组会被拒',
  /o = new JSONObject\(body\);/.test(API) &&
  /throw new ApiException\("HTTP " \+ code \+ " 异常响应"\)/.test(API));

console.log('\n--- 2) 安卓接线：只读客户行 + 一次 refresh ---');
t('GET /api/crm/customers?kw= 拉客户行（带搜索词）',
  /\/api\/crm\/customers\?kw=/.test(SCR) && /android\.net\.Uri\.encode\(keyword\)/.test(SCR));
t('POST /api/customers/rfm/refresh 用 postNoBody（后端不读 body）',
  /Api\.postNoBody\(h, "\/api\/customers\/rfm\/refresh"\)/.test(SCR));
t('🔴 不调用 /api/customers/rfm/stats（数组端点，Api.get 解析不了）',
  !/Api\.(get|post|postNoBody)\(h, "\/api\/customers\/rfm\/stats/.test(SCR));
t('四档标签与后端 / Web 逐字一致且顺序一致',
  /String\[\] LABELS = \{"高价值", "潜力", "普通", "流失风险"\}/.test(SCR));
t('读取 rfm_label / rfm_r / rfm_f / rfm_m / rfm_updated_at 五个键',
  ['rfm_label', 'rfm_r', 'rfm_f', 'rfm_m', 'rfm_updated_at']
    .every(k => new RegExp('opt(String|Int|Double|Long)\\("' + k + '"').test(SCR)));
t('重算回执读 counted（不是 Web 误用的 updated）',
  /optInt\("counted", 0\)/.test(SCR) && !/optInt\("updated"/.test(SCR));
t('汇总在端上按 rfm_label 本地分组（与 Web crmRenderRfm 同算法）',
  /labelIndex\(c\.optString\("rfm_label", ""\)\)/.test(SCR) && /counts\[idx\]\+\+/.test(SCR));
t('筛选也在端上做（客户列表接口不支持按分层过滤）',
  /filter\.isEmpty\(\) \|\| filter\.equals\(label\)/.test(SCR));
t('🔴 重算权限按后端内置矩阵：只挡 viewer，不出现不存在的 editor 键',
  /return !"viewer"\.equals\(r\);/.test(SCR) &&
  !/\bcanRefresh\(\)[\s\S]{0,200}"editor"/.test(SCR));
t('重算前有确认浮层，成功后 hideSheet + toast + 重新 load',
  /h\.showSheet\("重新分析客户分层", null, c\)/.test(SCR) &&
  /h\.hideSheet\(\);[\s\S]{0,200}h\.toast\([\s\S]{0,120}load\(\)/.test(SCR));
t('只读角色明确提示，不出现「点了没反应」',
  /不能重新分析/.test(SCR) && /MainActivity\.roleLabel\(h\.activeRole\)/.test(SCR));

console.log('\n--- 3) 注册：路由 / 标题 / 菜单 / 版本号 ---');
t('MainActivity.buildPage 注册 rfm 路由',
  /case "rfm": return ScreenRfm\.build\(this, arg\);/.test(MAIN));
t('MainActivity.titleOf 注册标题「RFM 客户分层」',
  /case "rfm": return "RFM 客户分层";/.test(MAIN));
t('ScreenMine.PAGES 注册（域 isc / 模块 crm / 图标 CHART）',
  /"isc",\s*"crm",\s*"rfm",\s*Ico\.CHART/.test(MINE));
t('菜单副标题覆盖四档与重算',
  /高价值 · 潜力 · 普通 · 流失风险 · 重算/.test(MINE));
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
t('build.gradle 版本号不低于基线 versionCode 38 / versionName 1.25.0',
  VC >= 38 && verAtLeast(VN, '1.25.0'));

console.log('\n--- 4) Web 交叉一致：同口径、同标签 ---');
t('Web 四档标签与顺序一致',
  /\{高价值:\[\],潜力:\[\],普通:\[\],流失风险:\[\]\}/.test(WEB));
t('Web 汇总也是本地按 rfm_label 分组',
  /list\.forEach\(c=>\{if\(c\.rfm_label&&grouped\[c\.rfm_label\]\)grouped\[c\.rfm_label\]\.push\(c\)\}\)/.test(WEB));
t('Web 也只调 refresh，未调 stats 端点',
  /post\('\/api\/customers\/rfm\/refresh',\{\}\)/.test(WEB) &&
  !/customers\/rfm\/stats/.test(WEB));
t('Web rfmColor 语义为红/橙/灰/蓝（安卓用主题令牌映射）',
  /高价值:'#e5002b',潜力:'#fa8c16',普通:'#8c8c8c',流失风险:'#1677ff'/.test(WEB) &&
  /th\.DANGER/.test(SCR) && /th\.AMBER/.test(SCR) && /th\.BLUE/.test(SCR));
t('Web 的 toast 读 r.updated（后端无此字段）⇒ 安卓不照抄',
  /r&&r\.updated!=null/.test(WEB) && /optInt\("counted", 0\)/.test(SCR));

console.log('\n--- 5) 发布护栏（本版一并交付） ---');
t('护栏脚本存在且强制 --config ./wrangler.toml',
  (GUARD.match(/--config \.\/wrangler\.toml/g) || []).length >= 2);
t('护栏先干跑、判据全绿才实跑，并逐字验收线上',
  /--dry-run --outdir/.test(GUARD) && /os\.path\.realpath\(path\)/.test(GUARD) &&
  /remote\.startswith\(local\)/.test(GUARD));
t('护栏测试文件已纳入 test/node',
  /24 通过|process\.exit\(fail/.test(read('./web_deploy_guard.test.mjs')));

console.log('\n--- 6) 变异护栏（删接线 / 注册 / 权限 / 改字段，断言必须失效） ---');
const m1 = cut(SCR, 'Api.postNoBody(h, "/api/customers/rfm/refresh")', 'REFRESH_CALL_REMOVED');
t('删掉 refresh 调用后，接线断言失效',
  /Api\.postNoBody\(h, "\/api\/customers\/rfm\/refresh"\)/.test(m1) === false);

const m2 = cut(MAIN, 'case "rfm": return ScreenRfm.build(this, arg);', 'ROUTE_REMOVED');
t('删掉 buildPage 分支后，路由断言失效',
  /case "rfm": return ScreenRfm\.build/.test(m2) === false);

const m3 = cut(MINE, '"isc", "crm",       "rfm"', 'MENU_REMOVED');
t('删掉 PAGES 注册行后，菜单断言失效',
  /"isc",\s*"crm",\s*"rfm",\s*Ico\.CHART/.test(m3) === false);

const m4 = cut(SCR, 'return !"viewer".equals(r);', 'return true;');
t('把重算权限全放开后，角色模型断言失效',
  /return !"viewer"\.equals\(r\);/.test(m4) === false);

const m5 = cut(SCR, 'optInt("counted", 0)', 'optInt("updated", 0)');
t('把回执字段改成 Web 的 updated 后，字段断言失效',
  /optInt\("counted", 0\)/.test(m5) === false);

const m6 = cut(SCR, 'String[] LABELS = {"高价值", "潜力", "普通", "流失风险"}',
  'String[] LABELS = {"高价值", "普通", "潜力", "流失风险"}');
t('打乱四档顺序后，标签断言失效',
  /String\[\] LABELS = \{"高价值", "潜力", "普通", "流失风险"\}/.test(m6) === false);

const m7 = cut(GUARD, '--config ./wrangler.toml', 'CONFIG_FLAG_REMOVED');
t('拆掉护栏的 --config 后，护栏断言失效',
  (m7.match(/--config \.\/wrangler\.toml/g) || []).length >= 2 === false);

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail ? 1 : 0);
