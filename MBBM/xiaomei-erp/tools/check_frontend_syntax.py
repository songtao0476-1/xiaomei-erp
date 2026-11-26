# -*- coding: utf-8 -*-
"""前端语法自检：抽取 web/index.html 内联 <script> 块逐个 node --check。
用法：python3 tools/check_frontend_syntax.py [html文件]
中文/emoji 场景下不要用 grep/sed 判断，一律走 python 读取。"""
import io, os, re, subprocess, sys, tempfile

html = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'web', 'index.html')
html = os.path.abspath(html)
s = io.open(html, encoding='utf-8').read()

blocks = []
for m in re.finditer(r'<script([^>]*)>(.*?)</script>', s, re.S):
    attrs, body = m.group(1), m.group(2)
    if 'src=' in attrs:            # 外链脚本跳过
        continue
    if not body.strip():
        continue
    line = s[:m.start()].count('\n') + 1
    blocks.append((line, body))

ok = bad = 0
for i, (line, body) in enumerate(blocks, 1):
    fd, tmp = tempfile.mkstemp(suffix='.js')
    os.close(fd)
    io.open(tmp, 'w', encoding='utf-8').write(body)
    r = subprocess.run(['node', '--check', tmp], capture_output=True, text=True)
    if r.returncode == 0:
        ok += 1
        print('  OK   script#%d (html:%d 行, %d 字符)' % (i, line, len(body)))
    else:
        bad += 1
        print('  FAIL script#%d (html:%d 行, %d 字符)' % (i, line, len(body)))
        print('       ' + (r.stderr.strip().split('\n')[0:4] and ' | '.join(r.stderr.strip().split('\n')[:4])))
    os.unlink(tmp)

print('\n===== 前端 script 块语法：%d 通过 / %d 失败（共 %d 块）=====' % (ok, bad, len(blocks)))
sys.exit(1 if bad else 0)
