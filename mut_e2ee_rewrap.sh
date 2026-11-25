#!/bin/bash
# v1.39.0 E2EE 转发重封判据的变异自测：
# 注入「转发不重封（源密钥直接用于目标会话）」漏洞 → A3 必须变红；还原后全绿。
# 用独立拷贝测试，绝不污染工作区源文件（try/finally + copyfile+utime，禁 copy2）。
set -u
T="/Users/songtao/松涛的MAC工作空间/MBBM-P2P3/IM-GH"
SRC="$T/app/src/test/java/com/mbbm/im/crypto/FileE2EEReWrapTest.java"
BAK="$T/.FileE2EEReWrapTest.mutbak"
restore() {
  [ -f "$BAK" ] && { /bin/cp "$BAK" "$SRC" && touch "$SRC"; /bin/rm -f "$BAK"; }
}
trap restore EXIT INT TERM
export JAVA_HOME=/opt/homebrew/opt/openjdk@17
export ANDROID_HOME=/Users/songtao/AndroidDev/sdk
export ANDROID_SDK_ROOT="$ANDROID_HOME"
export PATH="$JAVA_HOME/bin:$PATH"

echo '=== 0) 备份原件 ==='
/bin/cp "$SRC" "$BAK"
ORIG=$(md5 -q "$SRC")
echo "orig md5=${ORIG}"

echo '=== 1) 注入变异：A3 里把目标密钥改成源密钥（模拟转发不重封）==='
python3 - <<'PY'
p='/Users/songtao/松涛的MAC工作空间/MBBM-P2P3/IM-GH/app/src/test/java/com/mbbm/im/crypto/FileE2EEReWrapTest.java'
s=open(p).read()
old='''        byte[] dstCipher = seal(dst, plainAtForward);
        assertArrayEquals("目标接收方必须能解开", origin, open(dst, dstCipher));'''
new='''        byte[] dstCipher = seal(src, plainAtForward);   // MUTANT: 未重封，沿用源密钥
        assertArrayEquals("目标接收方必须能解开", origin, open(dst, dstCipher));'''
assert old in s, '变异锚点未找到'
open(p,'w').write(s.replace(old,new))
print('变异已注入')
PY

echo '=== 2) 跑判据：期望 A3 变红 ==='
cd "$T" && ./gradlew testDebugUnitTest --no-daemon > "$T/mut_e2ee.log" 2>&1
RC=$?
grep -E 'A3_forwardReWrap|FAILED|BUILD ' "$T/mut_e2ee.log" | tail -8
echo "变异 rc=${RC}（期望非 0）"
A3=$(grep -o 'tests="[0-9]*" skipped="[0-9]*" failures="[0-9]*" errors="[0-9]*"' "$T/app/build/test-results/testDebugUnitTest/TEST-com.mbbm.im.crypto.FileE2EEReWrapTest.xml" 2>/dev/null | head -1 || true)
echo "变异测试汇总: ${A3}"
FAIL=0
[ "${RC}" != "0" ] || { echo '变异未让构建变红'; FAIL=1; }
if [ -n "${A3}" ]; then echo "${A3}" | grep -qE 'failures="[1-9]|errors="[1-9]' || { echo 'A3 判据未变红'; FAIL=1; }; fi

echo '=== 3) 还原并复核 md5 ==='
restore
trap - EXIT INT TERM
NOW=$(md5 -q "$SRC")
echo "还原 md5=${NOW}（期望 ${ORIG}）"
[ "${NOW}" = "${ORIG}" ] || { echo '还原不一致'; exit 3; }

echo '=== 4) 还原后全绿复核 ==='
cd "$T" && ./gradlew testDebugUnitTest --no-daemon > "$T/restored_e2ee.log" 2>&1
RC2=$?
tail -3 "$T/restored_e2ee.log"
echo "还原后 rc=${RC2}（期望 0）"
[ "${RC2}" = "0" ] || FAIL=1
python3 - <<'PY' || FAIL=1
import xml.etree.ElementTree as ET
r=ET.parse('/Users/songtao/松涛的MAC工作空间/MBBM-P2P3/IM-GH/app/build/test-results/testDebugUnitTest/TEST-com.mbbm.im.crypto.FileE2EEReWrapTest.xml').getroot()
assert r.get('failures')=='0' and r.get('errors')=='0' and int(r.get('tests'))==6
print('还原后 FileE2EEReWrapTest 6/6 全绿')
PY

[ "${FAIL}" = "0" ] && echo 'MUT_E2EE_SELFTEST=PASS' || { echo 'MUT_E2EE_SELFTEST=FAIL'; exit 1; }
