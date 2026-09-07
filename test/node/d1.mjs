// D1 兼容层（Node 版）：用 node:sqlite 内存库模拟 Cloudflare D1，
// 接口与 store.js 期望一致：prepare(sql).bind(...).all()/.first()/.run() + db.batch(stmts)
import { DatabaseSync } from 'node:sqlite';

class D1Statement {
  constructor(raw, sql) { this.raw = raw; this.sql = sql; this.params = []; }
  bind(...params) { this.params = params.map(p => (p === undefined ? null : p)); return this; }
  all() {
    const rows = this.raw.prepare(this.sql).all(...this.params);
    return { results: rows.map(r => ({ ...r })), success: true };
  }
  first() {
    const r = this.raw.prepare(this.sql).get(...this.params);
    return r ? { ...r } : null;
  }
  run() {
    const info = this.raw.prepare(this.sql).run(...this.params);
    return { success: true, meta: { lastRowId: Number(info.lastInsertRowid), changes: Number(info.changes) } };
  }
}

// 执行 SQL 文件：优先整段执行；失败（如已存在列的 ALTER）则退化为逐条执行并跳过报错语句，
// 以便把历史迁移（002/003/004/005）叠加到 schema.sql 之上做兼容测试。
export function applySql(db, sql) {
  try { db.raw.exec(sql); return; } catch (e) { /* 退化逐条 */ }
  let buf = '';
  for (const raw of String(sql).split('\n')) {
    const line = raw.replace(/--.*$/, '');
    buf += line + '\n';
    if (line.trim().endsWith(';')) { try { db.raw.exec(buf); } catch (e) {} buf = ''; }
  }
  if (buf.trim()) { try { db.raw.exec(buf); } catch (e) {} }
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
