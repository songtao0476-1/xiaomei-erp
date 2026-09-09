// 小莓进销存 —— 测试建库：schema.sql + 全部 schema_migrations/*.sql 按序应用到内存库
// 目标：表结构与生产 D1 完全一致（34 表 + 新列）
import { DB } from "https://deno.land/x/sqlite@v3.8/mod.ts";
import { D1Database } from "./d1.ts";

const SCHEMA_PATH = import.meta.dirname + "/../../worker/schema.sql";
const MIG_DIR = import.meta.dirname + "/../../worker/schema_migrations";

/** 简易 SQL 拆分：按分号断句，忽略 -- 注释与 ' 字符串内的分号 */
export function splitStatements(sql: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inStr = false;
  let inLineComment = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (inLineComment) {
      if (ch === "\n") { inLineComment = false; cur += "\n"; }
      continue;
    }
    if (ch === "-" && next === "-") { inLineComment = true; i++; continue; }
    if (ch === "'") { inStr = !inStr; cur += ch; continue; }
    if (ch === ";" && !inStr) {
      const t = cur.trim();
      if (t) out.push(t);
      cur = "";
      continue;
    }
    cur += ch;
  }
  const t = cur.trim();
  if (t) out.push(t);
  return out;
}

/** 迁移语句可能因多余列已存在（如 004 对 products ADD material_code）而报错——生产环境同为"执行失败即已迁移"语义，容错跳过 */
function isRedundantColumnError(msg: string): boolean {
  return /duplicate column name/i.test(msg) || /already exists/i.test(msg);
}

/**
 * 从头构建一个与生产同构的内存库，返回封装好的 D1Database。
 * 每次调用返回独立实例（互不影响），模式：
 *   const d1 = buildStoreDB();
 */
export function buildStoreDB(): D1Database {
  const conn = new DB(":memory:");
  const d1 = new D1Database(conn);

  // 1) schema.sql
  const schemaSql = Deno.readTextFileSync(SCHEMA_PATH);
  for (const stmt of splitStatements(schemaSql)) {
    d1.conn.execute(stmt);
  }

  // 2) schema_migrations/*.sql 按序
  const migFiles = [...Deno.readDirSync(MIG_DIR)]
    .filter((e) => e.isFile && e.name.endsWith(".sql"))
    .map((e) => e.name)
    .sort();
  for (const f of migFiles) {
    const migSql = Deno.readTextFileSync(`${MIG_DIR}/${f}`);
    for (const stmt of splitStatements(migSql)) {
      try {
        d1.conn.execute(stmt);
      } catch (e) {
        if (!isRedundantColumnError((e as Error).message)) throw e;
      }
    }
  }
  return d1;
}

/** 罗列当前内存库全部表名（用于校验 34 表一致性） */
export function listTables(d1: D1Database): string[] {
  const rows = d1.conn.queryEntries(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ) as { name: string }[];
  return rows.map((r) => r.name);
}
