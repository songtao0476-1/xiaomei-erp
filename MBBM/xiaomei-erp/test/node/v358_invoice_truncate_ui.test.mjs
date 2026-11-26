// v3.58 / v3.59 发票列表「截断口径 + 分页加载 + 容差单一真源」前后端契约自测
// 运行： node test/node/v358_invoice_truncate_ui.test.mjs
// 背景：
//   v3.58：listInvoices 暴露 hit_total / truncated / limit，两端必须如实告知「仅显示最近 N 张」。
//   v3.59：① 看板 summary 改为「命中集全量」口径（原先以返回行为分母，截断时金额/张数只覆盖
//             最近 limit 张，与 hit_total 自相矛盾）；② COUNT(*) 与 summary 合并为一条聚合；
//             ③ 新增 offset，两端补「加载更早」入口；④ 核销容差以 worker 导出的 INV_EPS 为
//             单一真源（原先网页端/小程序硬编码 0.005，边界上「前端放行、后端拒」）。
//   本测试为静态源码契约（不起服务），与 v358_invoice_paging.test.mjs（后端行为）互补。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
let pass = 0, fail = 0;
const t = (n, c, extra = '') => { if (c) { pass++; console.log(`  ✅ ${n}`); } else { fail++; console.log(`  ❌ ${n} ${extra}`); } };

const storeSrc = readFileSync(join(ROOT, 'worker/src/store.js'), 'utf8');
const epsSrc = readFileSync(join(ROOT, 'worker/src/eps.js'), 'utf8');
const webHtml = readFileSync(join(ROOT, 'web/index.html'), 'utf8');
const js = readFileSync(join(ROOT, 'weapp/pages/invoices/invoices.js'), 'utf8');
const wxml = readFileSync(join(ROOT, 'weapp/pages/invoices/invoices.wxml'), 'utf8');
const wxss = readFileSync(join(ROOT, 'weapp/pages/invoices/invoices.wxss'), 'utf8');

/* ---------- 1. 后端契约字段 ---------- */
// v3.61：容差常量迁到 eps.js（单一真源），store 只做转出；发票核销 INV_EPS / 收付款 MONEY_EPS 分列
t('容差单一真源：eps.js 定义 INV_EPS / MONEY_EPS，store 转出',
  /export const INV_EPS = 1e-6;/.test(epsSrc) && /export const MONEY_EPS = 0\.005;/.test(epsSrc)
  && /export \{ INV_EPS, MONEY_EPS \};/.test(storeSrc));
t('store 返回 hit_total / offset / loaded / remaining / truncated / limit / inv_eps',
  /hit_total: hitTotal, offset: off, loaded,/.test(storeSrc)
  && /remaining: Math\.max\(0, hitTotal - loaded\), truncated: hitTotal > loaded, limit: capped,/.test(storeSrc)
  && /summary, inv_eps: INV_EPS, money_eps: MONEY_EPS,/.test(storeSrc));
t('hit_total 与看板聚合合并为一条 SQL（COUNT(*) AS n + SUM 口径）',
  /COUNT\(\*\) AS n,/.test(storeSrc) && /const hitTotal = Number\(aggRow\?\.n \|\| 0\)/.test(storeSrc));
t('聚合复用同一 where/args（核销三态 4 个 + 逾期 4 个 ? 按出现顺序前置于 args）',
  /FROM invoices WHERE \$\{where\}`, \[INV_EPS, INV_EPS, INV_EPS, INV_EPS, INV_EPS, today, INV_EPS, today, \.\.\.args\]\)/.test(storeSrc));
// v3.60：逾期条件的日期格式校验必须与 JS 侧 dueDay() 对齐（脏日期不得被字典序算成逾期）
t('逾期 SQL 片段与 dueDay 同口径（TRIM + GLOB 日期格式）',
  /const DUE_VALID = `TRIM\(due_date\) <> '' AND \$\{DUE_DAY\} GLOB '\[0-9\]\[0-9\]\[0-9\]\[0-9\]-\[0-9\]\[0-9\]-\[0-9\]\[0-9\]'`/.test(storeSrc)
  && (storeSrc.match(/\$\{DUE_OVERDUE\}/g) || []).length >= 3);
t('分页由 LIMIT ? OFFSET ? 承担（offset 生效）',
  /ORDER BY id DESC LIMIT \? OFFSET \?/.test(storeSrc) && /const off = Math\.max\(0, Math\.trunc\(Number\(offset\) \|\| 0\)\)/.test(storeSrc));
t('summary 标注 scope=hit_total 且 count 与 hit_total 同分母',
  /scope: 'hit_total',/.test(storeSrc) && /count: hitTotal,/.test(storeSrc) && /returned: rows\.length,/.test(storeSrc));
t('详情接口同样回传 inv_eps（列表未加载时容差仍可得）',
  (storeSrc.match(/inv_eps: INV_EPS/g) || []).length >= 2);

/* ---------- 2. 网页端 ---------- */
t('web：列表头读取 d.truncated 做分支', /\$\{d\.truncated\?/.test(webHtml));
t('web：截断时展示命中总数 / 已显示条数 / 剩余条数',
  /命中 \$\{d\.hit_total\} 张 · 已显示 \$\{rows\.length\} 张（还有 \$\{d\.remaining\} 张更早数据/.test(webHtml));
t('web：未截断时保持原「共 N 张」文案（不回归）',
  /:`共 \$\{rows\.length\} 张`\}/.test(webHtml));
t('web：截断时渲染「加载更早」按钮并绑定 invLoadMore',
  /onclick="invLoadMore\(\)">加载更早的/.test(webHtml) && /function invLoadMore\(\)\{return renderInvoices\(true\);\}/.test(webHtml));
t('web：renderInvoices 支持 append，携带 offset 续取',
  /async function renderInvoices\(append\)/.test(webHtml)
  && /let qs=`\?limit=800&offset=\$\{append\?invxRows\.length:0\}`;/.test(webHtml)
  && /const rows=append\?invxRows\.concat\(d\.rows\|\|\[\]\):\(d\.rows\|\|\[\]\);/.test(webHtml));
t('web：台账请求 limit=800 仍在（口径未变，只补提示）', /'\?limit=800'/.test(webHtml) || /limit=800&offset=/.test(webHtml));
t('web：容差取后端下发 d.inv_eps（不再硬编码 0.005）',
  /let invxRows=\[\],invxEps=1e-6;/.test(webHtml) && /invxEps=Number\(d\.inv_eps\)\|\|invxEps;/.test(webHtml));
t('web：核销超额预检用 invxEps，作废前用 invxEps 拦已核销',
  /if\(dv>0&&amt>dv\+invxEps\)return toast\(/.test(webHtml)
  && /if\(st>invxEps\)return toast\(/.test(webHtml)
  && /onclick="invVoid\(\$\{r\.id\},\$\{Number\(r\.settled_amt\|\|0\)\}\)"/.test(webHtml));
t('web：发票台账头展示命中集口径的未核销/部分/已核销/作废',
  /命中集：未核销 \$\{L\.unsettled\|\|0\} \/ 部分 \$\{L\.partial\|\|0\} \/ 已核销 \$\{L\.settled_cnt\|\|0\} \/ 作废 \$\{L\.void_cnt\|\|0\}/.test(webHtml));

/* ---------- 3. 小程序端 ---------- */
t('weapp js：data 有 truncated / hitTotal / remaining / eps 初值',
  /truncated: false, hitTotal: 0, remaining: 0,/.test(js) && /eps: 1e-6,/.test(js));
t('weapp js：loadList(append) 按已加载条数续取 offset',
  /async loadList\(append\) \{/.test(js)
  && /const loaded = append \? \(this\.data\.list \|\| \[\]\)\.length : 0;/.test(js)
  && /q\.push\('limit=500', 'offset=' \+ loaded\);/.test(js));
t('weapp js：loadList 写入 truncated / hitTotal / remaining / eps',
  /truncated: !!\(r && r\.truncated\),\s*\n\s*hitTotal: \(r && r\.hit_total\) \|\| 0,\s*\n\s*remaining: \(r && r\.remaining\) \|\| 0,\s*\n\s*eps: Number\(r && r\.inv_eps\) \|\| this\.data\.eps,/.test(js));
t('weapp js：首屏失败才清空（「加载更多」失败保留已加载行）',
  /if \(!append\) this\.setData\(\{ list: \[\], truncated: false, hitTotal: 0, remaining: 0 \}\);/.test(js));
t('weapp js：onLoadMore 续取下一页', /onLoadMore\(\) \{ this\.loadList\(true\); \}/.test(js));
t('weapp js：核销与作废容差用后端 eps（0.005 已移除）',
  /const eps = Number\(this\.data\.eps\) \|\| 1e-6;/.test(js)
  && /amt > remain \+ eps/.test(js) && /amt < remain - eps/.test(js)
  && /Number\(d\.settledAmt\) > \(Number\(this\.data\.eps\) \|\| 1e-6\)/.test(js)
  && !/[+\-]\s*0\.005/.test(js));
t('weapp wxml：标题在截断时追加「/ 共 N」', /truncated \? ' \/ 共 ' \+ hitTotal : ''/.test(wxml));
t('weapp wxml：截断提示条含已显示 / 剩余，并指引「加载更早」',
  /class="truncate-tip" wx:if="\{\{truncated\}\}"/.test(wxml)
  && /命中 \{\{hitTotal\}\} 张，已显示 \{\{list\.length\}\} 张，还有 \{\{remaining\}\} 张更早数据/.test(wxml));
t('weapp wxml：提供「加载更早」入口并绑定 onLoadMore',
  /class="load-more" wx:if="\{\{truncated && !loading\}\}" bindtap="onLoadMore"/.test(wxml));
t('weapp wxss：定义 .truncate-tip / .load-more 样式',
  /\.truncate-tip \{/.test(wxss) && /\.load-more \{/.test(wxss));

console.log(`\n通过 ${pass} / 失败 ${fail}`);
process.exit(fail === 0 ? 0 : 1);
