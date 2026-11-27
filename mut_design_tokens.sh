#!/bin/bash
# v1.49.0 设计令牌体系判据变异自测：证明 T1~T4 不是摆设。
#   V1 surface 令牌值改错       → 必须红「surface」
#   V2 字号阶梯 fs_lg 改错      → 必须红「字号阶梯 fs_lg」
#   V3 圆角阶梯 r_md 改错       → 必须红「圆角阶梯 r_md」
#   V4 间距阶梯 sp_4 改错       → 必须红「间距阶梯 sp_4」
#   V5 @我 错误红退回硬编码     → 必须红「@我 标记须走 danger」
#   V6 气泡链接色退回硬编码     → 必须红「气泡链接色须走 link」
#   V7 在线点退回硬编码         → 必须红「会话在线点须走 success」
#   V8 chip 边框退回硬编码      → 必须红「chip 边框须走 border」
# 方法论：注入 → 必须红 → 逐字节还原 → cmp 校验 + 全绿复核。
set -uo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
export JAVA_HOME=/Users/songtao/.workbuddy/binaries/jdk17/jdk-17.0.13+11/Contents/Home
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools
export PATH="${JAVA_HOME}/bin:${PATH}"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/mbbm-design-mut-XXXXXX")"

COLORS="${ROOT}/app/src/main/res/values/colors.xml"
DIMENS="${ROOT}/app/src/main/res/values/dimens.xml"
MSG="${ROOT}/app/src/main/res/layout/item_message.xml"
CONV="${ROOT}/app/src/main/res/layout/item_conversation.xml"
CHIP="${ROOT}/app/src/main/res/drawable/bg_chip.xml"

FILES="colors:${COLORS} dimens:${DIMENS} msg:${MSG} conv:${CONV} chip:${CHIP}"
for pair in ${FILES}; do
  name="${pair%%:*}"; path="${pair#*:}"
  mkdir -p "${TMP}/snap"
  cp "${path}" "${TMP}/snap/${name}"
done

restore_all() {
  cp "${TMP}/snap/colors" "${COLORS}"
  cp "${TMP}/snap/dimens" "${DIMENS}"
  cp "${TMP}/snap/msg" "${MSG}"
  cp "${TMP}/snap/conv" "${CONV}"
  cp "${TMP}/snap/chip" "${CHIP}"
  touch "${COLORS}" "${DIMENS}" "${MSG}" "${CONV}" "${CHIP}"
}
CLEANED=0
cleanup() {
  if [ "${CLEANED}" -eq 0 ]; then
    CLEANED=1
    restore_all
    for pair in ${FILES}; do
      name="${pair%%:*}"; path="${pair#*:}"
      cmp -s "${TMP}/snap/${name}" "${path}" || echo "✘ 还原不一致: ${name}"
    done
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
MUTS = {
  'V1': ('app/src/main/res/values/colors.xml',
         '<color name="surface">#16191E</color>',
         '<color name="surface">#000000</color>'),
  'V2': ('app/src/main/res/values/dimens.xml',
         '<dimen name="fs_lg">15sp</dimen>',
         '<dimen name="fs_lg">99sp</dimen>'),
  'V3': ('app/src/main/res/values/dimens.xml',
         '<dimen name="r_md">12dp</dimen>',
         '<dimen name="r_md">99dp</dimen>'),
  'V4': ('app/src/main/res/values/dimens.xml',
         '<dimen name="sp_4">16dp</dimen>',
         '<dimen name="sp_4">99dp</dimen>'),
  'V5': ('app/src/main/res/layout/item_message.xml',
         'android:text="📢 有人@我" android:textColor="@color/danger"',
         'android:text="📢 有人@我" android:textColor="#E53935"'),
  'V6': ('app/src/main/res/layout/item_message.xml',
         'android:textColorLink="@color/link"',
         'android:textColorLink="#4FA3FF"'),
  'V7': ('app/src/main/res/layout/item_conversation.xml',
         'android:background="@drawable/bg_circle"\n            android:backgroundTint="@color/success"',
         'android:background="@drawable/bg_circle"\n            android:backgroundTint="#39D353"'),
  'V8': ('app/src/main/res/drawable/bg_chip.xml',
         '<stroke android:width="1dp" android:color="@color/border"',
         '<stroke android:width="1dp" android:color="#33373F"'),
}
rel, old, new = MUTS[name]
p = os.path.join(root, rel)
s = open(p, encoding='utf-8').read()
assert s.count(old) == 1, ('MUT_APPLY_FAIL', name, rel, s.count(old))
open(p, 'w', encoding='utf-8').write(s.replace(old, new, 1))
print('MUT_APPLIED ' + name)
PY
}

# 改外部资源（XML/drawable）时 gradle 增量会复用旧测试 XML，必须 --rerun-tasks。
run_tests() {
  local log="$1"
  (cd "${ROOT}" && ./gradlew testDebugUnitTest --offline --rerun-tasks > "${log}" 2>&1)
  return $?
}

XMLS="${ROOT}/app/build/test-results/testDebugUnitTest/TEST-com.mbbm.im.util.DesignTokensTest.xml"

run_case() {
  local id="$1" expect="$2" out rc
  apply_mut "${id}" || { echo "✘ ${id} 注入失败"; return 1; }
  out="$(run_tests "${TMP}/${id}.log" 2>&1)"; rc=$?
  if [ "${rc}" = "0" ]; then
    echo "✘ ${id} 判据仍全绿（应红：${expect}）"
    return 1
  fi
  local found=0
  for xml in ${XMLS}; do
    if grep -qF "${expect}" "${xml}" 2>/dev/null; then found=1; break; fi
  done
  if [ "${found}" = "1" ]; then
    echo "✔ ${id} 真变红：${expect}"
    return 0
  fi
  if grep -qF "${expect}" "${TMP}/${id}.log"; then
    echo "✔ ${id} 真变红：${expect}"
    return 0
  fi
  echo "✘ ${id} 红了但不是预期判据（期望含：${expect}）"
  grep -E 'FAILED|错误:|AssertionError' "${TMP}/${id}.log" | head -6
  return 1
}

PASS=0; FAIL=0
run_case V1 'surface' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V2 '字号阶梯 fs_lg' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V3 '圆角阶梯 r_md' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V4 '间距阶梯 sp_4' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V5 '@我 标记须走 danger' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V6 '气泡链接色须走 link' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V7 '会话在线点须走 success' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V8 'chip 边框须走 border' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all

echo '== 还原后全绿复核'
out="$(run_tests "${TMP}/restore.log" 2>&1)"; rc=$?
if [ "${rc}" = "0" ]; then
  echo '✔ 还原后 235 单测全绿'
  PASS=$((PASS+1))
else
  echo "✘ 还原后仍红（rc=${rc}）"
  tail -12 "${TMP}/restore.log"
  FAIL=$((FAIL+1))
fi

for pair in ${FILES}; do
  name="${pair%%:*}"; path="${pair#*:}"
  if cmp -s "${TMP}/snap/${name}" "${path}"; then
    echo "还原 ${name}: 逐字节一致"
  else
    echo "✘ 还原 ${name}: 与备份不一致"
    FAIL=$((FAIL+1))
  fi
done
echo '----'
echo "变异汇总: ${PASS} PASS / ${FAIL} FAIL"
[ "${FAIL}" -eq 0 ]
