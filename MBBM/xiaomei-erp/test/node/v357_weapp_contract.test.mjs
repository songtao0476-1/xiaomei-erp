// v3.57 小程序端契约自测（静态）
// 运行： node test/node/v357_weapp_contract.test.mjs
// 覆盖四类防回归红线：
//   1) 小程序调用的每个 /api 路径在 worker/src/index.js 中存在对应路由（防接口改名/删除后小程序静默 404）
//   2) 每个 .wxml 的 bind/catch 事件处理器在同名 .js 中已定义（防手滑漏写 handler）
//   3) 每个 .wxml 标签配对闭合
//   4) worker 顶层 fail('code') 全部在 weapp/utils/request.js 有中文文案（防用户看到原始错误码）
// 另附发票核销闭环断言：部分核销 / 反核销 / 作废 三条链路前后端齐备。
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const WEAPP = join(ROOT, 'weapp');
let pass = 0, fail = 0;
const t = (n, c, extra = '') => { if (c) { pass++; console.log(`  ✅ ${n}`); } else { fail++; console.log(`  ❌ ${n} ${extra}`); } };

const read = (p) => readFileSync(p, 'utf8');

/* ---------- 1. 小程序调用路径必须命中后端路由 ---------- */
const workerSrc = read(join(ROOT, 'worker/src/index.js')).replace(/\\\//g, '/');
const backendRoutes = [];
const backendPrefixes = new Set();
function pushRoute(path) {
  let p = String(path).replace(/^\^/, '').replace(/\$$/, '');
  // v3.101：动态段先换成**不含斜杠**的占位符再 split。
  // 老写法直接替换成 '[^/]+'，其中的 '/' 会被 split 当成路径分隔符，
  // 把 /api/assemble-orders/(\d+) 拆成两段 → 小程序调用 /api/assemble-orders/{} 假红。
  p = p.replace(/\\d\+|\(\?:?[^)]*\)/g, '__DYN__').replace(/\\\?/g, '');
  if (!p.startsWith('/api/')) return;
  const segs = p.split('/').filter((s) => s !== '');
  const parts = segs.map((s) => {
    if (s.startsWith(':') || s.includes('__DYN__') || s.includes('[^/]')) return '[^/]+';
    // 未识别的正则片段（残留括号/量词等）一律按动态段处理，避免生成非法正则
    return /[()[\]{}?*+|\\^$.]/.test(s) ? '[^/]+' : s;
  });
  try {
    backendRoutes.push(new RegExp('^/' + parts.join('/') + '$'));
  } catch { return; }
  const statics = parts.filter((s) => s !== '[^/]+');
  if (statics.length >= 2) backendPrefixes.add(statics.join('/'));
}
// 1) 直接字面量 / 行内正则
for (const m of workerSrc.match(/\/api\/[A-Za-z0-9_\-/.:()*+?[\]\\]*/g) || []) {
  pushRoute(m.replace(/[.:,)]+$/, ''));
}
// 2) 模板字面量（如 `p === \`/api/${t}\``）结合 for (const t of [...]) 展开
const loopMap = {};
for (const m of workerSrc.matchAll(/for \(const (\w+) of \[([^\]]*)\]\)/g)) {
  const vals = [...m[2].matchAll(/'([A-Za-z0-9_-]+)'/g)].map((x) => x[1]);
  if (vals.length && vals.length <= 6) loopMap[m[1]] = vals;
}
for (const m of workerSrc.matchAll(/`([^`]*\/api\/[^`]*)`/g)) {
  const tpl = m[1];
  const vars = [...tpl.matchAll(/\$\{(\w+)\}/g)].map((x) => x[1]);
  if (!vars.length || vars.some((v) => !loopMap[v])) continue;
  let combos = [tpl];
  for (const v of vars) combos = combos.flatMap((c) => loopMap[v].map((val) => c.replace('${' + v + '}', val)));
  combos.forEach(pushRoute);
}
t('已解析后端路由集合', backendRoutes.length >= 50, `实际 ${backendRoutes.length}`);
t('🔴 :id 型动态路由只算一段（后端 p.match 写法也能被解析）',
  backendRoutes.some((r) => r.test('/api/assemble-orders/1'))
  && backendRoutes.some((r) => r.test('/api/assemble-orders/1/confirm')),
  JSON.stringify(backendRoutes.filter((r) => String(r).includes('assemble')).map(String)));
t('变异自测：老写法会把 [^/]+ 里的斜杠当路径分隔符', (() => {
  // 老写法 p.replace(/\\d\+/g,'[^/]+') 作用在 (\d+) 上的结果就是下面这个串
  const legacy = '/api/assemble-orders/([^/]+';
  const segs = legacy.split('/').filter(Boolean);
  return segs.length === 4 && segs[2] === '([^' && segs[3] === ']+';
})());

const pages = readdirSync(join(WEAPP, 'pages')).filter((d) => statSync(join(WEAPP, 'pages', d)).isDirectory());
const calls = [];
for (const dir of pages) {
  const jsPath = join(WEAPP, 'pages', dir, `${dir}.js`);
  let src;
  try { src = read(jsPath); } catch { continue; }
  // 把 "a" + expr + "b" 的拼接位置归一为 {}，便于把运行时路径还原成静态模板
  const norm = src.replace(/'\s*\+\s*[A-Za-z0-9_.$[\]]+\s*\+\s*'/g, '{}');
  const re = /api\.(?:get|post|put|del|request)\(\s*'([^']+)'(\s*\+)?/g;
  let m;
  while ((m = re.exec(norm))) {
    let raw = m[1].split('?')[0];
    if (!raw.startsWith('/api/')) continue;    // 变量拼接路径（如 const path = ...）单独由前缀断言兜底
    if (m[2] && !m[1].includes('?') && !raw.endsWith('{}')) raw += '{}'; // 形如 '/api/invoices/' + id 的尾部拼接，补一个动态段（拼接发生在查询串里的不算路径动态段）
    calls.push({ file: dir, display: raw, probe: raw.replace(/\{\}/g, '1') });
  }
}
t('小程序存在可静态提取的 API 调用', calls.length >= 15, `实际 ${calls.length}`);
for (const c of calls) {
  const hit = backendRoutes.some((r) => r.test(c.probe))
    || [...backendPrefixes].some((pre) => c.probe.startsWith(pre));
  t(`路由存在：${c.display}（${c.file}）`, hit, '后端 index.js 未匹配到该路由');
}

/* ---------- 2/3. wxml 事件处理器 + 标签配对 ---------- */
const VOID_TAGS = new Set(['input', 'image', 'import', 'include', 'wxs', 'br']);
function tagCheck(xml) {
  const s = xml.replace(/<!--[\s\S]*?-->/g, '');
  const stack = [];
  const re = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*?)(\/?)>/g;
  let m;
  while ((m = re.exec(s))) {
    const [, close, tag, , selfClose] = m;
    if (close) {
      const top = stack.pop();
      if (top !== tag) return `</${tag}> 与 <${top || '空'}> 不配对`;
    } else if (!selfClose && !VOID_TAGS.has(tag)) stack.push(tag);
  }
  return stack.length ? `未闭合：${stack.join(', ')}` : null;
}

let wxmlCount = 0, bindCount = 0;
// v3.88：明细行编辑器抽成共享模块 utils/tradeCreate.js，页面通过 Object.assign 把其方法并入 Page，
// 因此事件处理器可能定义在共享模块里；静态校验需一并纳入，否则会误报「处理器未定义」。
const editorSrc = read(join(WEAPP, 'utils/tradeCreate.js'));
for (const dir of pages) {
  const wxmlPath = join(WEAPP, 'pages', dir, `${dir}.wxml`);
  let xml;
  try { xml = read(wxmlPath); } catch { continue; }
  wxmlCount++;
  const tagErr = tagCheck(xml);
  t(`标签配对：pages/${dir}/${dir}.wxml`, !tagErr, tagErr || '');
  const js = read(join(WEAPP, 'pages', dir, `${dir}.js`)) + '\n' + editorSrc;
  const re = /(?:bind|catch)[a-zA-Z]*\s*=\s*"([^"{}]+)"/g;
  let m;
  const seen = new Set();
  while ((m = re.exec(xml))) {
    const fn = m[1].trim();
    if (seen.has(fn)) continue;
    seen.add(fn); bindCount++;
    t(`事件已定义：${dir}.wxml → ${fn}()`, new RegExp(`(?<!["'\\w])${fn}\\s*\\(`).test(js), `${dir}.js 中未找到`);
  }
}
t('已扫描全部页面 wxml', wxmlCount >= 9, `实际 ${wxmlCount}`);
t('已校验事件绑定数量', bindCount >= 25, `实际 ${bindCount}`);

/* ---------- 4. 后端顶层错误码必须全部有中文文案 ---------- */
const reqSrc = read(join(WEAPP, 'utils/request.js'));
const failCodes = [...new Set((read(join(ROOT, 'worker/src/index.js')).match(/fail\('([a-z_]+)'/g) || []).map((s) => s.slice(6, -1)))];
t('worker 存在顶层失败码集合', failCodes.length >= 10, `实际 ${failCodes.length}`);
for (const code of failCodes) {
  t(`错误码已中文化：${code}`, new RegExp(`\\b${code}\\s*:`).test(reqSrc), 'request.js ERR_TEXT 缺失');
}
t('request.js 已接入 errText 转换', /reject\(new Error\(raw \? errText\(raw\)/.test(reqSrc));

/* ---------- 附：发票核销闭环（部分核销 / 反核销 / 作废） ---------- */
const invJs = read(join(WEAPP, 'pages/invoices/invoices.js'));
const invWxml = read(join(WEAPP, 'pages/invoices/invoices.wxml'));
t('小程序调用核销接口（amount 任意值）', /\/api\/invoices\/'\s*\+\s*d\.id\s*\+\s*'\/settle'/.test(invJs) && /amount: amt/.test(invJs));
t('小程序调用反核销接口', /\/api\/invoices\/settlements\/'\s*\+\s*s\.id\s*\+\s*'\/void'/.test(invJs));
t('小程序调用作废接口', /\/api\/invoices\/'\s*\+\s*d\.id\s*\+\s*'\/void'/.test(invJs));
t('详情拉取核销流水', /\/api\/invoices\/'\s*\+\s*id\)/.test(invJs) && /r\.settlements/.test(invJs));
t('wxml 提供金额输入与全额快捷', /bindinput="onAmtInput"/.test(invWxml) && /bindtap="onAmtAll"/.test(invWxml));
t('wxml 提供核销方式选择', /bindchange="onMethodChange"/.test(invWxml) && /range="\{\{methods\}\}"/.test(invWxml));
t('wxml 渲染核销流水与反核销按钮', /wx:for="\{\{sts\}\}"/.test(invWxml) && /bindtap="onVoidSettle"/.test(invWxml));
t('wxml 提供作废入口', /bindtap="onVoidInvoice"/.test(invWxml));
t('前端拦截超额核销', /amt > remain \+ eps/.test(invJs) && /Number\(this\.data\.eps\)/.test(invJs));

/* ---------- 后端结算能力仍在（防回归） ---------- */
const storeSrc = read(join(ROOT, 'worker/src/store.js'));
t('后端 settleInvoice 支持任意金额', /export async function settleInvoice/.test(storeSrc) && /over_settle/.test(storeSrc));
t('后端 voidInvoiceSettlement 保留留痕', /export async function voidInvoiceSettlement/.test(storeSrc));

console.log(`\n小程序契约自测：通过 ${pass} / 失败 ${fail}`);
process.exit(fail ? 1 : 0);
