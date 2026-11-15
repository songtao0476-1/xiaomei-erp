#!/usr/bin/env bash
# 小莓ERP 本地开发一键化（P3-6）
#
# 把「本地 D1 初始化 + 本地 dev 服务启动」这两步从历史记忆里的口头流程固化成幂等脚本，
# 新人 / 新机器 / 清空 state 后都能一条命令回到可登录、可跑 CRM 冒烟的状态。
#
# 用法：
#   bash tools/dev_local.sh doctor          # 只检查运行时（node / wrangler / state），不改任何东西
#   bash tools/dev_local.sh init            # 初始化本地 D1（schema + 47 个迁移 + 测试账号），已初始化则跳过
#   bash tools/dev_local.sh start           # 启动本地 dev 服务（默认 8788，PORT=xxxx 可覆盖）
#   bash tools/dev_local.sh up              # init + start
#   bash tools/dev_local.sh reset --force   # 🔴 删除本地 D1 state 后重新 init（显式 --force 才执行）
#   bash tools/dev_local.sh test            # 跑 CRM 冒烟脚本（不依赖 dev 服务，直接打进程内 worker）
#
# 环境变量：
#   PORT        dev 端口，默认 8788
#   NODE_BIN    node 运行时路径（默认自动探测）
#   WRANGLER_JS wrangler 入口 js 路径（默认自动探测）
#   TEST_EMAIL / TEST_PASS  本地测试账号，默认 crmtest@mbbm.asia / test1234
#
# 纪律（踩过的坑，别改）：
#   1. 所有 wrangler 调用都必须带 --config ./wrangler.toml 且 cwd 在 worker/，
#      否则 wrangler 4.x 的 autoconfig 会把整个仓库当 assets 扫描（见 tools/web_deploy_guard.sh 头注释）。
#   2. 显式 --persist-to worker/.wrangler/state/v3，保证 d1 execute 与 wrangler dev 用同一份本地库；
#      否则出现「初始化成功但 dev 起来是空库」。
#   3. init 幂等靠「本地 sqlite 已存在 users 表即跳过」，不靠 SQL 自身可重放
#      （迁移里有 ALTER TABLE ADD COLUMN，重放会报 duplicate column）。
#   4. reset 是破坏性操作，必须显式 --force，且只删 worker/.wrangler/state（本地库，不是线上 D1）。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORKER="${ROOT}/worker"
WEB="${ROOT}/web"
DB_NAME="xiaomei-erp-d1"
PORT="${PORT:-8788}"
PERSIST="${WORKER}/.wrangler/state/v3"
TEST_EMAIL="${TEST_EMAIL:-crmtest@mbbm.asia}"
TEST_PASS="${TEST_PASS:-test1234}"

say() { printf '%s\n' "$*"; }
die() { printf '❌ %s\n' "$*" >&2; exit 1; }

# ---------- 运行时定位（与 tools/web_deploy_guard.sh 同源，保证两台机器行为一致）----------
NODE_BIN="${NODE_BIN:-}"
if [ -z "${NODE_BIN}" ]; then
  for C in "${HOME}"/.workbuddy/binaries/node/versions/*/bin/node /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node; do
    [ -x "${C}" ] && NODE_BIN="${C}" && break
  done
fi

WRANGLER_JS="${WRANGLER_JS:-}"
if [ -z "${WRANGLER_JS}" ]; then
  for C in "${HOME}/.workbuddy/binaries/node/workspace/node_modules/wrangler/bin/wrangler.js" \
           "${ROOT}/node_modules/wrangler/bin/wrangler.js" \
           "${WORKER}/node_modules/wrangler/bin/wrangler.js"; do
    [ -f "${C}" ] && WRANGLER_JS="${C}" && break
  done
fi
if [ -z "${WRANGLER_JS}" ] && command -v wrangler >/dev/null 2>&1; then
  WRANGLER_JS="$(command -v wrangler)"
fi

wr() { ( cd "${WORKER}" && "${NODE_BIN}" "${WRANGLER_JS}" "$@" ); }

require_runtime() {
  [ -n "${NODE_BIN}" ] && [ -x "${NODE_BIN}" ] || die "未找到 node 运行时（可用 NODE_BIN 指定）"
  [ -n "${WRANGLER_JS}" ] && [ -f "${WRANGLER_JS}" ] || die "未找到 wrangler 入口（可用 WRANGLER_JS 指定）"
  [ -f "${WORKER}/wrangler.toml" ] || die "缺少 worker/wrangler.toml"
  [ -f "${WORKER}/schema.sql" ] || die "缺少 worker/schema.sql"
  [ -f "${WEB}/index.html" ] || die "缺少 web/index.html"
  local v
  v="$("${NODE_BIN}" -p 'process.versions.node')"
  say "  node      ${v}（${NODE_BIN}）"
  say "  wrangler  ${WRANGLER_JS}"
  say "  本地库    ${PERSIST}"
}

# 只认 D1 目录下的库文件：state/v3 下还有 KV / R2 的 metadata.sqlite，按名字乱抓会读错库
local_db_file() {
  find "${PERSIST}" -path '*/d1/*' -name '*.sqlite' -type f 2>/dev/null | grep -v 'metadata\.sqlite' | head -1
}

is_inited() {
  local f; f="$(local_db_file)"
  [ -n "${f}" ] || return 1
  "${NODE_BIN}" --experimental-sqlite -e '
    const { DatabaseSync } = require("node:sqlite");
    try {
      const db = new DatabaseSync(process.argv[1], { readOnly: true });
      const r = db.prepare("SELECT name FROM sqlite_master WHERE type=\x27table\x27 AND name=\x27users\x27").all();
      db.close();
      process.exit(r.length ? 0 : 1);
    } catch (e) { process.exit(1); }
  ' "${f}"
}

# ---------- init：schema + 迁移 + 测试账号（一次性合并成单条 SQL，避免 47 次 CLI 冷启动）----------
cmd_init() {
  require_runtime
  if is_inited; then
    say "✅ 本地 D1 已初始化，跳过（重建请用 bash tools/dev_local.sh reset --force）"
    return 0
  fi
  local SQL; SQL="$(mktemp -t xm_dev_init.XXXXXX).sql"
  trap 'rm -f "${SQL}"' EXIT

  {
    say "-- xiaomei-erp local D1 bootstrap"
    cat "${WORKER}/schema.sql"
    say ""
    # 迁移按文件名数字序执行（002_ 起，schema.sql 已覆盖 001 基线）
    for f in $(ls "${WORKER}"/schema_migrations/*.sql | sort); do
      say "-- >>> $(basename "${f}")"
      cat "${f}"
      say ""
    done
  } > "${SQL}"

  say "▶ 应用 schema + $(ls "${WORKER}"/schema_migrations/*.sql | wc -l | tr -d ' ') 个迁移 …"
  wr d1 execute "${DB_NAME}" --local --persist-to "${PERSIST}" --config ./wrangler.toml --yes --file "${SQL}" >/dev/null

  # 测试账号：pass_hash 用 worker/src/util.js 的 hashPassword 现算，保证与线上校验逻辑同一实现
  local HASH NOW
  HASH="$("${NODE_BIN}" --input-type=module -e "import { hashPassword } from '${WORKER}/src/util.js'; process.stdout.write(await hashPassword(process.argv[1]))" "${TEST_PASS}")"
  NOW="$(($(date +%s) * 1000))"
  local ACC; ACC="$(mktemp -t xm_dev_account.XXXXXX).sql"
  trap 'rm -f "${SQL}" "${ACC}"' EXIT
  cat > "${ACC}" <<SQL
INSERT INTO users(email,name,pass_hash,created_at)
VALUES('${TEST_EMAIL}','本地测试账号','${HASH}',${NOW})
ON CONFLICT(email) DO UPDATE SET pass_hash=excluded.pass_hash;
INSERT INTO workspaces(name,type,owner_user_id,status,created_at)
SELECT '本地测试账套','company',u.id,'opened',${NOW} FROM users u
WHERE u.email='${TEST_EMAIL}'
  AND NOT EXISTS (SELECT 1 FROM workspaces w WHERE w.owner_user_id=u.id);
INSERT INTO workspace_members(workspace_id,user_id,role,joined_at)
SELECT w.id,u.id,'owner',${NOW} FROM users u JOIN workspaces w ON w.owner_user_id=u.id
WHERE u.email='${TEST_EMAIL}'
  AND NOT EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id=w.id AND m.user_id=u.id);
SQL
  wr d1 execute "${DB_NAME}" --local --persist-to "${PERSIST}" --config ./wrangler.toml --yes --file "${ACC}" >/dev/null
  say "✅ 本地 D1 初始化完成"
  say "   测试账号 ${TEST_EMAIL} / ${TEST_PASS}（owner 角色，可直接进 CRM）"
}

cmd_start() {
  require_runtime
  is_inited || die "本地 D1 未初始化，先执行 bash tools/dev_local.sh init"
  say "▶ 启动本地 dev：http://127.0.0.1:${PORT}/（Ctrl+C 停止）"
  ( cd "${WORKER}" && "${NODE_BIN}" "${WRANGLER_JS}" dev --local --config ./wrangler.toml --port "${PORT}" --persist-to "${PERSIST}" )
}

cmd_reset() {
  local force="${1:-}"
  [ "${force}" = "--force" ] || die "reset 会删除本地 D1 数据（worker/.wrangler/state），确认请加 --force"
  require_runtime
  if [ -d "${WORKER}/.wrangler/state" ]; then
    say "▶ 删除本地 state：${WORKER}/.wrangler/state（仅本地，不涉及线上 D1）"
    rm -rf "${WORKER}/.wrangler/state"
  fi
  cmd_init
}

cmd_test() {
  require_runtime
  say "▶ CRM 冒烟（进程内 worker，不依赖 dev 服务）"
  ( cd "${ROOT}" && "${NODE_BIN}" --experimental-sqlite test/node/crm_smoke.mjs )
}

cmd_doctor() {
  require_runtime
  if is_inited; then say "  状态      已初始化"; else say "  状态      未初始化（bash tools/dev_local.sh init）"; fi
  local f; f="$(local_db_file)"
  [ -n "${f}" ] && say "  库文件    ${f}"
}

case "${1:-}" in
  doctor) cmd_doctor ;;
  init)   cmd_init ;;
  start)  cmd_start ;;
  up)     cmd_init; cmd_start ;;
  reset)  shift; cmd_reset "${1:-}" ;;
  test)   cmd_test ;;
  *) sed -n '2,30p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
