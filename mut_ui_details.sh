#!/bin/bash
# v1.48.0 输入/消息交互细节判据变异自测：证明 D1~D6、I1~I3 不是摆设。
#   V1 撤回收敛去掉              → 必须红「撤回成功后本端气泡须立即收敛」
#   V2 撤回收敛不判成功           → 必须红「仅在服务端确认成功时才收敛」
#   V3 附件清理挪到成功回调       → 必须红「引用必须在发图之前清理」
#   V4 附件不快照引用             → 必须红「图片发送前须快照引用三元组」
#   V5 输入变化不刷新发送键       → 必须红「输入变化必须刷新发送键可用态」
#   V6 发送键退回静态圆背景       → 必须红「发送键背景须引用 bg_send」
#   V7 无障碍标注删除             → 必须红「缺 contentDescription」
#   V8 IME 退回 ACTION_SEND 字面量 → 必须红「发送键判定须走 InputPolicy」
#   V9 标题去掉单行省略           → 必须红「标题须单行省略」
#   V10 canSend 恒 true           → 必须红「null 不可发送」
# 方法论：注入 → 必须红 → 逐字节还原 → cmp 校验 + 全绿复核。
set -uo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
export JAVA_HOME=/Users/songtao/.workbuddy/binaries/jdk17/jdk-17.0.13+11/Contents/Home
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools
export PATH="${JAVA_HOME}/bin:${PATH}"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/mbbm-ui-details-mut-XXXXXX")"

ACT="${ROOT}/app/src/main/java/com/mbbm/im/activity/ChatActivity.java"
LOGIC="${ROOT}/app/src/main/java/com/mbbm/im/core/InputUiLogic.java"
LAYOUT="${ROOT}/app/src/main/res/layout/activity_chat.xml"
DRAW="${ROOT}/app/src/main/res/drawable/bg_send.xml"

FILES="act:${ACT} logic:${LOGIC} layout:${LAYOUT} draw:${DRAW}"
for pair in ${FILES}; do
  name="${pair%%:*}"; path="${pair#*:}"
  mkdir -p "${TMP}/snap"
  cp "${path}" "${TMP}/snap/${name}"
done

restore_all() {
  cp "${TMP}/snap/act" "${ACT}"
  cp "${TMP}/snap/logic" "${LOGIC}"
  cp "${TMP}/snap/layout" "${LAYOUT}"
  cp "${TMP}/snap/draw" "${DRAW}"
  touch "${ACT}" "${LOGIC}" "${LAYOUT}" "${DRAW}"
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
  'V1': ('app/src/main/java/com/mbbm/im/activity/ChatActivity.java',
         'if (Boolean.TRUE.equals(ok)) adapter.markRecalledLocal(m.id);',
         '/* MUT: no local collapse */'),
  'V2': ('app/src/main/java/com/mbbm/im/activity/ChatActivity.java',
         'if (Boolean.TRUE.equals(ok)) adapter.markRecalledLocal(m.id);',
         'if (true) adapter.markRecalledLocal(m.id);'),
  'V3': ('app/src/main/java/com/mbbm/im/activity/ChatActivity.java',
         '                clearReply();\n                repo.sendFile(key, b64, "image/jpeg", fname, rid, rsen, rtxt,\n                        new com.mbbm.im.api.MbbmClient.Callback<Message>() {\n                            @Override\n                            public void onResult(Message m) {\n                                scrollBottom();\n                            }',
         '                /* MUT: clear moved to onResult */\n                repo.sendFile(key, b64, "image/jpeg", fname, rid, rsen, rtxt,\n                        new com.mbbm.im.api.MbbmClient.Callback<Message>() {\n                            @Override\n                            public void onResult(Message m) {\n                                clearReply();\n                                scrollBottom();\n                            }'),
  'V4': ('app/src/main/java/com/mbbm/im/activity/ChatActivity.java',
         'final String rid = pendingReply != null ? pendingReply.id : null;\n                final String rsen = pendingReply != null ? (pendingReply.mine ? "我" : (pendingReply.from != null ? pendingReply.from : "对方")) : null;\n                final String rtxt = pendingReply != null ? (pendingReply.text != null ? pendingReply.text : "") : null;\n                clearReply();',
         'final String rid = null;\n                final String rsen = null;\n                final String rtxt = null;\n                clearReply();'),
  'V5': ('app/src/main/java/com/mbbm/im/activity/ChatActivity.java',
         'applySendEnabled(s);\n                // 小莓输入法',
         '/* MUT: no state refresh */\n                // 小莓输入法'),
  'V6': ('app/src/main/res/layout/activity_chat.xml',
         'android:layout_marginStart="6dp" android:background="@drawable/bg_send"\n                android:src="@drawable/ic_send"',
         'android:layout_marginStart="6dp" android:background="@drawable/bg_circle"\n                android:src="@drawable/ic_send"'),
  'V7': ('app/src/main/res/layout/activity_chat.xml',
         'android:src="@drawable/ic_back"\n                android:contentDescription="返回"',
         'android:src="@drawable/ic_back"\n                android:contentDescription="@null"'),
  'V8': ('app/src/main/java/com/mbbm/im/activity/ChatActivity.java',
         'com.mbbm.im.core.InputPolicy.isSendAction(actionId, 0)',
         'actionId == android.view.inputmethod.EditorInfo.IME_ACTION_SEND'),
  'V9': ('app/src/main/res/layout/activity_chat.xml',
         'android:textStyle="bold"\n                    android:maxLines="1" android:ellipsize="end"',
         'android:textStyle="bold"\n                    android:maxLines="3"'),
  'V10': ('app/src/main/java/com/mbbm/im/core/InputUiLogic.java',
          'if (s == null) return false;',
          'if (s == null) return true;'),
}
rel, old, new = MUTS[name]
p = os.path.join(root, rel)
s = open(p, encoding='utf-8').read()
assert s.count(old) == 1, ('MUT_APPLY_FAIL', name, rel, s.count(old))
open(p, 'w', encoding='utf-8').write(s.replace(old, new, 1))
print('MUT_APPLIED ' + name)
PY
}

# 关键：改外部资源（XML/drawable）时 gradle 增量会复用旧测试 XML，必须 --rerun-tasks 强制重跑。
run_tests() {
  local log="$1"
  (cd "${ROOT}" && ./gradlew testDebugUnitTest --offline --rerun-tasks > "${log}" 2>&1)
  return $?
}

XMLS="${ROOT}/app/build/test-results/testDebugUnitTest/TEST-com.mbbm.im.util.AndroidUiDetailTest.xml ${ROOT}/app/build/test-results/testDebugUnitTest/TEST-com.mbbm.im.core.InputUiLogicTest.xml"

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
    for xml in ${XMLS}; do grep -hF "${expect}" "${xml}" 2>/dev/null | head -1; done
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
run_case V1 '撤回成功后本端气泡须立即收敛' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V2 '仅在服务端确认成功时才收敛' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V3 '引用必须在发图之前清理' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V4 '图片发送前须快照引用三元组' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V5 '输入变化必须刷新发送键可用态' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V6 '发送键背景须引用 bg_send' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V7 '缺 contentDescription' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V8 '发送键判定须走 InputPolicy' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V9 '标题须单行省略' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all
run_case V10 'null 不可发送' && PASS=$((PASS+1)) || FAIL=$((FAIL+1)); restore_all

echo '== 还原后全绿复核'
out="$(run_tests "${TMP}/restore.log" 2>&1)"; rc=$?
if [ "${rc}" = "0" ]; then
  echo '✔ 还原后 231 单测全绿'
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
