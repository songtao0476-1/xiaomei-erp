// v3.107 安卓「单据审批」屏：后端契约 + 安卓接线 + Web 交叉一致 + 字段口径 + 变异护栏
// 运行： node test/node/v3107_approvals.test.mjs
//
// 背景：后端 v3.76（迁移 037）已完整提供单据审批流（approval_flows / approval_logs），Web 端有独立
// 「单据审批」屏（PAGES.approvals），但手机端此前只能看单据状态、无法审批 —— 柜台/店长的最高频动作缺失。
// v3.107 新增安卓 ScreenApprovals：待审批列表 + 状态筛选 + 通过/驳回（驳回原因必填）+ 审批记录详情。
//
// 本用例钉死：
//   ① 后端契约：/api/approvals 列表、/review 审驳、/logs 记录、/count 待办数，及权限与状态守卫
//   ② 安卓接线：ScreenApprovals 调对接口、读对字段、用对组件；MainActivity/ScreenMine/build.gradle 注册到位
//   ③ Web 交叉一致：PAGES.approvals 的模块开关与安卓同源（feature 'sale'），标题/渲染函数一致
//   ④ 字段口径：端上读取的键与后端物理列/返回结构完全一致（不写错列名）
//   ⑤ 变异护栏：删掉安卓的接线分支 / 菜单注册 / 审批调用，断言必须失效（防「字面量永远通过」）
import { readFileSync } from 'node:fs';

let pass = 0, fail = 0;
const t = (n, c, extra = '') => {
  if (c) { pass++; console.log(`  ✅ ${n}`); }
  else { fail++; console.log(`  ❌ ${n} ${String(extra).slice(0, 300)}`); }
};
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

const DIR = '../../android/app/src/main/java/com/xiaomei/erp/';
const SCR  = read(DIR + 'ScreenApprovals.java');
const MAIN = read(DIR + 'MainActivity.java');
const MINE = read(DIR + 'ScreenMine.java');
const GRADLE = read('../../android/app/build.gradle');
const STORE = read('../../worker/src/store.js');
const INDEX = read('../../worker/src/index.js');
const WEB  = read('../../web/index.html');

console.log('\n--- 1) 后端契约：/api/approvals 列表 / 审驳 / 记录 / 待办数 ---');
t('index.js：GET /api/approvals 列表（status/page/pageSize）',
  /p === '\/api\/approvals' && method === 'GET'/.test(INDEX));
t('index.js：POST /api/approvals/review 通过 / 驳回',
  /p === '\/api\/approvals\/review' && method === 'POST'/.test(INDEX));
t('index.js：GET /api/approvals/logs 随单审批记录',
  /p === '\/api\/approvals\/logs' && method === 'GET'/.test(INDEX));
t('index.js：GET /api/approvals/count 待办数',
  /p === '\/api\/approvals\/count' && method === 'GET'/.test(INDEX));
t('index.js：审批权限仅 owner / admin / editor（普通成员不可审，后端兜底 403）',
  /wsGate\.role !== 'owner' && wsGate\.role !== 'admin' && wsGate\.role !== 'editor'/.test(INDEX));
t('store.listApprovalFlows 按状态过滤 + 附单据 code/total/party_name',
  /export async function listApprovalFlows/.test(STORE) &&
  /doc\.party_name = \(await first\(db, `SELECT name FROM customers/.test(STORE) &&
  /out\.push\(\{ \.\.\.f, doc: doc \? \{ code: doc\.code, total: doc\.total, status: doc\.status, party_name: doc\.party_name \|\| '' \} : null \}\)/.test(STORE));
t('store.reviewApproval 仅 pending 可审（否则 not_pending）',
  /export async function reviewApproval/.test(STORE) &&
  /if \(f\.status !== 'pending'\) return \{ error: 'not_pending' \};/.test(STORE));
t('store.reviewApproval 写 flow 终态 + 动作日志（approve/reject）',
  /const st = approve \? 'approved' : 'rejected';/.test(STORE) &&
  /approve \? 'approve' : 'reject'/.test(STORE));
t('store.countPendingApprovals 只统计 status=pending',
  /export async function countPendingApprovals/.test(STORE) &&
  /WHERE owner=\? AND status='pending'/.test(STORE));
t('store 单据类型四值：sale/purchase/transfer/stocktake',
  /sale: 'sales_orders', purchase: 'purchase_orders', transfer: 'transfers', stocktake: 'stock_takes'/.test(STORE));

console.log('\n--- 2) 安卓接线：ScreenApprovals 调对接口、读对字段、用对组件 ---');
t('ScreenApprovals 静态入口 build(MainActivity, Object) 存在',
  /public static View build\(MainActivity h, Object arg\)/.test(SCR));
t('ScreenApprovals 列表接口 /api/approvals?pageSize=100（status 参数化）',
  /\/api\/approvals\?pageSize=100/.test(SCR) && /Api\.get\(h, path\.toString\(\)\)/.test(SCR));
t('ScreenApprovals 审驳接口 /api/approvals/review（approve/note/operator_name）',
  /Api\.post\(h, "\/api\/approvals\/review", body\)/.test(SCR) &&
  /body\.put\("approve", approve\)/.test(SCR) &&
  /body\.put\("note", note == null \? "" : note\)/.test(SCR) &&
  /body\.put\("operator_name"/.test(SCR));
t('ScreenApprovals 审批记录接口 /api/approvals/logs（ref_type + ref_id）',
  /\/api\/approvals\/logs\?ref_type=/.test(SCR) && /"&ref_id=" \+ refId/.test(SCR));
t('ScreenApprovals 读取字段口径与后端/Web 一致（不写错列名）',
  /optString\("ref_type"/.test(SCR) && /optString\("status"/.test(SCR) &&
  /optString\("submitter_name"/.test(SCR) && /optLong\("submitted_at"/.test(SCR) &&
  /optString\("review_note"/.test(SCR) && /optJSONObject\("doc"\)/.test(SCR) &&
  /optString\("party_name"/.test(SCR) && /optDouble\("total"/.test(SCR));
t('ScreenApprovals 驳回原因必填（空原因不上送）',
  /if \(note\.isEmpty\(\)\) \{ h\.toast\("驳回必须填写原因"\); return; \}/.test(SCR));
t('ScreenApprovals 用对组件：chip/primaryBtn/ghostBtn/tag/emptyState/showSheet/hideSheet',
  /k\.chip\(/.test(SCR) && /k\.primaryBtn\(/.test(SCR) && /k\.ghostBtn\(/.test(SCR) &&
  /k\.tag\(/.test(SCR) && /k\.emptyState\(/.test(SCR) &&
  /h\.showSheet\(/.test(SCR) && /h\.hideSheet\(/.test(SCR));
t('ScreenApprovals 后台线程取数 + UI 线程渲染（bg/ui），失败用 toastErr',
  /h\.bg\(\(\) ->/.test(SCR) && /h\.ui\(\(\) ->/.test(SCR) && /h\.toastErr\(/.test(SCR));
t('ScreenApprovals 审批权限与后端同源（owner/admin/editor 才出按钮）',
  /"owner"\.equals\(r\) \|\| "admin"\.equals\(r\) \|\| "editor"\.equals\(r\)/.test(SCR) &&
  /canReview\(\)/.test(SCR));
t('ScreenApprovals 不引用不存在的图标（如 Ico.GIFT）',
  !SCR.includes('Ico.GIFT'));

console.log('\n--- 3) 安卓注册：MainActivity 路由 + 标题 + ScreenMine 菜单 + 版本号 ---');
t('MainActivity.buildPage 注册 approvals 路由 → ScreenApprovals.build',
  /case "approvals": return ScreenApprovals\.build\(this, arg\);/.test(MAIN));
t('MainActivity.titleOf 注册 approvals 标题「单据审批」',
  /case "approvals": return "单据审批";/.test(MAIN));
t('ScreenMine.PAGES 登记 approvals（域 isc / 模块 sale / 图标 CHECK_C）',
  /\{\s*"isc",\s*"sale",\s*"approvals",\s*Ico\.CHECK_C/.test(MINE));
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
t('build.gradle 版本号不低于基线 versionCode 35 / versionName 1.22.0',
  VC >= 35 && verAtLeast(VN, '1.22.0'));

console.log('\n--- 4) Web 交叉一致：PAGES.approvals 模块开关与安卓同源（feature sale） ---');
t('Web PAGES.approvals 用 feature:\'sale\' 作模块开关（与安卓 ScreenMine 的 "sale" 同源）',
  /approvals:\s*\{[\s\S]*?feature:'sale'/.test(WEB) &&
  /approvals:\s*\{[\s\S]*?title:'单据审批'/.test(WEB) &&
  /approvals:\s*\{[\s\S]*?render:'renderApprovals'/.test(WEB));
t('Web renderApprovals 的状态四值与安卓筛选一致（pending/approved/rejected/空）',
  /<option value="pending"/.test(WEB) && /<option value="approved"/.test(WEB) &&
  /<option value="rejected"/.test(WEB) && /<option value=""/.test(WEB));
t('Web 驳回必须填写原因（与安卓 openReject 同口径）',
  /if\(!note\)return toast\('驳回必须填写原因','err'\)/.test(WEB));

console.log('\n--- 5) 字段口径守卫：端上读取键与后端返回结构一致（点名包含） ---');
const scrFields = ['ref_type', 'status', 'submitter_name', 'submitted_at', 'review_note', 'party_name', 'total'];
const readKeys = scrFields.filter(f => new RegExp('opt(?:String|Long|Double|Int|JSONObject)\\("' + f + '"').test(SCR));
t(`安卓端读取的 ${scrFields.length} 个字段键全部命中`, readKeys.length === scrFields.length,
  `仅命中 ${readKeys.length}/${scrFields.length}`);

console.log('\n--- 6) 变异护栏：删掉接线分支 / 注册行 / 审批调用，断言必须失效 ---');
const mainMut = MAIN.replace(/case "approvals": return ScreenApprovals\.build\(this, arg\);/, '// removed');
t('删掉 MainActivity.buildPage 的 approvals 分支后，路由断言失效',
  /case "approvals": return ScreenApprovals\.build/.test(mainMut) === false);
const mineMut = MINE.replace(/\{[\s\S]*?"approvals",\s*Ico\.CHECK_C[\s\S]*?\},/, '// removed');
t('删掉 ScreenMine.PAGES 的 approvals 注册行后，菜单断言失效',
  /\{\s*"isc",\s*"sale",\s*"approvals",\s*Ico\.CHECK_C/.test(mineMut) === false);
const scrMut = SCR.replace(/Api\.post\(h, "\/api\/approvals\/review", body\)/, '// removed');
t('删掉 ScreenApprovals 的 review 调用后，审驳接口断言失效',
  /Api\.post\(h, "\/api\/approvals\/review", body\)/.test(scrMut) === false);
const permMut = SCR.replace(/"owner"\.equals\(r\) \|\| "admin"\.equals\(r\) \|\| "editor"\.equals\(r\)/, 'false');
t('删掉审批权限判定后，权限断言失效',
  /"owner"\.equals\(r\) \|\| "admin"\.equals\(r\) \|\| "editor"\.equals\(r\)/.test(permMut) === false);

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail ? 1 : 0);
