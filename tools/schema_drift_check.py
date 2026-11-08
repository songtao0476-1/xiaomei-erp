#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""小莓ERP schema 漂移审计（离线部分可独立运行）

用法：
  # 只做离线检查（验收基线用，不需要网络）：
  python3 tools/schema_drift_check.py --offline
  # 与线上 DDL 对比（发版前后用；线上 DDL 由 wrangler d1 execute 拉取）：
  python3 tools/schema_drift_check.py --online /tmp/erp_online_ddl.json

离线检查回答一个致命问题：
  「代码里 SQL 引用到的每张表，是否都能由 schema.sql + 全量迁移造出来？」
若某表被代码引用、却没有任何安装路径能创建它 → 该功能一调即 500（no such table）。
线上事故 module_customizations 正是这一类：迁移文件在仓库里，但从未在线上执行。
"""
import json
import os
import re
import subprocess
import sqlite3
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCHEMA = os.path.join(ROOT, 'worker', 'schema.sql')
MIG_DIR = os.path.join(ROOT, 'worker', 'schema_migrations')
SRC_DIR = os.path.join(ROOT, 'worker', 'src')

# SQLite 内部表 / Cloudflare D1 内部表，不参与业务对比
IGNORE_TABLES = {'sqlite_sequence', '_cf_KV'}

# vendored 第三方库：正文含大量非 SQL 文本，扫 SQL 关键词会误报（qrcode.js 会被解析出
# 名为 `style` / `two` 的「表」）。这些文件不参与「代码引用表」扫描。
VENDORED = {'qrcode.js'}


def strip_sql_comments(sql):
    """剥掉 -- 行注释与 /* */ 块注释。

    sqlite_master.sql 会**原样保留**建表语句里的注释（线上 products 含 `-- 进货价`），
    不先剥掉就会把 `--` 行尾、把 `UNIQUE(owner,` 这类约束碎片当成列名。
    """
    sql = re.sub(r'/\*.*?\*/', ' ', sql, flags=re.S)
    sql = re.sub(r'--[^\n]*', ' ', sql)
    return sql


def split_top_level(s):
    """按顶层逗号切分（忽略括号内与引号内的逗号）"""
    out, depth, cur, q = [], 0, [], None
    for ch in s:
        if q:
            cur.append(ch)
            if ch == q:
                q = None
            continue
        if ch in ("'", '"', '`'):
            q = ch
            cur.append(ch)
            continue
        if ch == '(':
            depth += 1
        elif ch == ')':
            depth -= 1
        if ch == ',' and depth == 0:
            out.append(''.join(cur))
            cur = []
            continue
        cur.append(ch)
    if cur:
        out.append(''.join(cur))
    return out


def columns_of(ddl):
    """从 CREATE TABLE 语句里提取列名集合"""
    ddl = strip_sql_comments(ddl)
    m = re.search(r'\((.*)\)\s*$', ddl.strip(), re.S)
    if not m:
        return set()
    body = m.group(1)
    cols = set()
    for part in split_top_level(body):
        p = part.strip()
        if not p:
            continue
        head = p.split()[0].strip('`"[]')
        up = head.upper()
        # 跳过表级约束
        if up in ('PRIMARY', 'UNIQUE', 'CHECK', 'FOREIGN', 'CONSTRAINT', 'KEY'):
            continue
        # 列名必须是合法标识符（防约束碎片混入）
        if not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]*', head):
            continue
        cols.add(head)
    return cols


def _statements(sql):
    """逐条切分 SQL（剥行注释 + sqlite3.complete_statement 判完整）。

    为什么不能整文件 executescript：历史迁移里的 ALTER 常与 schema.sql 回写的列重复，
    旧版一旦某条报 duplicate column，整个文件**后面的语句全部不再执行** →
    012_crm.sql 里三张 CRM 表被误判成「代码引用但安装路径造不出」。逐条执行后，
    幂等错误只跳过这一条，后续 CREATE TABLE 照常建出（与 test/node/d1.mjs 同口径）。
    """
    buf = ''
    for line in sql.splitlines():
        buf += re.sub(r'--.*$', '', line) + '\n'
        if sqlite3.complete_statement(buf):
            yield buf
            buf = ''
    if buf.strip():
        yield buf


def build_replay_db():
    """空库 → schema.sql → 全量迁移（文件名排序，逐语句执行），返回临时库路径"""
    fd, path = tempfile.mkstemp(suffix='.db', prefix='erp_replay_')
    os.close(fd)
    os.remove(path)
    con = sqlite3.connect(path)
    errors = []
    for f in [SCHEMA] + sorted(
        os.path.join(MIG_DIR, x) for x in os.listdir(MIG_DIR) if x.endswith('.sql')
    ):
        with open(f, encoding='utf-8') as fh:
            sql = fh.read()
        for stmt in _statements(sql):
            if not stmt.strip():
                continue
            try:
                con.execute(stmt)
            except sqlite3.Error as e:
                msg = str(e)
                # 幂等叠加的预期错误（列/表/索引已存在），跳过本条继续
                if 'duplicate column name' in msg or 'already exists' in msg:
                    continue
                errors.append((os.path.basename(f), msg))
    con.commit()
    return path, con, errors


def replay_schema(con):
    rows = con.execute(
        "SELECT name, sql FROM sqlite_master WHERE type='table' AND sql IS NOT NULL"
    ).fetchall()
    out = {}
    for name, sql in rows:
        if name in IGNORE_TABLES or name.startswith('sqlite_'):
            continue
        out[name] = columns_of(sql)
    return out


def referenced_tables():
    """扫描 worker/src 源码里的 SQL 字符串，抽出被引用的表名"""
    pat = re.compile(
        r'\b(?:FROM|JOIN|INTO|UPDATE|DELETE\s+FROM|TABLE(?:\s+IF\s+NOT\s+EXISTS)?)\s+([A-Za-z_][A-Za-z0-9_]*)',
        re.I,
    )
    found = {}
    for fn in sorted(os.listdir(SRC_DIR)):
        if not fn.endswith('.js') or fn in VENDORED:
            continue
        with open(os.path.join(SRC_DIR, fn), encoding='utf-8') as fh:
            text = fh.read()
        for m in pat.finditer(text):
            t = m.group(1)
            low = t.lower()
            # 排除 SQL 关键字被误当表名的情况
            if low in (
                'select', 'where', 'set', 'values', 'from', 'and', 'or', 'as',
                'on', 'not', 'exists', 'if', 'table', 'index', 'dual',
            ):
                continue
            # SQLite 系统表（sqlite_master / sqlite_sequence）由引擎自建，不是业务表，
            # 不该要求「安装路径把它 CREATE 出来」（demo.js 读 sqlite_master 属正当用法）。
            if low.startswith('sqlite_') or t in IGNORE_TABLES:
                continue
            found.setdefault(t, set()).add(fn)
    return found


def main():
    argv = sys.argv[1:]
    online_path = None
    if '--online' in argv:
        online_path = argv[argv.index('--online') + 1]

    print('=' * 62)
    print('  小莓ERP schema 漂移审计')
    print('=' * 62)

    db_path, con, errs = build_replay_db()
    replay = replay_schema(con)
    print('\n[1] 本地重放（schema.sql + %d 个迁移）→ %d 张业务表'
          % (len(os.listdir(MIG_DIR)), len(replay)))
    if errs:
        print('    ⚠ 非预期执行错误 %d 条：' % len(errs))
        for f, e in errs[:10]:
            print('      - %s: %s' % (f, e.splitlines()[0]))

    # ---- 检查 A：代码引用的表 vs 可建出的表 ----
    print('\n[2] 代码引用表 vs 可建出表')
    refs = referenced_tables()
    missing_by_code = {t: v for t, v in refs.items() if t not in replay}
    print('    代码引用 %d 张表；其中无法由安装路径建出：%d 张'
          % (len(refs), len(missing_by_code)))
    for t in sorted(missing_by_code):
        print('      ❌ %-28s 引用自 %s' % (t, ', '.join(sorted(missing_by_code[t]))))

    ok = True
    if missing_by_code:
        ok = False

    # ---- 检查 B：与线上对比 ----
    if online_path:
        print('\n[3] 线上 vs 重放')
        raw = open(online_path, encoding='utf-8').read()
        starts = [m.start() for m in re.finditer(r'(?m)^\[', raw)]
        if not starts:
            print('    ⚠ 无法解析线上 DDL（未找到 JSON 数组），跳过')
        else:
            data = json.loads(raw[starts[-1]:])
            online = {}
            for r in data[0]['results']:
                n = r['name']
                if n in IGNORE_TABLES or n.startswith('sqlite_'):
                    continue
                online[n] = columns_of(r['sql'])
            print('    线上业务表 %d 张 / 重放 %d 张' % (len(online), len(replay)))

            only_online = sorted(set(online) - set(replay))
            only_replay = sorted(set(replay) - set(online))
            if only_online:
                ok = False
                print('    ❌ 线上有、重放造不出（迁移缺失/未回写）：')
                for t in only_online:
                    print('       - %s' % t)
            if only_replay:
                ok = False
                print('    ❌ 重放有、线上无（迁移未在线上执行）：')
                for t in only_replay:
                    print('       - %s' % t)

            col_drift = []
            for t in sorted(set(online) & set(replay)):
                mo = online[t] - replay[t]
                mr = replay[t] - online[t]
                if mo or mr:
                    col_drift.append((t, sorted(mo), sorted(mr)))
            if col_drift:
                ok = False
                print('    ❌ 列不一致 %d 张表：' % len(col_drift))
                for t, mo, mr in col_drift[:20]:
                    bits = []
                    if mo:
                        bits.append('线上多: %s' % ','.join(mo))
                    if mr:
                        bits.append('重放多: %s' % ','.join(mr))
                    print('       - %-24s %s' % (t, ' | '.join(bits)))
            elif not only_online and not only_replay:
                print('    ✅ 表与列完全一致')

    con.close()
    os.remove(db_path)

    print('\n' + '=' * 62)
    print('  结论：%s' % ('通过' if ok else '发现漂移（见上）'))
    print('=' * 62)
    return 0 if ok else 1


if __name__ == '__main__':
    sys.exit(main())
