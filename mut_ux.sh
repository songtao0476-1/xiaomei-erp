#!/bin/bash
# v1.41.0 体验优化变异自测：验证 U1~U5 判据真能抓到缺陷。
# 红线：try/finally 还原、cp+touch 禁 copy2、SIGTERM/SIGINT 兜底、按编号匹配、可选参数 ${4:-}。
set -u
ROOT="$(cd "$(dirname "$0")" && pwd)"
export JAVA_HOME=/opt/homebrew/opt/openjdk@17
export PATH="${JAVA_HOME}/bin:${PATH}"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/mbbm-ux-mut-XXXXXX")"

LOGIC="${ROOT}/app/src/main/java/com/mbbm/im/util/UxLogic.java"
ADAPTER="${ROOT}/app/src/main/java/com/mbbm/im/adapter/MessageAdapter.java"
VIEWER="${ROOT}/app/src/main/java/com/mbbm/im/activity/ImageViewerActivity.java"
ACT="${ROOT}/app/src/main/java/com/mbbm/im/activity/ChatActivity.java"
REPO="${ROOT}/app/src/main/java/com/mbbm/im/repository/ChatRepository.java"

mkdir -p "${TMP}/snap"
cp "${LOGIC}" "${TMP}/snap/logic"
cp "${ADAPTER}" "${TMP}/snap/adapter"
cp "${VIEWER}" "${TMP}/snap/viewer"
cp "${ACT}" "${TMP}/snap/act"
cp "${REPO}" "${TMP}/snap/repo"

restore_all() {
    cp "${TMP}/snap/logic" "${LOGIC}"; touch "${LOGIC}"
    cp "${TMP}/snap/adapter" "${ADAPTER}"; touch "${ADAPTER}"
    cp "${TMP}/snap/viewer" "${VIEWER}"; touch "${VIEWER}"
    cp "${TMP}/snap/act" "${ACT}"; touch "${ACT}"
    cp "${TMP}/snap/repo" "${REPO}"; touch "${REPO}"
}
CLEANED=0
cleanup() {
    if [ "${CLEANED}" -eq 0 ]; then
        CLEANED=1
        restore_all
        rm -rf "${TMP}"
    fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

py_replace() {
    python3 - "$1" "$2" "$3" "${4:-}" <<'PY'
import sys
p, old, new, sig = sys.argv[1:5]
s = open(p, encoding='utf-8').read()
if sig:
    i = s.index(sig)
    b = s.index('{', i)
    depth = 0
    e = -1
    for j in range(b, len(s)):
        if s[j] == '{':
            depth += 1
        elif s[j] == '}':
            depth -= 1
            if depth == 0:
                e = j + 1
                break
    seg = s[b:e]
    assert seg.count(old) == 1, ('method', sig, old, seg.count(old))
    s = s[:b] + seg.replace(old, new) + s[e:]
else:
    assert s.count(old) == 1, ('file', old, s.count(old))
    s = s.replace(old, new)
open(p, 'w', encoding='utf-8').write(s)
PY
}

run_case() {
    code="$1"
    (cd "${ROOT}" && ./gradlew testDebugUnitTest --offline --rerun-tasks \
        --tests "com.mbbm.im.util.UxImprovementTest.${code}*" > "${TMP}/u_${code}.log" 2>&1)
}

FAILED=0
expect_red() {
    name="$1"; code="$2"
    if grep -q 'error:' "${TMP}/u_${code}.log"; then
        echo "[INVALID] ${name}: 编译失败不算判据变红"; FAILED=1; return
    fi
    if grep -q 'UxImprovementTest > ' "${TMP}/u_${code}.log" && grep -q 'FAILED' "${TMP}/u_${code}.log"; then
        echo "[PASS] ${name}: ${code} 精确变红"
    else
        echo "[FAIL] ${name}: ${code} 未变红（或门禁自身崩溃）"; FAILED=1
    fi
}
expect_green() {
    code="$1"
    if run_case "${code}"; then
        echo "[PASS] 还原后 ${code} 绿"
    else
        echo "[FAIL] 还原后 ${code} 未恢复绿"; FAILED=1
    fi
}

# M1：文件名消毒失效（脏字符直达下载文件名）
restore_all
py_replace "${LOGIC}" 's = s.replaceAll("[\\\\/:*?\"<>|]", "_").trim();' 's = s.trim();' || exit 1
run_case U1; expect_red M1 U1

# M2：多图下标不夹逼（越界页会崩）
restore_all
py_replace "${LOGIC}" 'return Math.max(0, Math.min(index, length - 1));' 'return index;' || exit 1
run_case U2; expect_red M2 U2

# M3：E2EE 多图逐页判定失效（全部当普通图）
restore_all
py_replace "${LOGIC}" '            return (v == null) ? "" : v;' '            return "";' || exit 1
run_case U3; expect_red M3 U3

# M4：一般文件点击没接上（回到点不动）
restore_all
py_replace "${ADAPTER}" 'if (fileOpen != null) fileOpen.onFileOpen(m);' 'if (fileOpen != null) { /* mutated */ }' || exit 1
run_case U4; expect_red M4 U4

# M5：E2EE 图片保存退回磁盘缓存路径（必然失败）
restore_all
py_replace "${VIEWER}" 'byte[] plain = repo.openFileBytesById(encId);' 'byte[] plain = new byte[0];' 'private void saveCurrent()' || exit 1
run_case U4; expect_red M5 U4

restore_all
for pair in "logic:${LOGIC}" "adapter:${ADAPTER}" "viewer:${VIEWER}" "act:${ACT}" "repo:${REPO}"; do
    n="${pair%%:*}"; p="${pair#*:}"
    if cmp -s "${TMP}/snap/${n}" "${p}"; then
        echo "[PASS] 还原一致 ${n} $(md5 -q "${p}")"
    else
        echo "[FAIL] 还原不一致 ${n}"; FAILED=1
    fi
done
expect_green U1
expect_green U2
expect_green U3
expect_green U4
expect_green U5

if [ "${FAILED}" -eq 0 ]; then
    echo 'MUT_UX_SELFTEST=PASS (5/5)'
else
    echo 'MUT_UX_SELFTEST=FAIL'
fi
exit "${FAILED}"
