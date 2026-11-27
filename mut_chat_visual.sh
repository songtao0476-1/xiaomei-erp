#!/bin/bash
# v1.51.0 聊天主场景视觉精修判据变异自测：证明 ChatVisualTest V1~V6 不是摆设。
#   V1 content 对齐改错       → 必须红「content 容器必须按 mine 整体 END/START 对齐」
#   V2 尾巴退回硬编码橙红     → 必须红「我方尾巴须用 ThemeColors.brand 令牌」
#   V3 消息头像尺寸改错       → 必须红「消息行头像须 36dp 与标题栏一致」
#   V4 底部分隔线删 id        → 必须红「缺 divider_input 分隔线」
#   V5 底部分隔线改硬编码色   → 必须红「底部分隔线须用 border_soft 令牌」
#   V6 浅色 border_soft 改错  → 必须红「浅色须定义 border_soft」
# 方法论：注入 → 必须红 → 逐字节还原 → cmp 校验 + 全绿复核。
set -uo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
export JAVA_HOME=/Users/songtao/.workbuddy/binaries/jdk17/jdk-17.0.13+11/Contents/Home
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools
export PATH="${JAVA_HOME}/bin:${PATH}"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/mbbm-chat-visual-mut-XXXXXX")"

ADAPTER="${ROOT}/app/src/main/java/com/mbbm/im/adapter/MessageAdapter.java"
ITEM="${ROOT}/app/src/main/res/layout/item_message.xml"
CHAT="${ROOT}/app/src/main/res/layout/activity_chat.xml"
LIGHT="${ROOT}/app/src/main/res/values-notnight/colors.xml"

FILES="adapter:${ADAPTER} item:${ITEM} chat:${CHAT} light:${LIGHT}"
for pair in ${FILES}; do
  name="${pair%%:*}"; path="${pair#*:}"
  mkdir -p "${TMP}/snap"
  cp "${path}" "${TMP}/snap/${name}"
done

restore_all() {
  cp "${TMP}/snap/adapter" "${ADAPTER}"
  cp "${TMP}/snap/item" "${ITEM}"
  cp "${TMP}/snap/chat" "${CHAT}"
  cp "${TMP}/snap/light" "${LIGHT}"
  touch "${ADAPTER}" "${ITEM}" "${CHAT}" "${LIGHT}"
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
  'V1': ('app/src/main/java/com/mbbm/im/adapter/MessageAdapter.java',
         'vh.content.setGravity(mine ? Gravity.END : Gravity.START);',
         'vh.content.setGravity(Gravity.START);'),
  'V2': ('app/src/main/java/com/mbbm/im/adapter/MessageAdapter.java',
         'ThemeColors.brand(vh.itemView.getContext()) : 0xFF1A1D24',
         '0xFFE53935 : 0xFF1A1D24'),
  'V3': ('app/src/main/res/layout/item_message.xml',
         'android:id="@+id/img_avatar" android:layout_width="36dp" android:layout_height="36dp"',
         'android:id="@+id/img_avatar" android:layout_width="34dp" android:layout_height="34dp"'),
  'V4': ('app/src/main/res/layout/activity_chat.xml',
         'android:id="@+id/divider_input" android:layout_width="match_parent"',
         'android:layout_width="match_parent"'),
  'V5': ('app/src/main/res/layout/activity_chat.xml',
         'android:id="@+id/divider_input" android:layout_width="match_parent"\n            android:layout_height="1px" android:background="@color/border_soft"',
         'android:id="@+id/divider_input" android:layout_width="match_parent"\n            android:layout_height="1px" android:background="#FFFFFF"'),
  'V6': ('app/src/main/res/values-notnight/colors.xml',
         '<color name="border_soft">#E3E6E9</color>',
         '<color name="border_wrong">#E3E6E9</color>'),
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

XMLS="${ROOT}/app/build/test-results/testDebugUnitTest/TEST-com.mbbm.im.util.ChatVisualTest.xml"

run_case() {
  local id="$1" expect="$2" out rc
  apply_mut "${id}" || { echo "✘ ${id} 注入失败"; return 1; }
  out="$(run_tests "${TMP}/${id}.log" 2>&1)"; rc=$?
  if [ "${rc}" = "0" ]; then
    echo "✘ ${id} 判据仍全绿（应红：${expect}）"
    return 1
  fi
  local found=0
  if grep -qF "${expect}" "${XMLS}" 2>/dev/null; then found=1; fi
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
run_case V1 'content 容器必须按 mine 整体 END/START 对齐' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V2 '我方尾巴须用 ThemeColors.brand 令牌' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V3 '消息行头像须 36dp 与标题栏一致' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V4 '缺 divider_input 分隔线' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V5 '底部分隔线须用 border_soft 令牌' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V6 '浅色须定义 border_soft' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all

echo '== 还原后全绿复核'
out="$(run_tests "${TMP}/restore.log" 2>&1)"; rc=$?
if [ "${rc}" = "0" ]; then
  echo '✔ 还原后 248 单测全绿'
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
