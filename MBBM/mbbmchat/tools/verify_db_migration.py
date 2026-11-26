#!/usr/bin/env python3
"""DB v9 真实升级回归（v1.40.0）。

不做「读源码说有 ALTER 就算过」的静态自证：
  1. 从 ChatStore.java 机械提取 onCreate 的 CREATE TABLE 与 onUpgrade 各分支 SQL；
  2. 用 Python 内置 SQLite（真引擎）构造 v8/v7/v1 旧库；
  3. 执行提取出的真实 ALTER 序列，用 PRAGMA table_info 与 onCreate 列集合逐项比对；
  4. 历史行默认值 + 新 enc_file 值读写往返。

判据编号 D1~D4；任一失败 exit 1。"""
import re
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "app/src/main/java/com/mbbm/im/db/ChatStore.java"
text = SRC.read_text(encoding="utf-8")

RESULTS = []


def check(code, ok, msg):
    RESULTS.append((code, bool(ok), msg))
    print(f"[{'PASS' if ok else 'FAIL'}] {code} {msg}")


SQL_RE = re.compile(r'db\.execSQL\("((?:[^"\\]|\\.)*)"\)')
CREATE_RE = re.compile(r'(CREATE TABLE msgs\(([^"]*)\))')
BLOCK_RE = re.compile(r'if \(o < (\d+)\) \{(.*?)\n        \}', re.S)

create_sql = CREATE_RE.search(text)
if not create_sql:
    print("FAIL D0 无法从源码提取 CREATE TABLE msgs")
    sys.exit(1)
create_stmt = create_sql.group(1)
all_cols = [c.strip().split()[0] for c in create_sql.group(2).split(',') if c.strip()]

blocks = {}
for m in BLOCK_RE.finditer(text):
    n = int(m.group(1))
    blocks[n] = [s.replace('\\"', '"') for s in SQL_RE.findall(m.group(2))]

onupgrade = text[text.index('public void onUpgrade'):]
onupgrade = onupgrade[:onupgrade.index('\n    }')]
expected_versions = sorted({int(x) for x in re.findall(r'o < (\d+)', onupgrade)})
check("D0", sorted(blocks.keys()) == expected_versions == [2, 3, 4, 5, 6, 7, 8, 9],
      f"迁移分支完整: {sorted(blocks.keys())} / 期望 {expected_versions}")

# v1.40.0：统一兜底列定义（onUpgrade 末尾 ensureColumns），从源码机械提取
DEF_BLOCK = re.search(r'String\[\] defs = \{(.*?)\};', text, re.S)
defs = [s.replace('\\"', '"') for s in re.findall(
    r'"((?:[^"\\]|\\.)*)"', DEF_BLOCK.group(1))] if DEF_BLOCK else []
def_names = {d.split()[0] for d in defs}
V1_BASE = {"id", "conv", "from_pin", "to_pin", "text", "ts", "mine", "read"}
check("D0", set(all_cols) - V1_BASE == def_names,
      f"兜底列定义覆盖全部后增列 (缺 {sorted(set(all_cols) - V1_BASE - def_names)})")


def older_cols(drop):
    return [c for c in all_cols if c not in drop]


def build(cols, versions, seed=True):
    conn = sqlite3.connect(":memory:")
    conn.execute(create_stmt.replace(create_sql.group(2), ", ".join(cols)))
    if seed:
        conn.execute("INSERT INTO msgs(id,conv,text,ts,mine,read) VALUES('old','d:A','历史消息',1,0,0)")
    for v in versions:
        for sql in blocks.get(v, []):
            conn.execute(sql)
    # 模拟 onUpgrade 末尾的 ensureColumns(db)：缺什么补什么，已存在绝不重复 ALTER
    have = set(cols_of(conn))
    for d in defs:
        name = d.split()[0]
        if name not in have:
            conn.execute("ALTER TABLE msgs ADD COLUMN " + d)
            have.add(name)
    return conn


def cols_of(conn):
    return [r[1] for r in conn.execute("PRAGMA table_info(msgs)")]


# D1: v8 -> v9 真实 ALTER，历史行默认 0，新行写入 1 并读回
try:
    db = build(older_cols({"enc_file"}), [9])
    got = cols_of(db)
    check("D1", "enc_file" in got, "v8→v9 后 enc_file 列存在")
    check("D1", db.execute("SELECT enc_file FROM msgs WHERE id='old'").fetchone()[0] == 0,
          "历史行 enc_file 默认 0")
    db.execute("INSERT INTO msgs(id,conv,text,ts,mine,read,enc_file) VALUES('new','d:B','x',2,1,0,1)")
    check("D1", db.execute("SELECT enc_file FROM msgs WHERE id='new'").fetchone()[0] == 1,
          "新行 enc_file=1 读写往返")
    db.close()
except Exception as e:
    check("D1", False, f"v8→v9 执行异常: {e}")

# D2: v7 -> v9（v8+v9 两批 ALTER）后列集合必须与 onCreate 完全一致
try:
    db = build(older_cols({"enc_file", "forwarded", "forward_from", "edited", "sender_name"}), [8, 9])
    # 列顺序合法不同（ALTER 追加在末尾），只比集合；顺序相等会假红。
    check("D2", set(cols_of(db)) == set(all_cols), f"v7→v9 列集合与 CREATE 一致 ({len(cols_of(db))} 列)")
    db.close()
except Exception as e:
    check("D2", False, f"v7→v9 执行异常: {e}")

# D3: v1 -> v9 全链；用最初的 8 列起步，走 2..9 全部迁移
try:
    v1_cols = ["id", "conv", "from_pin", "to_pin", "text", "ts", "mine", "read"]
    db = build([c for c in all_cols if c in v1_cols], list(range(2, 10)))
    check("D3", set(cols_of(db)) == set(all_cols), f"v1→v9 全链列集合与 CREATE 一致 ({len(cols_of(db))} 列)")
    db.close()
except Exception as e:
    check("D3", False, f"v1→v9 执行异常: {e}")

# D4: 版本号与 insert/row 映射静态齐备（防「列在但没写没读」）
check("D4", "private static final int V = 9" in text, "DB_VERSION=9")
check("D4", 'cv.put("enc_file"' in text, "insertMsg 写 enc_file")
check("D4", 'getColumnIndexOrThrow("enc_file")' in text, "rowToMessage 读 enc_file")
check("D5", "ensureColumns(db);" in onupgrade, "onUpgrade 必须调用 ensureColumns 兜底")

bad = [c for c, ok, _ in RESULTS if not ok]
print(f"DB_MIGRATION_SELFTEST={'PASS' if not bad else 'FAIL'} ({len(RESULTS) - len(bad)}/{len(RESULTS)})")
sys.exit(1 if bad else 0)
