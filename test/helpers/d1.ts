// 小莓进销存 —— D1 兼容层测试辅助
// 用 deno.land/x/sqlite 的内存库模拟 Cloudflare D1：
//   db.prepare(sql).bind(...params).all()/.first()/.run()  与 store.js 期望完全一致
//   db.batch(stmts)                                       模拟 D1 原子 batch（SAVEPOINT 事务）
import { DB } from "https://deno.land/x/sqlite@v3.8/mod.ts";

function normParams(params: unknown[]): unknown[] {
  return params.map((p) => (p === undefined ? null : p));
}

export class D1Statement {
  #db: DB;
  sql: string;
  #params: unknown[] = [];

  constructor(db: DB, sql: string) {
    this.#db = db;
    this.sql = sql;
  }

  bind(...params: unknown[]): this {
    this.#params = normParams(params);
    return this;
  }

  // D1 all() —— 返回 { results: rows }
  all(): { results: Record<string, unknown>[] } {
    const q = this.#db.prepareQuery(this.sql);
    try {
      // deno sqlite 的 QueryParameter[] 类型过窄，测试参数可能含 bigint 等，放宽为 unknown
      const rows = q.allEntries(this.#params as never) as Record<string, unknown>[];
      return { results: rows };
    } finally {
      q.finalize();
    }
  }

  // D1 first() —— 返回行对象或 null（store.js 仅用于 SELECT）
  first(): Record<string, unknown> | null {
    const q = this.#db.prepareQuery(this.sql);
    try {
      const row = q.firstEntry(this.#params as never) as Record<string, unknown> | undefined;
      return row === undefined ? null : row;
    } finally {
      q.finalize();
    }
  }

  // D1 run() —— 返回 { meta: { lastRowId, last_row_id, changes } }
  run(): { meta: { lastRowId: number; last_row_id: number; changes: number } } {
    this.runRaw();
    const lidRow = this.#db.queryEntries("SELECT last_insert_rowid() AS id")[0];
    const lastRowId = lidRow === undefined ? 0 : Number(lidRow.id || 0);
    return { meta: { lastRowId, last_row_id: lastRowId, changes: 0 } };
  }

  /** 仅执行写操作，不查询 last_insert_rowid（供 batch 复用） */
  runRaw(): void {
    const q = this.#db.prepareQuery(this.sql);
    try {
      q.execute(this.#params as never);
    } finally {
      q.finalize();
    }
  }
}

export class D1Database {
  conn: DB;

  constructor(conn?: DB) {
    this.conn = conn ?? new DB(":memory:");
    this.conn.execute("PRAGMA foreign_keys = OFF");
  }

  prepare(sql: string): D1Statement {
    return new D1Statement(this.conn, sql);
  }

  // D1 batch：原子执行一组已 bind 的语句
  batch(stmts: D1Statement[]): void {
    this.conn.transaction(() => {
      for (const s of stmts) s.runRaw();
    });
  }
}
