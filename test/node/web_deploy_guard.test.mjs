// Web 发布护栏（tools/web_deploy_guard.sh）：静态契约 + 变异护栏
// 运行： node test/node/web_deploy_guard.test.mjs
//
// 🔴 背景（2026-11-11）：wrangler 4.127 默认 --autoconfig，不带 --config ./wrangler.toml
// 就读不到配置，生成 no-op-worker.js，并把 assets 目录解析成整个 MBBM-source 仓库
// （31579 个文件）——只因一个 30MB 测试镜像触发 "Asset too large" 才中止。
//
// 本用例钉死护栏不能被悄悄拆掉：
//   ① 两处部署调用都必须带 --config，且都清 NODE_OPTIONS（托管 node shim 的 EPIPE）
//   ② 干跑必须先于实跑，且产出 outdir 供判据检查
//   ③ 五项硬判据：配置 main/assets、assets 路径 realpath、文件数上限、
//      真实 index.js（大小 + /api/）、no-op-worker 禁令
//   ④ 线上验收必须是「本地全文前缀 + 尾部只允许 CF 注入」，不是含关键字就算过
//   ⑤ 变异护栏：删掉任一关键判据，对应断言必须失效
import { readFileSync } from 'node:fs';

let pass = 0, fail = 0;
const t = (n, c, extra = '') => {
  if (c) { pass++; console.log(`  ✅ ${n}`); }
  else { fail++; console.log(`  ❌ ${n} ${String(extra).slice(0, 300)}`); }
};
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const SH = read('../../tools/web_deploy_guard.sh');
const TOML = read('../../worker/wrangler.toml');
const cut = (s, from, to) => s.split(from).join(to);

console.log('① 配置真相源');
t('wrangler.toml 的 main 指向 src/index.js', /^\s*main\s*=\s*"src\/index\.js"/m.test(TOML));
t('wrangler.toml 的 assets.directory 指向 ../web', /directory\s*=\s*"\.\.\/web"/.test(TOML));
t('护栏会校验 main 与 assets 才放行',
  /assets\\s\*=\\s\*\\\{/.test(SH) && /main\\s\*=\\s\*"src\/index\\\.js"/.test(SH));

console.log('② 部署调用纪律');
t('干跑与实跑都显式带 --config ./wrangler.toml（至少两处）',
  (SH.match(/--config \.\/wrangler\.toml/g) || []).length >= 2);
t('干跑与实跑都清掉 NODE_OPTIONS（至少两处）',
  (SH.match(/env -u NODE_OPTIONS/g) || []).length >= 2);
t('先干跑再实跑，且干跑带 --dry-run --outdir',
  /deploy --config \.\/wrangler\.toml --dry-run --outdir/.test(SH) &&
  SH.indexOf('--dry-run') < SH.indexOf('── 实跑部署'));
const idxJudge = SH.indexOf('── 干跑五项硬判据 ──');
t('实跑前必须过完五项判据（--check-only 分支与实跑段都在判据之后）',
  idxJudge > 0 &&
  SH.indexOf('if [ "${CHECK_ONLY}" = "1" ]') > idxJudge &&
  SH.indexOf('echo "── 实跑部署 ──"') > idxJudge);
t('提供 --check-only 且明确不部署', /--check-only/.test(SH) && /未部署/.test(SH));
t('set -euo pipefail，失败不得静默放过', /set -euo pipefail/.test(SH));

console.log('③ 五项硬判据');
t('assets 路径用 realpath 与本仓库 web/ 比对（拦整个仓库误扫）',
  /os\.path\.realpath\(path\)\s*!=\s*os\.path\.realpath\(web\)/.test(SH));
t('assets 文件数有上限（实际数+3 且 ≤32）',
  /n <= actual \+ 3 and n <= 32/.test(SH));
t('outdir 必须产出 index.js 且大于 100KB',
  /entry = os\.path\.join\(bundle, 'index\.js'\)/.test(SH) && /size < 100_000/.test(SH));
t('产物必须含真实 /api/ 路由（拒绝自动生成的空 Worker）',
  /b'\/api\/' not in data/.test(SH));
t('outdir 出现 no-op-worker 一律 FAIL',
  /'no-op-worker' in f/.test(SH) && /if noops: bad/.test(SH));
t('干跑日志里 assets 读取记录必须恰好一条',
  /if len\(ms\) != 1: bad/.test(SH));

console.log('④ 线上真验收');
t('线上 HTML 必须逐字以本地全文开头',
  /remote\.startswith\(local\)/.test(SH) && /不是本地全文开头/.test(SH));
t('尾部增量只允许 Cloudflare 注入脚本',
  /cloudflareinsights/.test(SH) && /__CF\$cv\$params/.test(SH) && /len\(lines\) > 4/.test(SH));
t('验收检查 HTTP 200', /r\.status != 200/.test(SH));

console.log('⑤ 变异护栏（删关键判据后断言必须失效）');
const m1 = cut(SH, '--config ./wrangler.toml', 'CONFIG_FLAG_REMOVED');
t('删掉 --config 后，「至少两处」断言失效',
  (m1.match(/--config \.\/wrangler\.toml/g) || []).length >= 2 === false);

const m2 = cut(SH, 'env -u NODE_OPTIONS', 'NODE_FLAG_REMOVED');
t('删掉 NODE_OPTIONS 清理后，对应断言失效',
  (m2.match(/env -u NODE_OPTIONS/g) || []).length >= 2 === false);

const m3 = cut(SH, 'os.path.realpath(path) != os.path.realpath(web)', 'False');
t('去掉 assets 路径 realpath 比对后，判据断言失效',
  /os\.path\.realpath\(path\)\s*!=\s*os\.path\.realpath\(web\)/.test(m3) === false);

const m4 = cut(SH, "if noops: bad(f'outdir 出现 no-op-worker：{noops}')", 'pass');
t('去掉 no-op-worker 禁令后，判据断言失效',
  /if noops: bad/.test(m4) === false);

const m5 = cut(SH, 'remote.startswith(local)', 'True');
t('把线上验收改成恒真后，前缀断言失效',
  /remote\.startswith\(local\)/.test(m5) === false);

const m6 = cut(SH, '--dry-run --outdir "${BUNDLE}"', 'DRY_RUN_REMOVED');
t('去掉干跑 --outdir 后，干跑顺序断言失效',
  /deploy --config \.\/wrangler\.toml --dry-run --outdir/.test(m6) === false);

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail ? 1 : 0);
