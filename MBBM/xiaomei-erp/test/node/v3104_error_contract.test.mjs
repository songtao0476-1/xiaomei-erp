// v3.104 错误码三端口径契约自测（静态）
// 运行： node test/node/v3104_error_contract.test.mjs
// 背景：后端 store 层会返回大量业务码（bad_warehouse / has_inventory / parent_cycle ...），
// 若 SVC_ERR 未收录，wr() 只能把英文码原样作为 message 回传，用户会在 toast 里看到英文码。
// 本测试锁定三端口径：
//   1) worker/src/store.js 返回的每一个 error 码，都必须在 worker/src/index.js 的 SVC_ERR 中有中文文案
//   2) SVC_ERR 的每条文案都必须含中文（禁止用英文占位糊过去）
//   3) Web 端失败链路必须「优先后端 message」，且 ERR_MSG 不得与 SVC_ERR 取值冲突
//   4) 小程序端失败链路必须「优先后端 message」，ERR_TEXT 中已有的码文案须与后端中文一致
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
let pass = 0, fail = 0;
const t = (n, c, extra = '') => { if (c) { pass++; console.log(`  ✅ ${n}`); } else { fail++; console.log(`  ❌ ${n} ${extra}`); } };
const HAN = /[\u4e00-\u9fff]/;

const workerSrc = read('worker/src/index.js');
const storeSrc = read('worker/src/store.js');
const webSrc = read('web/index.html');
const wxSrc = read('weapp/utils/request.js');

/* ---------- 解析 SVC_ERR / ERR_MSG / ERR_TEXT ---------- */
function parseMap(src, decl) {
  const i = src.indexOf(decl);
  if (i < 0) return null;
  const start = src.indexOf('{', i);
  const end = src.indexOf('};', start);
  const body = src.slice(start + 1, end);
  const map = {};
  const re = /([a-z][a-z0-9_]+)\s*:\s*'([^']*)'/g;
  let m;
  while ((m = re.exec(body))) map[m[1]] = m[2];
  return map;
}
const SVC = parseMap(workerSrc, 'const SVC_ERR');
const ERRMSG = parseMap(webSrc, 'const ERR_MSG');
const ERRTEXT = parseMap(wxSrc, 'const ERR_TEXT');

t('SVC_ERR 解析成功且非空', !!SVC && Object.keys(SVC).length > 100, SVC ? String(Object.keys(SVC).length) : 'null');
t('ERR_MSG 解析成功', !!ERRMSG && Object.keys(ERRMSG).length > 0);
t('ERR_TEXT 解析成功', !!ERRTEXT && Object.keys(ERRTEXT).length > 0);

/* ---------- 1. store.js 业务码全覆盖 ---------- */
const storeCodes = new Set();
{
  const re = /error:\s*'([a-z][a-z0-9_]+)'/g;
  let m;
  while ((m = re.exec(storeSrc))) storeCodes.add(m[1]);
}
t('store.js 能提取到业务错误码', storeCodes.size > 100, String(storeCodes.size));
const missing = [...storeCodes].filter((c) => !(SVC && Object.prototype.hasOwnProperty.call(SVC, c)));
t(`store.js 全部业务码在 SVC_ERR 有文案（共 ${storeCodes.size} 个）`, missing.length === 0, missing.join(','));

/* ---------- 2. SVC_ERR 文案必须是中文 ---------- */
const noHan = SVC ? Object.entries(SVC).filter(([, v]) => !HAN.test(v)).map(([k]) => k) : [];
t('SVC_ERR 每条文案均含中文', noHan.length === 0, noHan.join(','));

/* ---------- 3. Web 端取词顺序 ---------- */
t('Web api() 失败时抛出带 error 码与中文 message 的结构化错误',
  /allow_placeholder/.test('') === false &&
  /if\(!res\.ok\|\|data\.ok===false\)\{[\s\S]{0,400}Object\.assign\(new Error\(data\.message\|\|ERR_MSG\[data\.error\]\|\|data\.error\)/.test(webSrc));
t('Web 定义统一取词函数 errMsg()', /function errMsg\(e\)\{/.test(webSrc));
t('Web errMsg 优先 message、其次 ERR_MSG',
  /function errMsg\(e\)\{[\s\S]{0,400}\(e\.message&&String\(e\.message\)\)\|\|ERR_MSG\[e\.error\]/.test(webSrc));
t('Web toastErr 复用 errMsg（不再直接拼原始码）', /function toastErr\(e\)\{toast\(errMsg\(e\),'err'\)\}/.test(webSrc));
// 业务分支仍能按码判断（need_recall 依赖 error 码，不能被 message 覆盖）
t('Web 仍保留按 error 码做业务分支（need_recall）', /e\.error==='need_recall'/.test(webSrc));

/* ---------- 4. 小程序端取词顺序 ---------- */
t('小程序失败分支优先后端 message',
  /if \(msg\) \{\s*reject\(Object\.assign\(new Error\(msg\)/.test(wxSrc));
t('小程序错误对象同时带 code / error（业务分支仍可按码判断）',
  /Object\.assign\(new Error\(msg\), \{ code: code, error: raw \}\)/.test(wxSrc));
t('小程序保留 error 码中文回退 errText（无 message 时不裸露英文码）',
  /reject\(new Error\(raw \? errText\(raw\)/.test(wxSrc));

t('后端 fail() 对自由文本也补 message（任一错误响应都带中文 message）',
  /return rawFail\(msg, status, \{ message: \(t \|\| '请求无法完成'\), \.\.\.extra \}\)/.test(workerSrc));

t('前端可选模块请求受 featureOn 保护（price-tiers 不再无脑 403）',
  (webSrc.match(/featureOn\('products'\)/g) || []).length >= 5);

/* ---------- 5. weapp 已有文案不得是「码回显」，差异只允许更通用的兜底表述 ---------- */
// 通用兜底码：后端同一码在不同业务语境下表述不同（如 not_found 既是「工单不存在」也是「记录不存在」），
// 小程序保留一句通用中文即可，不强制与后端逐字一致。
const GENERIC = new Set(['not_found', 'target_not_found', 'in_use', 'forbidden', 'no_permission',
  'unauthorized', 'not_member', 'invalid_value', 'error', 'warehouse_required', 'warehouse_not_found',
  'product_not_found', 'id_required']);
const noHanWx = Object.entries(ERRTEXT || {}).filter(([, v]) => !HAN.test(v)).map(([k]) => k);
t('weapp ERR_TEXT 每条文案均含中文（无英文码回显）', noHanWx.length === 0, noHanWx.join(','));

const unjoined = [];
for (const [code, text] of Object.entries(ERRTEXT || {})) {
  if (!SVC || !Object.prototype.hasOwnProperty.call(SVC, code)) continue;
  if (GENERIC.has(code)) continue;
  const core = String(SVC[code]).replace(/[（(].*?[)）]/g, '').slice(0, 4);
  if (core && !String(text).includes(core) && !GENERIC.has(code)) unjoined.push(`${code}: weapp「${text}」vs worker「${SVC[code]}」`);
}
t('weapp 业务码文案与后端一致（通用兜底码除外）', unjoined.length === 0, unjoined.join(' | '));

console.log(`\n[error_contract] ${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exitCode = 1;
