#!/bin/bash
# v1.50.0 浅色主题判据变异自测：证明 LightThemeTest T1~T7 不是摆设。
#   V1 浅色正文改白          → 必须红「浅色 text_primary」
#   V2 浅色图标改白          → 必须红「浅色 icon_tint」
#   V3 浅色状态栏标志反写     → 必须红「浅色状态栏标志」
#   V4 非法主题不回退深色     → 必须红「非法主题回退深色」
#   V5 启动不读主题偏好       → 必须红「MBBMImApp 接线 nightMode」
#   V6 设置页切换不即时生效    → 必须红「设置页即时生效」
#   V7 图标退回浅底白线       → 必须红「图标仍有浅底白线」
#   V8 动态文字色退回硬编码    → 必须红「浅底白字残留」
# 方法论：注入 → 必须红 → 逐字节还原 → cmp 校验 + 全绿复核。
set -uo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
export JAVA_HOME=/Users/songtao/.workbuddy/binaries/jdk17/jdk-17.0.13+11/Contents/Home
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools
export PATH="${JAVA_HOME}/bin:${PATH}"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/mbbm-light-mut-XXXXXX")"

LC="${ROOT}/app/src/main/res/values-notnight/colors.xml"
LB="${ROOT}/app/src/main/res/values-notnight/bools.xml"
TL="${ROOT}/app/src/main/java/com/mbbm/im/util/ThemeLogic.java"
APP="${ROOT}/app/src/main/java/com/mbbm/im/MBBMImApp.java"
SET="${ROOT}/app/src/main/java/com/mbbm/im/activity/SettingsActivity.java"
IC="${ROOT}/app/src/main/res/drawable/ic_back.xml"

FILES="lc:${LC} lb:${LB} tl:${TL} app:${APP} set:${SET} ic:${IC}"
for pair in ${FILES}; do
  name="${pair%%:*}"; path="${pair#*:}"
  mkdir -p "${TMP}/snap"
  cp "${path}" "${TMP}/snap/${name}"
done

restore_all() {
  cp "${TMP}/snap/lc" "${LC}"
  cp "${TMP}/snap/lb" "${LB}"
  cp "${TMP}/snap/tl" "${TL}"
  cp "${TMP}/snap/app" "${APP}"
  cp "${TMP}/snap/set" "${SET}"
  cp "${TMP}/snap/ic" "${IC}"
  touch "${LC}" "${LB}" "${TL}" "${APP}" "${SET}" "${IC}"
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
  'V1': ('app/src/main/res/values-notnight/colors.xml',
         '<color name="text_primary">#14171A</color>',
         '<color name="text_primary">#FFFFFF</color>', 1),
  'V2': ('app/src/main/res/values-notnight/colors.xml',
         '<color name="icon_tint">#3A4048</color>',
         '<color name="icon_tint">#FFFFFF</color>', 1),
  'V3': ('app/src/main/res/values-notnight/bools.xml',
         '<bool name="light_status_bar">true</bool>',
         '<bool name="light_status_bar">false</bool>', 1),
  'V4': ('app/src/main/java/com/mbbm/im/util/ThemeLogic.java',
         'return LIGHT.equals(value) ? LIGHT : DARK;',
         'return LIGHT.equals(value) ? LIGHT : LIGHT;', 1),
  'V5': ('app/src/main/java/com/mbbm/im/MBBMImApp.java',
         'ThemeLogic.nightMode(Pref.get(this, Pref.K_THEME, ThemeLogic.DARK))',
         'ThemeLogic.MODE_NIGHT_YES', 1),
  'V6': ('app/src/main/java/com/mbbm/im/activity/SettingsActivity.java',
         'recreate();', 'finish();', 1),
  'V7': ('app/src/main/res/drawable/ic_back.xml',
         'android:strokeColor="@color/icon_tint"',
         'android:strokeColor="#E8E8E8"', 1),
  'V8': ('app/src/main/java/com/mbbm/im/activity/SettingsActivity.java',
         'setTextColor(ContextCompat.getColor(this, R.color.text_primary))',
         'setTextColor(0xFFE8E8E8)', 1),
}
rel, old, new, need = MUTS[name]
p = os.path.join(root, rel)
s = open(p, encoding='utf-8').read()
assert s.count(old) >= need, ('MUT_APPLY_FAIL', name, rel, s.count(old))
open(p, 'w', encoding='utf-8').write(s.replace(old, new, need))
print('MUT_APPLIED ' + name)
PY
}

# 改外部资源 / Java 源码时 gradle 增量会复用旧测试 XML，必须 --rerun-tasks。
run_tests() {
  local log="$1"
  (cd "${ROOT}" && ./gradlew testDebugUnitTest --offline --rerun-tasks > "${log}" 2>&1)
  return $?
}

XMLS="${ROOT}/app/build/test-results/testDebugUnitTest/TEST-com.mbbm.im.util.LightThemeTest.xml"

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
run_case V1 '浅色 text_primary' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V2 '浅色 icon_tint' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V3 '浅色状态栏标志' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V4 '非法主题回退深色' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V5 'MBBMImApp 接线 nightMode' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V6 '设置页即时生效' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V7 '图标仍有浅底白线' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V8 '浅底白字残留' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all

echo '== 还原后全绿复核'
out="$(run_tests "${TMP}/restore.log" 2>&1)"; rc=$?
if [ "${rc}" = "0" ]; then
  echo '✔ 还原后 242 单测全绿'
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
