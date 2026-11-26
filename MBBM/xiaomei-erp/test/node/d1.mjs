// D1 兼容层（Node 版）：用 node:sqlite 内存库模拟 Cloudflare D1，
// 接口与 store.js 期望一致：prepare(sql).bind(...).all()/.first()/.run() + db.batch(stmts)
//
// 🔴 安装路径口径（v3.80 起）：schema.sql 自己声明「安装路径 = 本文件 + schema_migrations/ 全部迁移」。
//    历史上有 28 个老用例把迁移清单写死成 002~005/030，v3.70 的 031 给 products 加了
//    retail_price/wholesale_price/min_sale_price/max_stock 后，createProduct() 无条件写这些列，
//    → 老用例一建商品就 `no such column: retail_price` 整体 FATAL（55 个用例红了 31 个）。
//    故此处统一：只要传入的是 schema.sql，就自动补齐全部迁移，杜绝「用例只装半套库」再度发生。
//    同时把逐条容错的「静默吞错」升级为可观测：非幂等错误进 sqlDiagnostics()，供护栏用例断言。
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

/**
 * 统计 SQL 里的 `?` 占位符（跳过字符串字面量与行/块注释）。
 * v3.84：真 D1 对「占位符数 ≠ 绑定参数数」直接报 1101，而 node:sqlite 兼容层
 * 会宽松地把未绑定参数当 NULL ⇒ 本地全量体检全绿、线上 500。故此处对齐真 D1 的严格口径。
 */
function countPlaceholders(sql) {
  let n = 0, quote = null;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    if (quote) {
      if (c === quote) {
        if (quote === "'" && sql[i + 1] === "'") { i++; continue; } // SQL 里 '' 是转义引号
        quote = null;
      }
      continue;
    }
    if (c === "'" || c === '"' || c === '`') { quote = c; continue; }
    if (c === '-' && sql[i + 1] === '-') { const e = sql.indexOf('\n', i); i = e < 0 ? sql.length : e; continue; }
    if (c === '/' && sql[i + 1] === '*') { const e = sql.indexOf('*/', i + 2); i = e < 0 ? sql.length : e + 1; continue; }
    if (c === '?') n++;
  }
  return n;
}

class D1Statement {
  constructor(raw, sql) { this.raw = raw; this.sql = sql; this.params = []; }
  bind(...params) { this.params = params.map(p => (p === undefined ? null : p)); return this; }
  _check() {
    const n = countPlaceholders(this.sql);
    if (n !== this.params.length) {
      throw new Error(`D1 参数数量不匹配：SQL 有 ${n} 个占位符，却绑定了 ${this.params.length} 个参数 :: ${this.sql.replace(/\s+/g, ' ').slice(0, 180)}`);
    }
  }
  all() {
    this._check();
    const rows = this.raw.prepare(this.sql).all(...this.params);
    return { results: rows.map(r => ({ ...r })), success: true };
  }
  first() {
    this._check();
    const r = this.raw.prepare(this.sql).get(...this.params);
    return r ? { ...r } : null;
  }
  run() {
    this._check();
    const info = this.raw.prepare(this.sql).run(...this.params);
    return { success: true, meta: { lastRowId: Number(info.lastInsertRowid), changes: Number(info.changes) } };
  }
}

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKER_DIR = resolve(HERE, '../../worker');
const MIG_DIR = join(WORKER_DIR, 'schema_migrations');
// schema.sql 头部的权威声明；只认这个标记，避免把用例里的零散 SQL 误当成安装脚本
const SCHEMA_SENTINEL = '【安装路径 = 本文件 + schema_migrations/ 全部迁移';
// 叠加历史迁移时的预期幂等错误（列/表/索引已存在）；其余错误必须留痕，不许静默吞掉
const IDEMPOTENT_ERR = /duplicate column name|already exists|no such table|duplicate index|index .* already exists/i;

let _installSql = null;
const _diagnostics = [];

/** 生产口径的完整安装脚本：schema.sql + 全部迁移（按文件名排序），结果缓存。 */
export function fullInstallSql() {
  if (_installSql === null) {
    const schema = readFileSync(join(WORKER_DIR, 'schema.sql'), 'utf8');
    const migs = readdirSync(MIG_DIR).filter(f => f.endsWith('.sql')).sort()
      .map(f => readFileSync(join(MIG_DIR, f), 'utf8'));
    _installSql = [schema, ...migs].join('\n');
  }
  return _installSql;
}

/** 非幂等 SQL 错误清单；护栏用例应断言其为空（防止「吞错换绿灯」）。 */
export function sqlDiagnostics() { return _diagnostics.slice(); }
export function clearSqlDiagnostics() { _diagnostics.length = 0; }

/** 显式按完整安装路径建库，推荐新用例直接调用。 */
export function applyFullSchema(db) { applySql(db, fullInstallSql()); }

// 执行 SQL 文件：优先整段执行；失败（如已存在列的 ALTER）则退化为逐条执行并跳过幂等报错语句。
// 传入 schema.sql 时自动展开为完整安装路径，保证测试库与线上结构同代。
export function applySql(db, sql) {
  let text = String(sql);
  if (text.includes(SCHEMA_SENTINEL)) text = fullInstallSql();
  try { db.raw.exec(text); return; } catch (e) { /* 退化逐条 */ }
  const runOne = (stmt) => {
    if (!stmt.trim()) return;
    try { db.raw.exec(stmt); } catch (e) {
      if (!IDEMPOTENT_ERR.test(String(e && e.message))) {
        _diagnostics.push({ sql: stmt.trim().slice(0, 160).replace(/\s+/g, ' '), msg: String(e && e.message) });
      }
    }
  };
  let buf = '';
  for (const raw of text.split('\n')) {
    const line = raw.replace(/--.*$/, '');
    buf += line + '\n';
    if (line.trim().endsWith(';')) { runOne(buf); buf = ''; }
  }
  runOne(buf);
}

export function makeD1() {
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys=OFF');
  return {
    raw,
    exec: (sql) => raw.exec(sql),
    prepare: (sql) => new D1Statement(raw, sql),
    async batch(stmts) {
      const out = [];
      raw.exec('BEGIN');
      try {
        for (const s of stmts) out.push(new D1Statement(raw, s.sql).bind(...(s.params || [])).run());
        raw.exec('COMMIT');
      } catch (e) { raw.exec('ROLLBACK'); throw e; }
      return out;
    },
    q: (sql, ...p) => raw.prepare(sql).all(...p).map(r => ({ ...r })),
  };
}
