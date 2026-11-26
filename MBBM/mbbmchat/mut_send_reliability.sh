#!/bin/bash
# v1.46.0 安卓发送可靠性判据变异自测：证明 S1~S9 不是摆设。
#   S1  幂等键退回毫秒时间戳       → 必须红「临时 id 必须使用 UUID 幂等键」
#   S2  阅后即焚不换算秒           → 必须红「burnAfter 必须换算成秒发给服务端」
#   S3  空响应当成功               → 必须红「空响应不能当作发送成功」
#   S4  自身回显不识别重复         → 必须红「自身回显已存在时不得重复 add」
#   S5  失败回退删除本地消息       → 必须红「发送失败必须保留本地消息并标记 FAILED」
#   S6  加密失败降级明文           → 必须红「E2EE 会话加密必须 fail-closed」
#   S7  重发换幂等键               → 必须红「重发必须复用原 tmpId 作为幂等键」
#   S8  单聊不传 clientId          → 必须红「单聊发送必须携带 clientId 幂等键」
#   S9  单聊 burnAfter 不换算      → 必须红「burnAfter 必须换算成秒发给服务端」（S2 同文案，双证据）
#   S10 回显双气泡不防             → 必须红「自身回显已存在时不得重复 add」
#   S11 失败移除气泡               → 必须红「发送失败不得移除气泡」
#   S12 阅后即焚不清零             → 必须红「阅后即焚时长必须在取用后清零」
#   S13 销毁不解绑监听             → 必须红「Activity 销毁必须解绑聊天监听」
# 方法论：注入 → 必须红 → 逐字节还原 → cmp 校验 + 全绿复核。
set -uo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
export JAVA_HOME=/Users/songtao/.workbuddy/binaries/jdk17/jdk-17.0.13+11/Contents/Home
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools
export PATH="${JAVA_HOME}/bin:${PATH}"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/mbbm-android-send-mut-XXXXXX")"

LOGIC="${ROOT}/app/src/main/java/com/mbbm/im/util/SendReliabilityLogic.java"
REPO="${ROOT}/app/src/main/java/com/mbbm/im/repository/ChatRepository.java"
API="${ROOT}/app/src/main/java/com/mbbm/im/api/MbbmClient.java"
ADAPTER="${ROOT}/app/src/main/java/com/mbbm/im/adapter/MessageAdapter.java"
ACT="${ROOT}/app/src/main/java/com/mbbm/im/activity/ChatActivity.java"

FILES="logic:${LOGIC} repo:${REPO} api:${API} adapter:${ADAPTER} act:${ACT}"
for pair in ${FILES}; do
  name="${pair%%:*}"; path="${pair#*:}"
  mkdir -p "${TMP}/snap"
  cp "${path}" "${TMP}/snap/${name}"
done

restore_all() {
  cp "${TMP}/snap/logic" "${LOGIC}"
  cp "${TMP}/snap/repo" "${REPO}"
  cp "${TMP}/snap/api" "${API}"
  cp "${TMP}/snap/adapter" "${ADAPTER}"
  cp "${TMP}/snap/act" "${ACT}"
  touch "${LOGIC}" "${REPO}" "${API}" "${ADAPTER}" "${ACT}"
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
# (相对路径, 原文, 变异文, 是否只替换第一处)
MUTS = {
  'S1': ('app/src/main/java/com/mbbm/im/util/SendReliabilityLogic.java',
         'UUID.randomUUID().toString().replace("-", "")', 'String.valueOf(System.currentTimeMillis())', False),
  'S2': ('app/src/main/java/com/mbbm/im/util/SendReliabilityLogic.java',
         'return Math.max(1L, ttlMs / 1000L);', 'return ttlMs;', False),
  'S3': ('app/src/main/java/com/mbbm/im/util/SendReliabilityLogic.java',
         'return m != null && m.id != null && !m.id.isEmpty();', 'return true;', False),
  'S4': ('app/src/main/java/com/mbbm/im/util/SendReliabilityLogic.java',
         'if (x != null && x.id != null && !x.id.equals(oldId) && x.id.equals(m.id)) return true;',
         'if (false) return true;', False),
  'S5': ('app/src/main/java/com/mbbm/im/repository/ChatRepository.java',
         '// v1.46.0：失败不再删本地消息——否则输入框已清空、气泡被移除，用户彻底丢消息。\n                store.markStatus(tmpId, Message.STATUS_FAILED);',
         '// MUT: 退回删除本地消息\n                store.deleteMsg(tmpId);', False),
  'S6': ('app/src/main/java/com/mbbm/im/repository/ChatRepository.java',
         'payload = E2EE.aesEncrypt(ck, text);', 'payload = text; // MUT: 明文降级', False),
  'S7': ('app/src/main/java/com/mbbm/im/repository/ChatRepository.java',
         'tmp.atList, tmpId, cb)', 'tmp.atList, null, cb)', False),
  'S8': ('app/src/main/java/com/mbbm/im/api/MbbmClient.java',
         'if (clientId != null && !clientId.isEmpty()) b.put("clientId", clientId);',
         '/* MUT: no clientId */', True),
  'S9': ('app/src/main/java/com/mbbm/im/api/MbbmClient.java',
         'SendReliabilityLogic.toServerBurnSeconds(burnAfter)', 'burnAfter /* MUT */', True),
  'S10': ('app/src/main/java/com/mbbm/im/adapter/MessageAdapter.java',
          'if (com.mbbm.im.util.SendReliabilityLogic.alreadyHasReal(fullMessages, oldId, m))',
          'if (false) // MUT', False),
  'S11': ('app/src/main/java/com/mbbm/im/activity/ChatActivity.java',
          'adapter.markStatusLocal(id, Message.STATUS_FAILED);', 'adapter.removeById(id); // MUT', False),
  'S12': ('app/src/main/java/com/mbbm/im/repository/ChatRepository.java',
          'final long ttl = pendingTtl;\n        pendingTtl = 0;',
          'final long ttl = pendingTtl;\n        /* MUT: no reset */', False),
  'S13': ('app/src/main/java/com/mbbm/im/activity/ChatActivity.java',
          'if (repo != null) repo.closeChat();', '/* MUT: no unbind */', False),
}
rel, old, new, first_only = MUTS[name]
p = os.path.join(root, rel)
s = open(p, encoding='utf-8').read()
n = s.count(old)
assert (n >= 1 if first_only else n == 1), ('MUT_APPLY_FAIL', name, rel, n)
# 变异标记写在独立注释行，避免跨行 if 条件行尾注释吞掉闭合括号
if new.endswith(' // MUT'):
    indent = old[:len(old) - len(old.lstrip())]
    new = '/* MUT: disable */\n' + indent + new.replace(' // MUT', '')
open(p, 'w', encoding='utf-8').write(s.replace(old, new, 1) if first_only else s.replace(old, new))
print('MUT_APPLIED ' + name)
PY
}

run_tests() {
  local log="$1"
  (cd "${ROOT}" && ./gradlew testDebugUnitTest --offline > "${log}" 2>&1)
  return $?
}

TEST_XML_DIR="${ROOT}/app/build/test-results/testDebugUnitTest"
XMLS="${TEST_XML_DIR}/TEST-com.mbbm.im.util.SendReliabilityLogicTest.xml ${TEST_XML_DIR}/TEST-com.mbbm.im.util.SendReliabilityUiTest.xml"

run_case() {
  local id="$1" expect="$2" out rc found
  apply_mut "${id}" || { echo "✘ ${id} 注入失败"; return 1; }
  out="$(run_tests "${TMP}/${id}.log" 2>&1)"; rc=$?
  if [ "${rc}" = "0" ]; then
    echo "✘ ${id} 判据仍全绿（应红：${expect}）"
    return 1
  fi
  found=0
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
run_case S1 '临时 id 必须使用 UUID 幂等键' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case S2 'burnAfter 必须换算成秒发给服务端' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case S3 '空响应不能当作发送成功' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case S4 '自身回显已存在时不得重复 add' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case S5 '发送失败必须保留本地消息并标记 FAILED' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case S6 'E2EE 会话加密必须 fail-closed' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case S7 '重发必须复用原 tmpId 作为幂等键' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case S8 '单聊发送必须携带 clientId 幂等键' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case S9 'burnAfter 必须换算成秒发给服务端' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case S10 '自身回显已存在时不得重复 add' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case S11 '发送失败不得移除气泡' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case S12 '阅后即焚时长必须在取用后清零' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case S13 'Activity 销毁必须解绑聊天监听' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all

echo '== 还原后全绿复核'
run_tests "${TMP}/restore.log"; rc=$?
if [ "${rc}" = "0" ]; then
  echo '✔ 还原后 207 单测全绿'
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
