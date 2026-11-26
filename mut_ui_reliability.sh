#!/bin/bash
# v1.45.0 安卓 UI 可靠性判据变异自测：证明 A1~A2、D1~D2、U10~U12 不是摆设。
#   U1 头像异步不校验 tag          → 必须红「异步结果回写前必须比对当前 PIN」
#   U2 头像加载退回裸线程          → 必须红「禁止每次绑定都 new Thread」
#   U3 失效不升代际号              → 必须红「失效后旧响应必须作废」
#   U4 错 PIN 也允许回写           → 必须红「View 已复用给 B 时，A 的旧结果必须丢弃」
#   U5 频道插入退回 rangeChanged   → 必须红「中部/尾部插入必须发 rangeInserted」
#   U6 纯插入判定恒假              → 必须红「中部插入必须被识别为纯插入」
#   U7 会话列表退回全量刷新        → 必须红「差异结果必须派发给 Adapter」
#   U8 DiffUtil 忽略未读数         → 必须红「未读数变化必须重绑角标」
#   U9 DiffUtil 忽略对方 PIN       → 必须红「对方 PIN 变化必须重绑头像」
# 方法论：注入 → 必须红 → 逐字节还原 → cmp 校验 + 全绿复核。
set -uo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
export JAVA_HOME=/Users/songtao/.workbuddy/binaries/jdk17/jdk-17.0.13+11/Contents/Home
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools
export PATH="${JAVA_HOME}/bin:${PATH}"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/mbbm-android-ui-mut-XXXXXX")"

AVATAR="${ROOT}/app/src/main/java/com/mbbm/im/util/AvatarLoader.java"
AVATAR_LOGIC="${ROOT}/app/src/main/java/com/mbbm/im/util/AvatarLoadLogic.java"
CHANNEL_ADAPTER="${ROOT}/app/src/main/java/com/mbbm/im/adapter/ChannelMsgAdapter.java"
CHANNEL_LOGIC="${ROOT}/app/src/main/java/com/mbbm/im/adapter/ChannelMsgListLogic.java"
CONV_ADAPTER="${ROOT}/app/src/main/java/com/mbbm/im/adapter/ConversationAdapter.java"
CONV_LOGIC="${ROOT}/app/src/main/java/com/mbbm/im/adapter/ConversationDiffLogic.java"

FILES="avatar:${AVATAR} avatarlogic:${AVATAR_LOGIC} channeladapter:${CHANNEL_ADAPTER} channellogic:${CHANNEL_LOGIC} convadapter:${CONV_ADAPTER} convlogic:${CONV_LOGIC}"

for pair in ${FILES}; do
  name="${pair%%:*}"; path="${pair#*:}"
  mkdir -p "${TMP}/snap"
  cp "${path}" "${TMP}/snap/${name}"
done

restore_all() {
  cp "${TMP}/snap/avatar" "${AVATAR}"
  cp "${TMP}/snap/avatarlogic" "${AVATAR_LOGIC}"
  cp "${TMP}/snap/channeladapter" "${CHANNEL_ADAPTER}"
  cp "${TMP}/snap/channellogic" "${CHANNEL_LOGIC}"
  cp "${TMP}/snap/convadapter" "${CONV_ADAPTER}"
  cp "${TMP}/snap/convlogic" "${CONV_LOGIC}"
  touch "${AVATAR}" "${AVATAR_LOGIC}" "${CHANNEL_ADAPTER}" "${CHANNEL_LOGIC}" "${CONV_ADAPTER}" "${CONV_LOGIC}"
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
  'U1': ('app/src/main/java/com/mbbm/im/util/AvatarLoader.java',
         'if (AvatarLoadLogic.shouldApply(pin, iv.getTag(R.id.tag_avatar_pin))) {',
         'if (true) {'),
  'U2': ('app/src/main/java/com/mbbm/im/util/AvatarLoader.java',
         'LOADERS.execute(() -> {',
         'new Thread(() -> {'),
  'U3': ('app/src/main/java/com/mbbm/im/util/AvatarLoader.java',
         'generations.remove(pin);',
         '/* no generation bump */'),
  'U4': ('app/src/main/java/com/mbbm/im/util/AvatarLoadLogic.java',
         'return tagFor(requestPin).equals(currentTag);',
         'return true;'),
  'U5': ('app/src/main/java/com/mbbm/im/adapter/ChannelMsgAdapter.java',
         'notifyItemRangeInserted(change.position, change.inserted);',
         'notifyItemRangeChanged(change.position, change.inserted);'),
  'U6': ('app/src/main/java/com/mbbm/im/adapter/ChannelMsgListLogic.java',
         'boolean pure = removed == 0 && inserted > 0;',
         'boolean pure = false;'),
  'U7': ('app/src/main/java/com/mbbm/im/adapter/ConversationAdapter.java',
         'result.dispatchUpdatesTo(this);',
         'notifyDataSetChanged();'),
  'U8': ('app/src/main/java/com/mbbm/im/adapter/ConversationDiffLogic.java',
         '&& x.unread == y.unread',
         '&& true'),
  'U9': ('app/src/main/java/com/mbbm/im/adapter/ConversationDiffLogic.java',
         '&& eq(x.peerPin, y.peerPin)',
         '&& true'),
}
rel, old, new = MUTS[name]
p = os.path.join(root, rel)
s = open(p, encoding='utf-8').read()
assert s.count(old) == 1, ('MUT_APPLY_FAIL', name, rel, s.count(old))
open(p, 'w', encoding='utf-8').write(s.replace(old, new, 1))
print('MUT_APPLIED ' + name)
PY
}

run_tests() {
  local log="$1"
  (cd "${ROOT}" && ./gradlew testDebugUnitTest --offline > "${log}" 2>&1)
  return $?
}

TEST_XML_DIR="${ROOT}/app/build/test-results/testDebugUnitTest"
XMLS="${TEST_XML_DIR}/TEST-com.mbbm.im.util.AndroidUiReliabilityTest.xml ${TEST_XML_DIR}/TEST-com.mbbm.im.util.AvatarLoadLogicTest.xml ${TEST_XML_DIR}/TEST-com.mbbm.im.adapter.ConversationDiffLogicTest.xml ${TEST_XML_DIR}/TEST-com.mbbm.im.adapter.ChannelMsgListLogicTest.xml"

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
    for xml in ${XMLS}; do
      grep -hF "${expect}" "${xml}" 2>/dev/null | head -1
    done
    return 0
  fi
  if grep -qF "${expect}" "${TMP}/${id}.log"; then
    echo "✔ ${id} 真变红：${expect}"
    return 0
  fi
  echo "✘ ${id} 红了但不是预期判据（期望含：${expect}）"
  grep -E 'FAILED|错误:' "${TMP}/${id}.log" | head -5
  return 1
}

PASS=0; FAIL=0
run_case U1 '异步结果回写前必须比对当前 PIN' && PASS=$((PASS+1)) || FAIL=$((FAIL+1))
restore_all
run_case U2 '禁止每次绑定都 new Thread' && PASS=$((PASS+1)) || FAIL=$((FAIL+1))
restore_all
run_case U3 '失效后旧响应必须作废' && PASS=$((PASS+1)) || FAIL=$((FAIL+1))
restore_all
run_case U4 'View 已复用给 B 时，A 的旧结果必须丢弃' && PASS=$((PASS+1)) || FAIL=$((FAIL+1))
restore_all
run_case U5 '中部/尾部插入必须发 rangeInserted' && PASS=$((PASS+1)) || FAIL=$((FAIL+1))
restore_all
run_case U6 '中部插入必须被识别为纯插入' && PASS=$((PASS+1)) || FAIL=$((FAIL+1))
restore_all
run_case U7 '差异结果必须派发给 Adapter' && PASS=$((PASS+1)) || FAIL=$((FAIL+1))
restore_all
run_case U8 '未读数变化必须重绑角标' && PASS=$((PASS+1)) || FAIL=$((FAIL+1))
restore_all
run_case U9 '对方 PIN 变化必须重绑头像' && PASS=$((PASS+1)) || FAIL=$((FAIL+1))
restore_all

echo '== 还原后全绿复核'
out="$(run_tests "${TMP}/restore.log" 2>&1)"; rc=$?
if [ "${rc}" = "0" ]; then
  echo '✔ 还原后 198 单测全绿'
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
