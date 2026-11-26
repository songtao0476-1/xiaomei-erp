#!/bin/bash
# v1.47.0 安卓定时发送 E2EE 判据变异自测：证明 E1~E12 不是摆设。
#   V1  密封失败降级明文           → 必须红「E2EE 会话密封失败必须抛异常」
#   V2  密文形态识别放宽           → 必须红「必须有密文形态识别供列表脱敏」
#   V3  排期前不密封               → 必须红「排期前必须复用会话密钥密封」
#   V4  排期仍发明文               → 必须红「必须发送密封后的文本」
#   V5  不透传 enc                 → 必须红「必须把 enc 标志透传给 worker」
#   V6  不取用焚毁时长             → 必须红「排期必须取用阅后即焚时长」
#   V7  焚毁时长不换算秒           → 必须红「焚毁时长必须换算成秒」
#   V8  排期请求不带 enc           → 必须红「排期请求必须携带 enc」
#   V9  排期请求不带 burnAfter     → 必须红「排期请求必须携带按秒计的 burnAfter」
#   V10 仓库密封退回明文           → 必须红「E2EE 会话必须用会话密钥加密」
#   V11 待发送列表显示密文串       → 必须红「待发送列表不得把密文串糊给用户」
#   V12 排期模型不解析 enc         → 必须红「排期模型必须兼容 enc 字段」
#   V13 焚毁时长取用后不清零       → 必须红「焚毁时长取用后必须清零」
# 方法论：注入 → 必须红 → 逐字节还原 → cmp 校验 + 全绿复核。
set -uo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
export JAVA_HOME=/Users/songtao/.workbuddy/binaries/jdk17/jdk-17.0.13+11/Contents/Home
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools
export PATH="${JAVA_HOME}/bin:${PATH}"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/mbbm-android-schedule-mut-XXXXXX")"

LOGIC="${ROOT}/app/src/main/java/com/mbbm/im/util/ScheduleE2EELogic.java"
REPO="${ROOT}/app/src/main/java/com/mbbm/im/repository/ChatRepository.java"
API="${ROOT}/app/src/main/java/com/mbbm/im/net/ApiClient.java"
ACT="${ROOT}/app/src/main/java/com/mbbm/im/activity/ChatActivity.java"
OUTBOX="${ROOT}/app/src/main/java/com/mbbm/im/activity/ScheduledActivity.java"
MODEL="${ROOT}/app/src/main/java/com/mbbm/im/model/ScheduledMessage.java"

FILES="logic:${LOGIC} repo:${REPO} api:${API} act:${ACT} outbox:${OUTBOX} model:${MODEL}"
for pair in ${FILES}; do
  name="${pair%%:*}"; path="${pair#*:}"
  mkdir -p "${TMP}/snap"
  cp "${path}" "${TMP}/snap/${name}"
done

restore_all() {
  cp "${TMP}/snap/logic" "${LOGIC}"
  cp "${TMP}/snap/repo" "${REPO}"
  cp "${TMP}/snap/api" "${API}"
  cp "${TMP}/snap/act" "${ACT}"
  cp "${TMP}/snap/outbox" "${OUTBOX}"
  cp "${TMP}/snap/model" "${MODEL}"
  touch "${LOGIC}" "${REPO}" "${API}" "${ACT}" "${OUTBOX}" "${MODEL}"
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
  'V1': ('app/src/main/java/com/mbbm/im/util/ScheduleE2EELogic.java',
         'throw new IllegalStateException("E2EE 会话加密失败，已取消定时发送（禁止明文落库）");',
         'return new Sealed(plain, false);', False),
  'V2': ('app/src/main/java/com/mbbm/im/util/ScheduleE2EELogic.java',
         "if (dot != 16 || s.lastIndexOf('.') != dot) return false;",
         "if (dot != 15 || s.lastIndexOf('.') != dot) return false;", False),
  'V3': ('app/src/main/java/com/mbbm/im/activity/ChatActivity.java',
         'com.mbbm.im.util.ScheduleE2EELogic.Sealed sealed = repo.sealForSchedule(chatKey, text);',
         'com.mbbm.im.util.ScheduleE2EELogic.Sealed sealed = com.mbbm.im.util.ScheduleE2EELogic.seal(text, null, false);', False),
  'V4': ('app/src/main/java/com/mbbm/im/activity/ChatActivity.java',
         'sealed.text, sendAt, group ? peer : "", group,',
         'text, sendAt, group ? peer : "", group,', False),
  'V5': ('app/src/main/java/com/mbbm/im/activity/ChatActivity.java',
         'sealed.enc, com.mbbm.im.util.SendReliabilityLogic.toServerBurnSeconds(burnMs));',
         'false, com.mbbm.im.util.SendReliabilityLogic.toServerBurnSeconds(burnMs));', False),
  'V6': ('app/src/main/java/com/mbbm/im/activity/ChatActivity.java',
         'final long burnMs = repo.consumeBurnTtl();',
         'final long burnMs = 0;', False),
  'V7': ('app/src/main/java/com/mbbm/im/activity/ChatActivity.java',
         'com.mbbm.im.util.SendReliabilityLogic.toServerBurnSeconds(burnMs));',
         'burnMs);', False),
  'V8': ('app/src/main/java/com/mbbm/im/net/ApiClient.java',
         'if (enc) b.put("enc", true);',
         '/* MUT: no enc */', False),
  'V9': ('app/src/main/java/com/mbbm/im/net/ApiClient.java',
         'if (burnAfterSeconds > 0) b.put("burnAfter", burnAfterSeconds);',
         '/* MUT: no burnAfter */', False),
  'V10': ('app/src/main/java/com/mbbm/im/repository/ChatRepository.java',
          'String cipher = E2EE.aesEncrypt(ck, plain);',
          'String cipher = plain;', False),
  'V11': ('app/src/main/java/com/mbbm/im/activity/ScheduledActivity.java',
          'com.mbbm.im.util.ScheduleE2EELogic.displayText(m.text)',
          'm.text', False),
  'V12': ('app/src/main/java/com/mbbm/im/model/ScheduledMessage.java',
          'm.enc = o.optBoolean("enc", false);',
          '/* MUT: no enc parse */', False),
  'V13': ('app/src/main/java/com/mbbm/im/repository/ChatRepository.java',
          'public long consumeBurnTtl() {\n        long ttl = pendingTtl;\n        pendingTtl = 0;\n        return ttl;\n    }',
          'public long consumeBurnTtl() {\n        long ttl = pendingTtl;\n        /* MUT: no reset */\n        return ttl;\n    }', False),
}
rel, old, new, first_only = MUTS[name]
p = os.path.join(root, rel)
s = open(p, encoding='utf-8').read()
n = s.count(old)
assert (n >= 1 if first_only else n == 1), ('MUT_APPLY_FAIL', name, rel, n)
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
XMLS="${TEST_XML_DIR}/TEST-com.mbbm.im.util.ScheduleE2EELogicTest.xml ${TEST_XML_DIR}/TEST-com.mbbm.im.util.ScheduleE2EEUiTest.xml"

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
run_case V1 'E2EE 会话密封失败必须抛异常' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V2 '必须有密文形态识别供列表脱敏' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V3 '排期前必须复用会话密钥密封' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V4 '必须发送密封后的文本' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V5 '必须把 enc 标志透传给 worker' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V6 '排期必须取用阅后即焚时长' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V7 '焚毁时长必须换算成秒' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V8 '排期请求必须携带 enc' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V9 '排期请求必须携带按秒计的 burnAfter' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V10 'E2EE 会话必须用会话密钥加密' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V11 '待发送列表不得把密文串糊给用户' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V12 '排期模型必须兼容 enc 字段' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V13 '焚毁时长取用后必须清零' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all

echo '== 还原后全绿复核'
run_tests "${TMP}/restore.log"; rc=$?
if [ "${rc}" = "0" ]; then
  echo '✔ 还原后 219 单测全绿'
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
