#!/bin/bash
# GitHub Actions 判据变异自测：证明 C1~C3 能抓住「CI 写死版本」这个真实回归。
#   C1 把 Verify 步骤改回 v1.42.0 硬编码 → 必须红「CI 不得出现任何形如 v1.42.0 的硬编码版本」
#   C2 把版本读取步骤删掉             → 必须红「必须存在从 build.gradle 读取版本的步骤」
#   C3 把单测步骤删掉                 → 必须红「CI 必须跑单测」
# 方法论：注入 → 必须红 → 逐字节还原 → cmp 校验 + 全绿复核。
set -uo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
export JAVA_HOME=/Users/songtao/.workbuddy/binaries/jdk17/jdk-17.0.13+11/Contents/Home
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools
export PATH="${JAVA_HOME}/bin:${PATH}"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/mbbm-ci-mut-XXXXXX")"

WF="${ROOT}/.github/workflows/android-build.yml"
cp "${WF}" "${TMP}/snap-wf"

restore_all() {
  cp "${TMP}/snap-wf" "${WF}"
  touch "${WF}"
}
CLEANED=0
cleanup() {
  if [ "${CLEANED}" -eq 0 ]; then
    CLEANED=1
    restore_all
    cmp -s "${TMP}/snap-wf" "${WF}" || echo "✘ 还原不一致: workflow"
    rm -rf "${TMP}"
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

apply_mut() {
  python3 - "${ROOT}" "$1" <<'PY'
import sys, os
root, name = sys.argv[1:3]
p = os.path.join(root, '.github/workflows/android-build.yml')
s = open(p, encoding='utf-8').read()
MUTS = {
  'C1': ('case "$APK" in\n            *"v${VER}.apk") ;;\n            *) echo "APK 文件名版本不匹配：期望 v${VER}，实际 ${APK}"; exit 1 ;;\n          esac',
         '# MUT: hardcoded version check\n          grep -q "v1.42.0" app/build.gradle'),
  'C2': ('      - name: Read version from build.gradle\n        id: version\n',
         '      # MUT: version step removed\n'),
  'C3': ('      - name: Unit tests\n        run: ./gradlew testDebugUnitTest --no-daemon\n',
         '      # MUT: unit tests removed\n'),
}
old, new = MUTS[name]
assert s.count(old) == 1, ('MUT_APPLY_FAIL', name, s.count(old))
open(p, 'w', encoding='utf-8').write(s.replace(old, new))
print('MUT_APPLIED ' + name)
PY
}

run_tests() {
  # workflow 是外部资源，Java 测试类未变时 gradle 增量会复用旧 XML → 变异假绿；必须强制重跑。
  (cd "${ROOT}" && ./gradlew testDebugUnitTest --offline --rerun-tasks > "$1" 2>&1)
  return $?
}

XML="${ROOT}/app/build/test-results/testDebugUnitTest/TEST-com.mbbm.im.util.CiWorkflowTest.xml"

run_case() {
  local id="$1" expect="$2" rc found
  apply_mut "${id}" || { echo "✘ ${id} 注入失败"; return 1; }
  run_tests "${TMP}/${id}.log"; rc=$?
  if [ "${rc}" = "0" ]; then
    echo "✘ ${id} 判据仍全绿（应红：${expect}）"
    return 1
  fi
  found=0
  grep -qF "${expect}" "${XML}" 2>/dev/null && found=1
  if [ "${found}" = "1" ]; then
    echo "✔ ${id} 真变红：${expect}"
    grep -hF "${expect}" "${XML}" | head -1
    return 0
  fi
  echo "✘ ${id} 红了但不是预期判据（期望含：${expect}）"
  grep -E 'FAILED|错误:' "${TMP}/${id}.log" | head -6
  return 1
}

PASS=0; FAIL=0
run_case C1 'CI 不得出现任何形如 v1.42.0 的硬编码版本' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case C2 '必须存在从 build.gradle 读取版本的步骤' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case C3 'CI 必须跑单测' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all

echo '== 还原后全绿复核'
run_tests "${TMP}/restore.log"; rc=$?
if [ "${rc}" = "0" ]; then
  echo '✔ 还原后 222 单测全绿'
  PASS=$((PASS+1))
else
  echo "✘ 还原后仍红（rc=${rc}）"
  tail -12 "${TMP}/restore.log"
  FAIL=$((FAIL+1))
fi
if cmp -s "${TMP}/snap-wf" "${WF}"; then
  echo '还原 workflow: 逐字节一致'
else
  echo '✘ 还原 workflow: 与备份不一致'
  FAIL=$((FAIL+1))
fi
echo '----'
echo "变异汇总: ${PASS} PASS / ${FAIL} FAIL"
[ "${FAIL}" -eq 0 ]
