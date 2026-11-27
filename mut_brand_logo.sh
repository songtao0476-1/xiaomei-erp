#!/bin/bash
# v1.52.0 三端 logo 统一判据变异自测：证明 LauncherLogoTest 不是摆设。
#   V1 把 mdpi 图标换成同尺寸纯红 PNG → 必须红「必须由真相源切图生成（sha256）」
#   V2 把 xxhdpi 图标换成错误尺寸     → 必须红「图标尺寸必须是 144×144」
#   V3 把 round 图标换回旧气泡字节     → 必须红「圆图标与方图标必须同源于设计卡」
# 方法论：注入 → 必须红 → 逐字节还原 → cmp 校验 + 全绿复核。
set -uo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
export JAVA_HOME=/Users/songtao/.workbuddy/binaries/jdk17/jdk-17.0.13+11/Contents/Home
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools
export PATH="${JAVA_HOME}/bin:${PATH}"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/mbbm-brand-logo-mut-XXXXXX")"

RES="${ROOT}/app/src/main/res"
FILES="mdpi:${RES}/mipmap-mdpi/ic_launcher.png xxhdpi:${RES}/mipmap-xxhdpi/ic_launcher.png round:${RES}/mipmap-xxhdpi/ic_launcher_round.png"
for pair in ${FILES}; do
  name="${pair%%:*}"; path="${pair#*:}"
  mkdir -p "${TMP}/snap"
  cp "${path}" "${TMP}/snap/${name}"
done

restore_all() {
  cp "${TMP}/snap/mdpi" "${RES}/mipmap-mdpi/ic_launcher.png"
  cp "${TMP}/snap/xxhdpi" "${RES}/mipmap-xxhdpi/ic_launcher.png"
  cp "${TMP}/snap/round" "${RES}/mipmap-xxhdpi/ic_launcher_round.png"
  touch "${RES}/mipmap-mdpi/ic_launcher.png" "${RES}/mipmap-xxhdpi/ic_launcher.png" "${RES}/mipmap-xxhdpi/ic_launcher_round.png"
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
import io, sys
from pathlib import Path
from PIL import Image

root, name = sys.argv[1:3]
res = Path(root) / 'app/src/main/res'
if name == 'V1':
    p = res / 'mipmap-mdpi/ic_launcher.png'
    Image.new('RGB', (48, 48), (200, 16, 46)).save(p, 'PNG')
elif name == 'V2':
    p = res / 'mipmap-xxhdpi/ic_launcher.png'
    Image.new('RGB', (72, 72), (7, 8, 10)).save(p, 'PNG')
elif name == 'V3':
    p = res / 'mipmap-xxhdpi/ic_launcher_round.png'
    Image.new('RGB', (144, 144), (240, 22, 47)).save(p, 'PNG')
else:
    raise SystemExit('unknown mutation ' + name)
PY
}

# 外部 PNG 资源变动必须 --rerun-tasks，否则 gradle 复用旧测试 XML 造成假绿。
run_tests() {
  local log="$1"
  (cd "${ROOT}" && ./gradlew testDebugUnitTest --offline --rerun-tasks > "${log}" 2>&1)
  return $?
}

XMLS="${ROOT}/app/build/test-results/testDebugUnitTest/TEST-com.mbbm.im.util.LauncherLogoTest.xml"

run_case() {
  local id="$1" expect="$2" rc
  apply_mut "${id}" || { echo "✘ ${id} 注入失败"; return 1; }
  run_tests "${TMP}/${id}.log"; rc=$?
  if [ "${rc}" = "0" ]; then
    echo "✘ ${id} 判据仍全绿（应红：${expect}）"
    return 1
  fi
  if grep -qF "${expect}" "${XMLS}" 2>/dev/null; then
    echo "✔ ${id} 真变红：${expect}"
    return 0
  fi
  echo "✘ ${id} 红了但不是预期判据（期望含：${expect}）"
  grep -E 'FAILED|AssertionError' "${XMLS}" 2>/dev/null | head -6
  return 1
}

PASS=0; FAIL=0
run_case V1 '必须由真相源切图生成（sha256）' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V2 '图标尺寸必须是 144' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V3 '圆图标与方图标必须同源于设计卡' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all

echo '== 还原后全绿复核'
run_tests "${TMP}/restore.log"
if [ "$?" = "0" ]; then
  echo '✔ 还原后 LauncherLogoTest 全绿'
  PASS=$((PASS+1))
else
  echo '✘ 还原后仍红'
  tail -12 "${TMP}/restore.log"
  FAIL=$((FAIL+1))
fi

for pair in ${FILES}; do
  name="${pair%%:*}"; path="${pair#*:}"
  if cmp -s "${TMP}/snap/${name}" "${path}"; then
    echo "还原 ${name}: 逐字节一致"
  else
    echo "还原 ${name}: 不一致"
    FAIL=$((FAIL+1))
  fi
done

echo "汇总：${PASS} PASS / ${FAIL} FAIL"
[ "${FAIL}" -eq 0 ]
