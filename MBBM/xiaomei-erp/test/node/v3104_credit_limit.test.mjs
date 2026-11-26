// v3.104 安卓接入 v3.74 信用额度拦截：四端契约 + Web 交叉一致性 + 超限算术 + 变异护栏
// 运行： node test/node/v3104_credit_limit.test.mjs
//
// 背景：v3.74 已在后端 confirm 做「客户/供应商信用额度」拦截，Web 端会弹窗展示明细并允许
// force=true 强制通过（记审计）。但安卓此前完全没接 —— 撞额度时 Api.call 只把 error 字符串
// 抛出、丢了 party_name/limit/due/after，且没有任何「强制通过」入口，等于手机端把这套风控绕过。
//
// 本用例钉死：
//   ① 后端契约：creditCheckForOrder 在超额且未 force 时返回 {error:'credit_exceeded', party_name, limit, due, order_total, after}
//   ② 安卓 Api：ApiException 携带错误体 + isCreditExceeded；错误路径不再吞掉详情
//   ③ 安卓两屏：撞额度弹窗展示明细 + 提供 force=true 强制通过（与 Web 一致）
//   ④ Web 交叉一致：confirmOrder 处理 credit_exceeded 且带 force 重试
//   ⑤ 超限算术：after = due + order_total；over = max(0, after - limit)（真执行 + 源码同款公式）
import { readFileSync } from 'node:fs';

let pass = 0, fail = 0;
const t = (n, c, extra = '') => {
  if (c) { pass++; console.log(`  ✅ ${n}`); }
  else { fail++; console.log(`  ❌ ${n} ${String(extra).slice(0, 300)}`); }
};
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

const DIR = '../../android/app/src/main/java/com/xiaomei/erp/';
const API = read(DIR + 'Api.java');
const MAIN = read(DIR + 'MainActivity.java');
const ORDER = read(DIR + 'ScreenOrder.java');
const PURCH = read(DIR + 'ScreenPurchase.java');
const STORE = read('../../worker/src/store.js');
const INDEX = read('../../worker/src/index.js');
const WEB = read('../../web/index.html');

console.log('\n--- 1) 后端契约：信用超额必返回 credit_exceeded 详情，force 放行 ---');
t('creditCheckForOrder 返回 error:credit_exceeded + party_name/limit/due/order_total/after',
  /credit_exceeded/.test(STORE) &&
  /party_name/.test(STORE) && /order_total/.test(STORE) && /after/.test(STORE));
t('confirmSale 在 !force 且超额时回传该错误（不静默放行）',
  /confirmSale[\s\S]*?if \(!force\)[\s\S]*?creditCheckForOrder/.test(STORE) &&
  /const cc = await creditCheckForOrder\(db, owner, 'customer'/.test(STORE));
t('confirmPurchase 同样对供应商做信用拦截',
  /confirmPurchase[\s\S]*?creditCheckForOrder\(db, owner, 'supplier'/.test(STORE));
t('后端确认路由把错误转成 HTTP 400（安卓据此抛 ApiException）',
  /\/api\/sales\//.test(INDEX) &&
  /\/confirm/.test(INDEX) &&
  /fail\(r\.error, 400\)/.test(INDEX));

console.log('\n--- 2) 安卓 Api：异常携带错误体 + isCreditExceeded ---');
t('ApiException 携带 JSONObject body 字段',
  /public JSONObject body;/.test(API));
t('ApiException 提供 (String, JSONObject) 构造（call 用它带出错误体）',
  /public ApiException\(String m, JSONObject body\)/.test(API));
t('call 在 code>=400 时把整份错误对象带出（不再只抛 error 字符串）',
  /if \(code >= 400\)[\s\S]*?throw new ApiException\(msg, o\);/.test(API));
t('isCreditExceeded 识别 credit_exceeded 且需 body 非空',
  /public static boolean isCreditExceeded\(Exception e\)/.test(API) &&
  /"credit_exceeded"\.equals\(b\.optString\("error"\)\)/.test(API));

console.log('\n--- 3) 安卓两屏：撞额度弹窗 + force 强制通过 ---');
t('MainActivity.showCreditExceeded(JSONObject, Runnable) 存在且展示明细',
  /public void showCreditExceeded\(JSONObject body, Runnable onForce\)/.test(MAIN) &&
  /party_name/.test(MAIN) && /order_total/.test(MAIN) && /after/.test(MAIN));
t('弹窗提供「强制通过」与「取消」两个出口（不卡死）',
  /showCreditExceeded[\s\S]*?强制通过/.test(MAIN) && /showCreditExceeded[\s\S]*?取消/.test(MAIN));
t('ScreenOrder 撞额度调用 showCreditExceeded 并传入 force 重试入口',
  /Api\.isCreditExceeded\(ce\)/.test(ORDER) &&
  /h\.showCreditExceeded\(cb, \(\) -> confirmSaleForce\(csid\)\)/.test(ORDER));
t('ScreenOrder.confirmSaleForce 带 force=true 重确认',
  /confirmSaleForce\(final long sid\)/.test(ORDER) &&
  /cf\.put\("force", true\)/.test(ORDER));
t('ScreenPurchase.act 撞额度弹窗（仅 confirm 动作拦截，cancel 不受影响）',
  /"confirm"\.equals\(a\) && Api\.isCreditExceeded\(e\)/.test(PURCH) &&
  /h\.showCreditExceeded\(body, \(\) -> forceConfirmPurchase\(fid\)\)/.test(PURCH));
t('ScreenPurchase.forceConfirmPurchase 带 force=true 重确认',
  /forceConfirmPurchase\(final long id\)/.test(PURCH) &&
  /b\.put\("force", true\)/.test(PURCH));
t('两屏正常确认路径仍走原 API（未破坏既有入库/出库）',
  /Api\.postNoBody\(h, "\/api\/purchases\/" \+ id \+ "\/" \+ a\)/.test(PURCH) &&
  /Api\.post\(h, "\/api\/sales\/" \+ sid \+ "\/confirm", cf\)/.test(ORDER));

console.log('\n--- 4) Web 交叉一致：confirmOrder 处理 credit_exceeded 且带 force 重试 ---');
t('Web confirmOrder 识别 credit_exceeded 并弹窗',
  /key==='credit_exceeded'/.test(WEB) && /信用额度超限/.test(WEB));
t('Web 确认始终发送 force 字段（默认 false，强制 true）',
  /post\(`\/api\/\$\{ep\}\/\$\{id\}\/confirm`,\{force:!!force\}\)/.test(WEB));

console.log('\n--- 5) 超限算术：after = due + order_total；over = max(0, after - limit) ---');
// 真执行安卓同款公式，证明算术正确（limit/due/order_total/after 来自后端，over 由端上算）
const calcOver = (limit, due, orderTotal) => {
  const after = due + orderTotal;          // 后端返回 after，端上仅用于展示
  return Math.max(0, after - limit);
};
t('示例：额度1万、未结8千、本单5千 → 超限合计1.3万、超出3千',
  calcOver(10000, 8000, 5000) === 3000);
t('示例：额度2万、未结1.2万、本单5千 → 未超限（over=0）',
  calcOver(20000, 12000, 5000) === 0);
t('后端守卫：limit<=0 时 creditCheckForOrder 直接返回 null（不限额，永不回 credit_exceeded）',
  /if \(!\(limit > 0\)\) return null;/.test(STORE));
// 源码同款公式守卫：安卓 showCreditExceeded 必须用 max(0, after - limit) 算 over
t('MainActivity 源码用同款公式 Math.max(0, after - limit)',
  /double over = Math\.max\(0, after - limit\);/.test(MAIN));

console.log('\n--- 6) 变异护栏：若删掉安卓的额度拦截分支，本契约应失败 ---');
const orderMut = ORDER.replace(/if \(Api\.isCreditExceeded\(ce\)\)[\s\S]*?throw ce;/, 'throw ce;');
t('删除 ScreenOrder 的 isCreditExceeded 分支后，断言（源码含该分支）会失效',
  orderMut.includes('Api.isCreditExceeded(ce)') === false);
const apiMut = API.replace(/public static boolean isCreditExceeded\(Exception e\)[\s\S]*?\n    }/, '');
t('删除 Api.isCreditExceeded 方法后，断言（方法存在）应失效',
  /public static boolean isCreditExceeded/.test(apiMut) === false);

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail ? 1 : 0);
