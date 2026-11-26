#!/bin/bash
# 接收端 E2EE 解密判据变异自测：注入漏洞 → 判据按编号变红 → 还原 → 全绿
# 用法：bash mut_receive_decrypt.sh
set -u
cd "$(dirname "$0")" || exit 1

J=/opt/homebrew/opt/openjdk@17/bin/java
export JAVA_HOME=/opt/homebrew/opt/openjdk@17
export ANDROID_HOME=/Users/songtao/AndroidDev/sdk
export ANDROID_SDK_ROOT=/Users/songtao/AndroidDev/sdk
export PATH="$JAVA_HOME/bin:$PATH"

DB="app/src/main/java/com/mbbm/im/db/ChatStore.java"
BAK=$(mktemp)
cp "$DB" "$BAK"
ORIG_MD5=$(md5 -q "$DB")

restore() {
  # 禁 copy2：用 cp 覆盖后 utime 刷新，确保 Gradle 检测到内容变化重编
  cp "$BAK" "$DB"
  touch "$DB"
}
trap restore EXIT INT TERM

run_tests() {
  ./gradlew testDebugUnitTest --no-daemon --rerun-tasks > /tmp/mut_recv_gradle.log 2>&1
  RC=$?
  python3 - <<'PY'
import glob,xml.etree.ElementTree as ET
p='app/build/test-results/testDebugUnitTest/TEST-com.mbbm.im.crypto.FileReceiveDecryptTest.xml'
try:
    r=ET.parse(p).getroot()
    cases={c.get('name').split('_')[0]:(c.find('failure') is None and c.find('error') is None)
           for c in r.findall('testcase')}
    print('C1=%s C2=%s C3=%s C4=%s C5=%s C6=%s' % tuple(
        'P' if cases.get('C%d'%i,False) else 'F' for i in range(1,7)))
except Exception as e:
    print('XML解析失败:',e)
PY
  return ${RC}
}

echo "=== 基线：应 6/6 全绿 ==="
run_tests

echo ""
echo "=== 变异1：删除 insertMsg 的 enc_file 写入 → C6 必须变红 ==="
python3 - <<'PY'
p='app/src/main/java/com/mbbm/im/db/ChatStore.java'
s=open(p).read()
line='        cv.put("enc_file", m.encFile ? 1 : 0);\n'
assert s.count(line)==1, '变异锚点不唯一'
open(p,'w').write(s.replace(line,''))
print('已删除 enc_file 写入')
PY
run_tests
echo "还原 md5=$(md5 -q "$DB")（期望 ${ORIG_MD5}）"
restore

echo ""
echo "=== 变异2：onUpgrade 去掉 v9 分支 → C6 必须变红 ==="
python3 - <<'PY'
p='app/src/main/java/com/mbbm/im/db/ChatStore.java'
s=open(p).read()
block='''        if (o < 9) {
            // v1.39.0：E2EE 文件标记——接收端据此走「密文解密」展示路径
            db.execSQL("ALTER TABLE msgs ADD COLUMN enc_file INTEGER NOT NULL DEFAULT 0");
        }
'''
assert s.count(block)==1, '变异锚点2不唯一'
open(p,'w').write(s.replace(block,''))
print('已删除 v9 迁移分支')
PY
run_tests
echo "还原 md5=$(md5 -q "$DB")（期望 ${ORIG_MD5}）"
restore

echo ""
echo "=== 还原复核：md5 与基线一致 + 6/6 全绿 ==="
FINAL_MD5=$(md5 -q "$DB")
echo "md5=${FINAL_MD5} 基线=${ORIG_MD5}"
if [ "${FINAL_MD5}" != "${ORIG_MD5}" ]; then echo "[FAIL] 还原后 md5 不一致"; exit 1; fi
run_tests
echo "=== MUT_RECEIVE_SELFTEST=PASS ==="
