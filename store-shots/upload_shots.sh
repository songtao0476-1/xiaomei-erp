#!/usr/bin/env bash
# 上传脱敏后的 ERP 商店截图（覆盖 R2 shots/ 同名对象，公开 URL 不变）
# 用法: MBBM_STORE_ADMIN=<token> ./upload_shots.sh
set -euo pipefail
TOKEN="${MBBM_STORE_ADMIN:-0yFmqIm2xxSP28e9ZYR5vlbwadUkh96n}"
APP="$(python3 -c "import urllib.parse;print(urllib.parse.quote('小莓ERP系统'))")"
DIR="$(cd "$(dirname "$0")" && pwd)"
UA="Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/153.0.0.0 Safari/537.36"

for i in 0 1 2 3 4 5 6; do
  f="$DIR/小莓ERP系统__Android__${i}.jpg"
  echo "-- upload index=$i  $(basename "$f")  $(wc -c < "$f") B"
  curl -sS -m 60 -X POST \
    "https://dl.mbbm.asia/admin/upload-shot?app=${APP}&platform=Android&index=${i}" \
    -H "X-Admin-Token: ${TOKEN}" -H "Content-Type: image/jpeg" -A "$UA" \
    --data-binary "@$f"
  echo
  sleep 3   # 串行 + 间隔，规避边缘 WAF
done

echo "-- 复核清单截图条目"
curl -sS -m 30 -A "$UA" https://dl.mbbm.asia/apps.json \
  | python3 -c "
import sys, json
d = json.load(sys.stdin)
for a in d['apps']:
    if a['name'] == '小莓ERP系统':
        for s in a['screenshots']:
            print(s['index'], s['platform'], s['url'])
"
