#!/usr/bin/env bash
# 小莓ERP Web 发布护栏（v3.110）：先干跑钉死打包范围，通过后才准实跑，实跑后逐字验收线上。
#
# 🔴 背景（2026-11-11 实测）：wrangler 4.127 默认开启 --autoconfig，若不带
#    「--config ./wrangler.toml」就读不到配置，生成 no-op-worker.js，并把 assets 目录
#    解析成整个 MBBM-source 仓库（31579 个文件）——当时只是恰好有个 30MB 测试镜像触发
#    「Asset too large」才中止；否则等于把仓库源码当静态资源传上线。
#    另外托管 node 的 NODE_OPTIONS shim 会让 wrangler 写日志时 EPIPE，必须清掉。
#
# 纪律（SKIP / 关键字命中都不当绿灯）：
#   1. wrangler.toml 必须存在且声明 assets.directory="../web"
#   2. 干跑日志里必须出现「Read N files from the assets directory PATH」
#   3. PATH 的 realpath 必须等于本仓库 web/ 的 realpath（这一条拦住整个仓库误扫）
#   4. N 必须与 web/ 实际文件数同量级（≤ 实际数+3 且 ≤ 32），防止目录里塞了别的东西
#   5. outdir 必须产出真实 index.js（>100KB 且含 /api/），且不得出现 no-op-worker.js
#   6. 实跑后线上 HTML 必须以本地 web/index.html 全文开头；末尾只允许 Cloudflare
#      自动注入的 beacon / challenge 脚本行，多一个字符都判失败
#
# 用法：
#   bash tools/web_deploy_guard.sh                 # 干跑 → 实跑部署 → 线上验收
#   bash tools/web_deploy_guard.sh --check-only    # 只做干跑与五项判据，不部署（CI / 自检）
#   bash tools/web_deploy_guard.sh --site=URL      # 覆盖验收站点
# 可用 NODE_BIN / WRANGLER_JS 环境变量覆盖运行时路径。
# ⚠ 所有变量一律 ${} 包裹：中文 locale 下 "$VAR（中文）" 的全角括号会被 bash 吞进变量名，
#   set -u 会把本该打印 ❌ 的失败分支变成一句看不懂的 unbound variable 报错。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORKER_DIR="${ROOT}/worker"
WEB_DIR="${ROOT}/web"
CONFIG="${WORKER_DIR}/wrangler.toml"
SITE="https://erp.mbbm.asia/"
CHECK_ONLY=0
for ARG in "$@"; do
  case "${ARG}" in
    --check-only) CHECK_ONLY=1 ;;
    --site=*) SITE="${ARG#--site=}" ;;
    *) echo "❌ 未知参数：${ARG}（仅支持 --check-only / --site=URL）"; exit 2 ;;
  esac
done

[ -f "${CONFIG}" ] || { echo "❌ 找不到 ${CONFIG}"; exit 1; }
[ -d "${WEB_DIR}" ] || { echo "❌ 找不到 ${WEB_DIR}"; exit 1; }
python3 - "${CONFIG}" <<'PY' || exit 1
import re, sys
s = open(sys.argv[1], encoding='utf-8').read()
m = re.search(r'^\s*assets\s*=\s*\{[^}]*directory\s*=\s*"\.\./web"', s, re.M)
if not m:
    print('❌ wrangler.toml 未声明 assets.directory="../web"，拒绝部署'); sys.exit(1)
if not re.search(r'^\s*main\s*=\s*"src/index\.js"', s, re.M):
    print('❌ wrangler.toml 的 main 不是 src/index.js，拒绝部署'); sys.exit(1)
print('  ✅ 配置校验：wrangler.toml 的 main / assets 均符合预期')
PY

# ---------- 运行时定位 ----------
NODE_BIN="${NODE_BIN:-}"
if [ -z "${NODE_BIN}" ]; then
  for C in "${HOME}"/.workbuddy/binaries/node/versions/*/bin/node /opt/homebrew/bin/node /usr/local/bin/node; do
    [ -x "${C}" ] && NODE_BIN="${C}" && break
  done
fi
if [ -z "${NODE_BIN}" ] && [ -x /usr/bin/node ]; then NODE_BIN=/usr/bin/node; fi
[ -n "${NODE_BIN}" ] && [ -x "${NODE_BIN}" ] || { echo "❌ 未找到 node 运行时（NODE_BIN）"; exit 1; }

WRANGLER_JS="${WRANGLER_JS:-}"
if [ -z "${WRANGLER_JS}" ]; then
  for C in "${HOME}/.workbuddy/binaries/node/workspace/node_modules/wrangler/bin/wrangler.js" \
           "${ROOT}/node_modules/wrangler/bin/wrangler.js"; do
    [ -f "${C}" ] && WRANGLER_JS="${C}" && break
  done
fi
if [ -z "${WRANGLER_JS}" ] && command -v wrangler >/dev/null 2>&1; then WRANGLER_JS="$(command -v wrangler)"; fi
[ -n "${WRANGLER_JS}" ] && [ -f "${WRANGLER_JS}" ] || { echo "❌ 未找到 wrangler 入口（WRANGLER_JS）"; exit 1; }

TMP="$(mktemp -d)"
trap 'rm -rf "${TMP}"' EXIT
LOG="${TMP}/dry.log"
BUNDLE="${TMP}/bundle"

echo "── 干跑（--config ./wrangler.toml）──"
if ! ( cd "${WORKER_DIR}" && env -u NODE_OPTIONS WRANGLER_SEND_METRICS=false \
        "${NODE_BIN}" "${WRANGLER_JS}" deploy --config ./wrangler.toml --dry-run --outdir "${BUNDLE}" \
        > "${LOG}" 2>&1 ); then
  echo "❌ 干跑失败，拒绝部署。日志尾部："
  tail -25 "${LOG}"
  exit 1
fi
grep -E 'Read [0-9]+ files from the assets directory|Total Upload|--dry-run' "${LOG}" || true

echo "── 干跑五项硬判据 ──"
python3 - "${LOG}" "${BUNDLE}" "${WEB_DIR}" <<'PY' || exit 1
import os, re, sys
log, bundle, web = sys.argv[1], sys.argv[2], sys.argv[3]
txt = open(log, encoding='utf-8', errors='replace').read()
ms = re.findall(r'Read (\d+) files from the assets directory (.+)', txt)
def bad(msg):
    print('❌ ' + msg); sys.exit(1)
if len(ms) != 1: bad(f'干跑日志里应有且仅有一条 assets 读取记录，实际 {len(ms)} 条')
n, path = int(ms[0][0]), ms[0][1].strip()
if os.path.realpath(path) != os.path.realpath(web):
    bad(f'assets 目录不是 {web}，实际是 {path}（整个仓库误扫的典型信号）')
actual = sum(len(fs) for _, _, fs in os.walk(web))
if not (1 <= n <= actual + 3 and n <= 32):
    bad(f'assets 文件数异常：wrangler 读到 {n} 个，web/ 实际 {actual} 个')
print(f'  ✅ 打包范围：{path}（{n} 个文件，web/ 实际 {actual} 个）')
entry = os.path.join(bundle, 'index.js')
if not os.path.isfile(entry): bad('outdir 缺少 index.js（可能生成了 no-op-worker）')
size = os.path.getsize(entry)
if size < 100_000: bad(f'index.js 只有 {size} 字节，疑似 no-op worker')
data = open(entry, 'rb').read()
if b'/api/' not in data: bad('index.js 里找不到 /api/，疑似自动生成的空 Worker')
print(f'  ✅ Worker 产物：index.js {size} 字节，含真实 API 路由')
noops = [f for f in os.listdir(bundle) if 'no-op-worker' in f]
if noops: bad(f'outdir 出现 no-op-worker：{noops}')
print('  ✅ 未出现 no-op-worker.js')
PY

if [ "${CHECK_ONLY}" = "1" ]; then
  echo "✅ 干跑五项判据全绿（--check-only，未部署）"
  exit 0
fi

echo "── 实跑部署 ──"
( cd "${WORKER_DIR}" && env -u NODE_OPTIONS WRANGLER_SEND_METRICS=false \
    "${NODE_BIN}" "${WRANGLER_JS}" deploy --config ./wrangler.toml ) 2>&1 | tail -18
# 上面用了管道，pipefail 已保证 wrangler 失败会中断
echo "── 线上逐字验收 ──"
python3 - "${SITE}" "${WEB_DIR}/index.html" <<'PY' || exit 1
import sys, urllib.request, ssl
site, local_file = sys.argv[1], sys.argv[2]
local = open(local_file, encoding='utf-8').read()
req = urllib.request.Request(site, headers={'User-Agent': 'Mozilla/5.0', 'Cache-Control': 'no-cache'})
r = urllib.request.urlopen(req, timeout=30, context=ssl._create_unverified_context())
remote = r.read().decode('utf-8', 'replace')
def bad(msg):
    print('❌ ' + msg); sys.exit(1)
if r.status != 200: bad(f'线上返回 HTTP {r.status}')
if not remote.startswith(local):
    bad(f'线上 HTML 不是本地全文开头（线上 {len(remote)} / 本地 {len(local)} 字符）——可能仍是旧版或被改写')
tail = remote[len(local):]
if tail.strip():
    lines = [x for x in tail.splitlines() if x.strip()]
    if len(lines) > 4: bad(f'线上尾部多出 {len(lines)} 行，不像 Cloudflare 注入')
    for ln in lines:
        if '<script' not in ln or not any(k in ln for k in ('cloudflareinsights', '__CF$cv$params', 'challenge')):
            bad(f'线上尾部出现非 Cloudflare 注入内容：{ln[:120]}')
    print(f'  ✅ 线上尾部 {len(tail)} 字符均为 Cloudflare 自动注入脚本（{len(lines)} 行）')
else:
    print('  ✅ 线上与本地逐字一致（本次无注入）')
print(f'  ✅ 线上 HTML 前 {len(local)} 字符与本地 web/index.html 逐字一致（HTTP 200）')
PY
echo "✅ Web 发布完成且验收通过"
