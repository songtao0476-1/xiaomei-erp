#!/bin/bash
# v1.43.0 安卓实时同步 / UI / WS 判据变异自测：证明 R1~R7、W1~W5 不是摆设。
#   V1 退避退回固定 2.5s            → 必须红「SSE 退避必须委托同一份实现」
#   V2 读超时改回 0（静默掉线不重连） → 必须红「SSE 读超时不能为 0」
#   V3 消息处理回到主线程            → 必须红「消息处理必须离开主线程」
#   V4 品牌色退回旧红                → 必须红「品牌主色必须与桌面设计卡一致」
#   V5 WS URL 不换 wss              → 必须红「https 基址必须换成 wss」
#   V6 抹掉 WS 回退 SSE              → 必须红「WS 握手失败必须回退 SSE」
#   V7 握手失败误当运行中断线        → 必须红「握手从未 open 必须回退 SSE」
# 方法论：注入 → 必须红 → 逐字节还原 → cmp 校验 + 全绿复核。
set -uo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
export JAVA_HOME=/Users/songtao/.workbuddy/binaries/jdk17/jdk-17.0.13+11/Contents/Home
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools
export PATH="${JAVA_HOME}/bin:${PATH}"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/mbbm-android-mut-XXXXXX")"

SSE="${ROOT}/app/src/main/java/com/mbbm/im/net/SseClient.java"
REPO="${ROOT}/app/src/main/java/com/mbbm/im/repository/ChatRepository.java"
COLORS="${ROOT}/app/src/main/res/values/colors.xml"
WSLOGIC="${ROOT}/app/src/main/java/com/mbbm/im/util/WsTransportLogic.java"
WSCLIENT="${ROOT}/app/src/main/java/com/mbbm/im/net/WsClient.java"

for pair in "sse:${SSE}" "repo:${REPO}" "colors:${COLORS}" "wslogic:${WSLOGIC}" "wsclient:${WSCLIENT}"; do
  name="${pair%%:*}"; path="${pair#*:}"
  mkdir -p "${TMP}/snap"
  cp "${path}" "${TMP}/snap/${name}"
done

restore_all() {
  cp "${TMP}/snap/sse" "${SSE}"; touch "${SSE}"
  cp "${TMP}/snap/repo" "${REPO}"; touch "${REPO}"
  cp "${TMP}/snap/colors" "${COLORS}"; touch "${COLORS}"
  cp "${TMP}/snap/wslogic" "${WSLOGIC}"; touch "${WSLOGIC}"
  cp "${TMP}/snap/wsclient" "${WSCLIENT}"; touch "${WSCLIENT}"
}
CLEANED=0
cleanup() {
  if [ "${CLEANED}" -eq 0 ]; then
    CLEANED=1
    restore_all
    for pair in "sse:${SSE}" "repo:${REPO}" "colors:${COLORS}" "wslogic:${WSLOGIC}" "wsclient:${WSCLIENT}"; do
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
  'V1': ('app/src/main/java/com/mbbm/im/net/SseClient.java',
         'Thread.sleep(RealtimeLogic.nextBackoffMs(attempts - 1));',
         'Thread.sleep(2500L);'),
  'V2': ('app/src/main/java/com/mbbm/im/net/SseClient.java',
         'c.setReadTimeout(RealtimeLogic.READ_TIMEOUT_MS);',
         'c.setReadTimeout(0);'),
  'V3': ('app/src/main/java/com/mbbm/im/repository/ChatRepository.java',
         'realtimeIncoming.execute(() -> handleIncoming(data));',
         'handleIncoming(data);'),
  'V4': ('app/src/main/res/values/colors.xml',
         '<color name="accent_red">#C8102E</color>',
         '<color name="accent_red">#E53935</color>'),
  'V5': ('app/src/main/java/com/mbbm/im/util/WsTransportLogic.java',
         'String scheme = base.startsWith("https://") ? "wss://" : "ws://";',
         'String scheme = base.startsWith("https://") ? "https://" : "http://";'),
  'V6': ('app/src/main/java/com/mbbm/im/repository/ChatRepository.java',
         '@Override public void onFallback() { startSse(tk); }',
         '@Override public void onFallback() { /* no fallback */ }'),
  'V7': ('app/src/main/java/com/mbbm/im/net/WsClient.java',
         'if (WsTransportLogic.shouldFallbackToSse(everOpened)) {',
         'if (false) {'),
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

run_case() {
  local id="$1" expect="$2" out rc
  apply_mut "${id}" || { echo "✘ ${id} 注入失败"; return 1; }
  out="$(run_tests "${TMP}/${id}.log" 2>&1)"; rc=$?
  if [ "${rc}" = "0" ]; then
    echo "✘ ${id} 判据仍全绿（应红：${expect}）"
    return 1
  elif grep -qF "${expect}" "${TMP}/${id}.log" || \
       grep -qF "${expect}" "${ROOT}/app/build/test-results/testDebugUnitTest/TEST-com.mbbm.im.util.AndroidRealtimeUiTest.xml" 2>/dev/null || \
       grep -qF "${expect}" "${ROOT}/app/build/test-results/testDebugUnitTest/TEST-com.mbbm.im.util.WsTransportLogicTest.xml" 2>/dev/null; then
    echo "✔ ${id} 真变红：${expect}"
    grep -hF "${expect}" "${ROOT}/app/build/test-results/testDebugUnitTest/TEST-com.mbbm.im.util.AndroidRealtimeUiTest.xml" \
       "${ROOT}/app/build/test-results/testDebugUnitTest/TEST-com.mbbm.im.util.WsTransportLogicTest.xml" 2>/dev/null | head -2
    return 0
  else
    echo "✘ ${id} 红了但不是预期判据（期望含：${expect}）"
    grep -E 'FAILED|错误:' "${TMP}/${id}.log" | head -5
    return 1
  fi
}

PASS=0; FAIL=0
run_case V1 'SSE 退避必须委托同一份实现' && PASS=$((PASS+1)) || FAIL=$((FAIL+1))
restore_all
run_case V2 'SSE 读超时不能为 0' && PASS=$((PASS+1)) || FAIL=$((FAIL+1))
restore_all
run_case V3 '消息处理必须离开主线程' && PASS=$((PASS+1)) || FAIL=$((FAIL+1))
restore_all
run_case V4 '品牌主色必须与桌面设计卡一致' && PASS=$((PASS+1)) || FAIL=$((FAIL+1))
restore_all
run_case V5 'https 基址必须换成 wss' && PASS=$((PASS+1)) || FAIL=$((FAIL+1))
restore_all
run_case V6 'WS 握手失败必须回退 SSE' && PASS=$((PASS+1)) || FAIL=$((FAIL+1))
restore_all
run_case V7 '握手从未 open 必须回退 SSE' && PASS=$((PASS+1)) || FAIL=$((FAIL+1))
restore_all

echo '== 还原后全绿复核'
out="$(run_tests "${TMP}/restore.log" 2>&1)"; rc=$?
if [ "${rc}" = "0" ]; then
  echo '✔ 还原后 182 单测全绿'
  PASS=$((PASS+1))
else
  echo "✘ 还原后仍红（rc=${rc}）"
  tail -12 "${TMP}/restore.log"
  FAIL=$((FAIL+1))
fi

for pair in "sse:${SSE}" "repo:${REPO}" "colors:${COLORS}" "wslogic:${WSLOGIC}" "wsclient:${WSCLIENT}"; do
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
