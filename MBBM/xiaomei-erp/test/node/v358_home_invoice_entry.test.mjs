// v3.58 小程序首页「发票待核销直达」入口自测（静态契约）
// 运行： node test/node/v358_home_invoice_entry.test.mjs
// 目的：小程序端此前仅有「我的 → 发票核销」二级入口；首页新增待核销直达卡后，
//       用静态断言锁死 4 件事，防止后续改版把它改坏：
//   1) 卡片存在且点击目标 handler 在同一 Page 中定义（v357 已通用校验，这里做定点强化）；
//   2) 数据源路径 /api/invoices/summary 真实存在于 worker 路由；
//   3) 依赖的 WXS 已引入且导出所用函数；
//   4) 卡片在接口不可用/无待核票时隐藏；样式类已定义（避免样式悬挂）；拉取为并行不回归性能。
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const P = join(ROOT, 'weapp/pages/home');
let pass = 0, fail = 0;
const t = (n, c, extra = '') => { if (c) { pass++; console.log(`  ✅ ${n}`); } else { fail++; console.log(`  ❌ ${n} ${extra}`); } };

const wxml = readFileSync(join(P, 'home.wxml'), 'utf8');
const js = readFileSync(join(P, 'home.js'), 'utf8');
const wxss = readFileSync(join(P, 'home.wxss'), 'utf8');
const workerSrc = readFileSync(join(ROOT, 'worker/src/index.js'), 'utf8');

/* ---------- 1. 卡片与跳转 ---------- */
t('① 首页存在发票待核销卡（.invcard）', /class="invcard/.test(wxml));
t('② 卡片 bindtap 指向 goInvoices', /class="invcard card"[\s\S]{0,200}?bindtap="goInvoices"/.test(wxml));
t('③ goInvoices 在同 Page 中定义且跳发票核销页',
  /goInvoices\(\)\s*\{\s*\/\/[^\n]*\n\s*wx\.navigateTo\(\{\s*url:\s*'\/pages\/invoices\/invoices'\s*\}\);/.test(js)
  || /goInvoices\(\)\s*\{\s*wx\.navigateTo\(\{\s*url:\s*'\/pages\/invoices\/invoices'\s*\}\);/.test(js));
t('④ 发票核销页已注册在 app.json', readFileSync(join(ROOT, 'weapp/app.json'), 'utf8').includes('"pages/invoices/invoices"'));

/* ---------- 2. 数据源契约 ---------- */
t('⑤ 首页从 /api/invoices/summary 取数', js.includes("'/api/invoices/summary'"));
t('⑥ worker 存在 GET /api/invoices/summary 路由',
  /p === '\/api\/invoices\/summary' && method === 'GET'/.test(workerSrc));
t('⑦ 卡片展示的字段（unsettled/partial/overdue.count/out.remain）在 invoiceSummary 中真实返回', (() => {
  const store = readFileSync(join(ROOT, 'worker/src/store.js'), 'utf8');
  const i = store.indexOf('export async function invoiceSummary');
  const seg = i >= 0 ? store.slice(i, i + 2200) : '';
  return /unsettled:/.test(seg) && /partial:/.test(seg) && /overdue:\s*\{/.test(seg) && /out:\s*agg\(/.test(seg);
})());

/* ---------- 3. 渲染依赖与隐藏条件 ---------- */
t('⑧ 引入 format.wxs 且 f.money 已导出',
  wxml.includes('format.wxs') && /money:\s*money/.test(readFileSync(join(ROOT, 'weapp/utils/format.wxs'), 'utf8')));
t('⑨ 卡片用 f.money 渲染金额（不裸拼数字）', /f\.money\(inv\.outRemain\)/.test(wxml) && /f\.money\(inv\.overdueAmt\)/.test(wxml));
t('⑩ 隐藏条件含 inv.show 与 inv.pending（接口不可用/无待核票时不显示）',
  /wx:if="\{\{inv\.show && inv\.pending > 0\}\}"/.test(wxml));
t('⑪ data 中已声明 inv 初值（防 undefined 渲染）', /inv:\s*\{\s*show:\s*false/.test(js));
t('⑫ 接口异常时降级为隐藏而非报错抛出（v3.62：请求带本地 today，catch 语义不变）',
  /api\.get\(withToday\('\/api\/invoices\/summary'\)\)\.catch\(\(\) => null\)/.test(js));
t('⑬ 样式类 .invcard 已在 wxss 定义（无样式悬挂）', /\.invcard\s*\{/.test(wxss));
t('⑭ 首页不新增串行请求（loadStats 内库存与发票概览并发拉取）', (() => {
  const i = js.indexOf('async loadStats');
  const seg = i >= 0 ? js.slice(i, i + 900) : '';
  return /Promise\.all\(\[/.test(seg) && seg.includes('api/inventory') && seg.includes('api/invoices/summary');
})());

/* ---------- 4. 页面文件自洽 ---------- */
for (const f of ['home.js', 'home.wxml', 'home.wxss', 'home.json']) {
  const p = join(P, f);
  if (f === 'home.json') continue; // 无独立 json 时由 app.json 兜底，不强制
  t(`⑮ 页面文件存在：${f}`, existsSync(p));
}

console.log(`\n通过 ${pass} / 失败 ${fail}`);
process.exit(fail === 0 ? 0 : 1);
