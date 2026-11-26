// v3.58 静态缓存头契约自测（静态源码级）
// 运行： node test/node/v358_cache_headers.test.mjs
// 背景：web/_headers 是前端静态资源缓存策略的单一事实源，但 worker 的 SPA 回退分支
//       曾手工构造 Response 并硬编码 cache-control: no-cache，覆盖了 _headers 的
//       `/` 与 `/index.html` 规则（max-age=60），使根路径/友好 URL 每次进入都回源。
// 本测试锁死三件事，防再次分叉：
//   1) SPA 回退必须沿用 ASSETS 已应用的头，且兜底值与 web/_headers 保持一致；
//   2) web/_headers 自身规则不得互相矛盾（`/` 与 `/index.html` 一致、入口缓存不得过长）；
//   3) 被标为 immutable 的资源必须可版本化（index.html 引用带 ?v=）。
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
let pass = 0, fail = 0;
const t = (n, c, extra = '') => { if (c) { pass++; console.log(`  ✅ ${n}`); } else { fail++; console.log(`  ❌ ${n} ${extra}`); } };

const workerSrc = readFileSync(join(ROOT, 'worker/src/index.js'), 'utf8');
const headersPath = join(ROOT, 'web/_headers');
const headersRaw = readFileSync(headersPath, 'utf8');
const indexHtml = readFileSync(join(ROOT, 'web/index.html'), 'utf8');

/* ---------- 解析 web/_headers ---------- */
// 形如： /path\n  Header: value\n\n
const rules = {};
{
  let cur = null;
  for (const line of headersRaw.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!/^\s/.test(line)) { cur = line.trim(); rules[cur] = {}; continue; }
    const m = line.match(/^\s+([A-Za-z0-9-]+)\s*:\s*(.+)$/);
    if (m && cur) rules[cur][m[1].toLowerCase()] = m[2].trim();
  }
}
const ccOf = (p) => (rules[p] && rules[p]['cache-control']) || '';

/* ---------- 1. SPA 回退分支（worker） ---------- */
// 截取 SPA 回退代码段：从「html_handling=none」注释到 catch
const spaStart = workerSrc.indexOf('html_handling=none');
const spaEnd = workerSrc.indexOf('} catch (e) { /* fallthrough */ }', spaStart);
const spaBlock = spaStart >= 0 && spaEnd > spaStart ? workerSrc.slice(spaStart, spaEnd) : '';

t('worker 存在 SPA 回退分支', spaStart >= 0 && spaEnd > spaStart);
t('SPA 回退不再硬编码 cache-control: no-cache',
  !/cache-control':\s*'no-cache'/.test(spaBlock) && !/cache-control":\s*"no-cache"/.test(spaBlock),
  spaBlock.slice(0, 120));
t('SPA 回退沿用 ASSETS 子请求响应头（new Headers(idx.headers)）',
  /new Headers\(\s*idx\.headers\s*\)/.test(spaBlock));
t('SPA 回退兜底值与 web/_headers 的入口规则一致（public, max-age=60, must-revalidate）',
  /public, max-age=60, must-revalidate/.test(spaBlock));
t('SPA 回退对 HEAD 请求不返回 body（inline 三元处理）',
  /method === 'HEAD' \? null : idx\.body/.test(spaBlock));

/* ---------- 2. web/_headers 自洽性 ---------- */
t('/ 与 /index.html 均为入口 HTML 规则', !!rules['/'] && !!rules['/index.html']);
t('/ 与 /index.html 的 Cache-Control 一致',
  ccOf('/') !== '' && ccOf('/') === ccOf('/index.html'),
  `[${ccOf('/')}] vs [${ccOf('/index.html')}]`);
{
  const m = ccOf('/').match(/max-age=(\d+)/);
  const maxAge = m ? Number(m[1]) : -1;
  t('入口 HTML 缓存时长受控（1 <= max-age <= 300，保证发布后快速生效）',
    maxAge >= 1 && maxAge <= 300, `max-age=${maxAge}`);
}
t('入口 HTML 带 must-revalidate（避免过期后继续用陈旧副本）', /must-revalidate/.test(ccOf('/')));

/* ---------- 3. immutable 资源必须可版本化 + 真实存在 ---------- */
const immutablePaths = Object.keys(rules).filter((p) => /immutable/.test(ccOf(p)));
t('存在 immutable 规则（qrcode.js 等不变资源）', immutablePaths.length > 0, immutablePaths.join(','));

// 引用了 immutable 资源的入口必须带版本串
const qrImmutable = immutablePaths.includes('/qrcode.js');
t('/qrcode.js 被标记 immutable', qrImmutable);
if (qrImmutable) {
  t('index.html 引用 /qrcode.js 时带 ?v= 版本串（防长缓存后无法更新）',
    /src="\/qrcode\.js\?v=[\w.\-]+"/.test(indexHtml),
    (indexHtml.match(/qrcode\.js[^"]*/) || [''])[0]);
}
for (const p of Object.keys(rules)) {
  if (p === '/' || p.includes('*')) continue; // 通配/入口跳过存在性检查
  const abs = join(ROOT, 'web', p.replace(/^\//, ''));
  t(`_headers 声明的资源真实存在：${p}`, existsSync(abs));
}

// favicon 不应是 immutable（非版本化文件名，改版后需能更新）
t('favicon.svg 未使用 immutable（非版本化文件名）', !/immutable/.test(ccOf('/favicon.svg')), ccOf('/favicon.svg'));

/* ---------- 4. 业务渲染型 HTML 不得被误缓存 ---------- */
t('分享/账单/收款等动态 HTML 使用 no-store（不受静态策略污染）',
  (workerSrc.match(/no-store/g) || []).length >= 2);

/* ---------- 5. 缺失静态资源应 404，不得穿透到鉴权门变 401 ---------- */
// 背景：「文件不存在」与「未登录」都是失败响应，但语义不同：前者返 401 会让人误判会话失效。
// 本地 wrangler dev 实测（/nope.xyz、/assets/missing.png）确认修复后为 404 + no-store。
{
  const iAss = workerSrc.indexOf('a.status !== 404');
  const iExt = workerSrc.indexOf('const hasExt = /\\.[a-z0-9]+$/i.test(p);');
  const iSpa = workerSrc.indexOf("env.ASSETS.fetch(new Request(new URL('/index.html'");
  t('带扩展名缺失资源有独立 404 分支', /const hasExt = \/\\\.\[a-z0-9\]\+\$\/i\.test\(p\);\s*\n\s*if \(p !== '\/' && hasExt\) \{[\s\S]{0,200}?status: 404/.test(workerSrc));
  t('404 分支带 no-store（CDN 不长期缓存 404）', /status: 404, headers: \{ 'content-type': 'text\/plain; charset=utf-8', 'cache-control': 'no-store' \} \}/.test(workerSrc));
  t('分支顺序：ASSETS 404 → 扩展名 404 → SPA 回退索引',
    iAss >= 0 && iExt > iAss && iSpa > iExt, `${iAss}/${iExt}/${iSpa}`);
  t('无扩展名友好 URL 仍回退 index.html（未误伤 SPA 路由）',
    /if \(p === '\/' \|\| !hasExt\) \{/.test(workerSrc));
}

console.log(`\n通过 ${pass} / 失败 ${fail}`);
process.exit(fail === 0 ? 0 : 1);
