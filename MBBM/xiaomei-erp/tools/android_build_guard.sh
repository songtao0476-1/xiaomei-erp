#!/usr/bin/env bash
# 小莓ERP 发布门禁：安卓 Java 必须「真编译」通过，不能只靠 test/node 的静态断言。
#
# 背景（v3.102 欠账）：v3.98 在 ScreenInventory.adjustSheet 的 lambda 里重复声明变量 r，
# 主分支连续多个版本 Java 根本编不过，但全量验收 80 个用例文件一直全绿——静态检查
# 看不出变量遮蔽 / 类型错误。当时还误判「本机无 JDK」，真相是 local.properties 的
# sdk.dir 漂到了已不存在的旧目录。
#
# 纪律：缺 JDK / 缺 SDK / 编译失败一律 exit 1，**SKIP 不当绿灯**。
# 用法：bash tools/android_build_guard.sh [repo_root]
# 显式传入无效的 JAVA_HOME / ANDROID_HOME 会直接判失败（尊重显式配置，不偷偷回退）；
# 未传时才自动探测本机可用的 JDK17 与 Android SDK，并自愈失效的 sdk.dir。
# ⚠ 所有变量一律 ${} 包裹：中文 locale 下 "$VAR（中文）" 的全角括号会被 bash 吞进变量名，
#   set -u 会误报 unbound variable，让本该打印 ❌ 的失败分支变成一句看不懂的报错。
set -uo pipefail

ROOT="${1:-$(cd "$(dirname "$0")/.." && pwd)}"
cd "${ROOT}/android" || { echo "❌ 找不到安卓工程目录：${ROOT}/android"; exit 1; }

# ---------- JDK ----------
if [ -n "${JAVA_HOME:-}" ]; then
  if [ ! -x "${JAVA_HOME}/bin/javac" ]; then
    echo "❌ 显式指定的 JAVA_HOME 无 javac：${JAVA_HOME}（发布门禁不放行）"; exit 1
  fi
else
  for c in /opt/homebrew/opt/openjdk@17 /opt/homebrew/opt/openjdk@21 /opt/homebrew/opt/openjdk; do
    [ -x "$c/bin/javac" ] && JAVA_HOME="$c" && break
  done
  if [ -z "${JAVA_HOME:-}" ] && [ -x /usr/libexec/java_home ]; then
    JAVA_HOME=$(/usr/libexec/java_home -v 17 2>/dev/null || true)
  fi
  if [ -z "${JAVA_HOME:-}" ] || [ ! -x "${JAVA_HOME}/bin/javac" ]; then
    echo "❌ 未找到可用 JDK（javac）。请安装 JDK 17 或设置 JAVA_HOME（发布门禁不放行）"; exit 1
  fi
fi

# ---------- Android SDK ----------
if [ -n "${ANDROID_HOME:-}" ]; then
  if [ ! -d "${ANDROID_HOME}/platforms" ]; then
    echo "❌ 显式指定的 ANDROID_HOME 无 platforms/：${ANDROID_HOME}（发布门禁不放行）"; exit 1
  fi
else
  for c in "$HOME/Library/Android/sdk" /opt/homebrew/share/android-commandlinetools /opt/homebrew/share/android-sdk /usr/local/share/android-sdk; do
    [ -d "$c/platforms" ] && ANDROID_HOME="$c" && break
  done
  if [ -z "${ANDROID_HOME:-}" ]; then
    echo "❌ 未找到 Android SDK（platforms/）。请安装或设置 ANDROID_HOME（发布门禁不放行）"; exit 1
  fi
fi

# ---------- local.properties 的 sdk.dir 漂移自愈 ----------
# Gradle 优先读 sdk.dir，且该文件是本机配置（gitignore 不入库），路径漂移会让
# 「明明装了 SDK」却报找不到——这正是此前误判「安卓不能编译」的根因。
LOCAL=local.properties
CUR=$(grep '^sdk.dir=' "${LOCAL}" 2>/dev/null | head -1 | cut -d= -f2- || true)
if [ -n "${CUR}" ] && [ ! -d "${CUR}/platforms" ]; then
  echo "  ⚠ sdk.dir 指向失效路径：${CUR} → 自动改为 ${ANDROID_HOME}"
  TMP="${LOCAL}.tmp.$$"
  (grep -v '^sdk.dir=' "${LOCAL}" 2>/dev/null || true) > "${TMP}"
  printf 'sdk.dir=%s\n' "${ANDROID_HOME}" >> "${TMP}"
  mv "${TMP}" "${LOCAL}"
elif [ -z "${CUR}" ]; then
  printf 'sdk.dir=%s\n' "${ANDROID_HOME}" >> "${LOCAL}"
fi

# ---------- 真编译 ----------
LOG=$(mktemp)
trap 'rm -f "$LOG"' EXIT
echo "  JDK=${JAVA_HOME}"
echo "  SDK=${ANDROID_HOME}"
if ! JAVA_HOME="${JAVA_HOME}" ANDROID_HOME="${ANDROID_HOME}" \
    bash ./gradlew :app:compileDebugJavaWithJavac --no-daemon --quiet > "${LOG}" 2>&1; then
  echo "❌ 安卓 Java 真编译失败（发布门禁不放行）："
  tail -40 "${LOG}" | sed 's/^/     /'
  exit 1
fi
echo "✅ 安卓 Java 真编译通过（compileDebugJavaWithJavac）"
exit 0
