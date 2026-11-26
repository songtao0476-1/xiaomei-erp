#!/bin/bash
# v1.40.0 变异自测：验证语音 E2EE 判据真能抓到缺陷，而不是「绿着但错」。
# 红线：try/finally 还原、禁 copy2（cp + touch 刷新 mtime）、按编号匹配判据、
#       SIGTERM/SIGINT 兜底还原、不用 git -A/-u。
set -u
ROOT="$(cd "$(dirname "$0")" && pwd)"
export JAVA_HOME=/opt/homebrew/opt/openjdk@17
export PATH="${JAVA_HOME}/bin:${PATH}"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/mbbm-voice-mut-XXXXXX")"

REPO="${ROOT}/app/src/main/java/com/mbbm/im/repository/ChatRepository.java"
ADAPTER="${ROOT}/app/src/main/java/com/mbbm/im/adapter/MessageAdapter.java"
WIRE="${ROOT}/app/src/main/java/com/mbbm/im/crypto/E2EEWire.java"
STORE="${ROOT}/app/src/main/java/com/mbbm/im/db/ChatStore.java"

mkdir -p "${TMP}/snap"
cp "${REPO}" "${TMP}/snap/repo"
cp "${ADAPTER}" "${TMP}/snap/adapter"
cp "${WIRE}" "${TMP}/snap/wire"
cp "${STORE}" "${TMP}/snap/store"

restore_all() {
    cp "${TMP}/snap/repo" "${REPO}"; touch "${REPO}"
    cp "${TMP}/snap/adapter" "${ADAPTER}"; touch "${ADAPTER}"
    cp "${TMP}/snap/wire" "${WIRE}"; touch "${WIRE}"
    cp "${TMP}/snap/store" "${STORE}"; touch "${STORE}"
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

# 精确替换：可限定在某个方法体内，要求 old 恰好出现 1 次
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

java_case() {
    code="$1"
    (cd "${ROOT}" && ./gradlew testDebugUnitTest --offline --rerun-tasks \
        --tests "com.mbbm.im.crypto.VoiceE2EETest.${code}*" > "${TMP}/j_${code}.log" 2>&1)
}

db_case() {
    code="$1"
    (cd "${ROOT}" && python3 tools/verify_db_migration.py > "${TMP}/d_${code}.log" 2>&1)
}

FAILED=0
expect_red_java() {
    name="$1"; code="$2"
    if grep -q 'error:' "${TMP}/j_${code}.log"; then
        echo "[INVALID] ${name}: 编译失败不算判据变红"; FAILED=1; return
    fi
    if grep -q 'VoiceE2EETest > ' "${TMP}/j_${code}.log" && grep -q 'FAILED' "${TMP}/j_${code}.log"; then
        echo "[PASS] ${name}: ${code} 精确变红"
    else
        echo "[FAIL] ${name}: ${code} 未变红（或门禁自身崩溃）"; FAILED=1
    fi
}
expect_green_java() {
    code="$1"
    if java_case "${code}"; then
        echo "[PASS] 还原后 ${code} 绿"
    else
        echo "[FAIL] 还原后 ${code} 未恢复绿"; FAILED=1
    fi
}
expect_red_db() {
    name="$1"; code="$2"
    if grep -q "\[FAIL\] ${code}" "${TMP}/d_${code}.log"; then
        echo "[PASS] ${name}: ${code} 精确变红"
    else
        echo "[FAIL] ${name}: ${code} 未变红"; FAILED=1
    fi
}

# M1：sendVoice 不再封包语音字节（回到假加密）
restore_all
py_replace "${REPO}" 'E2EE.fileSealBytes(ck, plain)' 'plain' 'public void sendVoice(' || exit 1
java_case V6; expect_red_java M1 V6

# M2：sendVoice 不写回 encFile 标记（接收端会走明文路径）
restore_all
py_replace "${REPO}" 'real.encFile = encFile;' '' 'public void sendVoice(' || exit 1
java_case V6; expect_red_java M2 V6

# M3：接收端语音不接字节播放（回到按 URL 播密文）
restore_all
py_replace "${ADAPTER}" 'VoicePlayer.toggleBytes(vh.itemView.getContext(), id, plain)' '' 'private void bindVoice(' || exit 1
java_case V7; expect_red_java M3 V7

# M4：解包时 CT 偏移错（模拟器取错字节，往返必失败）
restore_all
py_replace "${WIRE}" 'System.arraycopy(packed, IV_LEN, ct, 0, ct.length);' \
    'System.arraycopy(packed, 0, ct, 0, ct.length);' 'public static byte[] open(' || exit 1
java_case V1; expect_red_java M4 V1

# M5：onUpgrade 不调用 ensureColumns（老库 gid 缺失回归）
restore_all
py_replace "${STORE}" '        ensureColumns(db);' '' 'public void onUpgrade(' || exit 1
db_case D5; expect_red_db M5 D5

# M6：兜底列定义漏掉 gid（v1 老库升级仍缺列）
restore_all
py_replace "${STORE}" "                \"gid TEXT NOT NULL DEFAULT ''\"" '' || exit 1
db_case D3; expect_red_db M6 D3

# 还原复核：md5 必须与基线逐字节一致 + 判据全绿
restore_all
for pair in "repo:${REPO}" "adapter:${ADAPTER}" "wire:${WIRE}" "store:${STORE}"; do
    n="${pair%%:*}"; p="${pair#*:}"
    if cmp -s "${TMP}/snap/${n}" "${p}"; then
        echo "[PASS] 还原一致 ${n} $(md5 -q "${p}")"
    else
        echo "[FAIL] 还原不一致 ${n}"; FAILED=1
    fi
done
expect_green_java V6
expect_green_java V7
expect_green_java V1
db_case ALL
if grep -q 'DB_MIGRATION_SELFTEST=PASS' "${TMP}/d_ALL.log"; then
    echo '[PASS] 还原后 DB 迁移判据全绿'
else
    echo '[FAIL] 还原后 DB 迁移判据未全绿'; FAILED=1
fi

if [ "${FAILED}" -eq 0 ]; then
    echo 'MUT_VOICE_SELFTEST=PASS (6/6)'
else
    echo 'MUT_VOICE_SELFTEST=FAIL'
fi
exit "${FAILED}"
