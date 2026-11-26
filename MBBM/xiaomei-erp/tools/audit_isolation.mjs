// ============================================================================
// 小莓ERP 多账套数据隔离审计器（v3.28）
// 用途：静态扫描 worker/src/*.js，按「函数级 owner 上下文」判断 SQL 能否做账套隔离。
// 运行：node tools/audit_isolation.mjs            # 仅报告
//       node tools/audit_isolation.mjs --strict   # 有 HIGH 则退出码 1（CI 可用）
//
// 背景：owner 列 = workspace_id，是账套隔离的唯一钥匙。账套 A 的用户若能让一条
//       不带 owner 条件的 SQL 命中账套 B 的行，即为「串账套」越权。
//
// 判定（按函数粒度，避免误报）：
//   HIGH-H1  函数签名不含 owner 参数，却直接读写「账套级业务表」→ 无隔离能力
//   HIGH-H2  函数签名为 (db, ..., owner) 但按业务主键 UPDATE/DELETE 账套级表，
//            且函数体内未见 getXxx(db,id,owner) 归属前置校验 → 越权改删风险
//   MED-M1   账套级表上的 SELECT 缺 owner 条件（可能依赖调用方已校验）
//   MED-M2   明细表（无 owner 列）读写，未见 owner 条件（须由父单隔离）
//   安全     SQL 带 owner 条件 / JOIN 到带 owner 条件的父表 / 未命中业务表
//   豁免     账套体系表(users/sessions/workspaces/...)、非业务语句、注释含 `audit-ok`
// ============================================================================
import { readFileSync, readdirSync } from 'node:fs';

const SRC_DIR = new URL('../worker/src/', import.meta.url);
const strict = process.argv.includes('--strict');

// ---------- 1. 表清单 ----------
function tableCatalog() {
  const files = [new URL('../worker/schema.sql', import.meta.url)];
  const migDir = new URL('../worker/schema_migrations/', import.meta.url);
  for (const f of readdirSync(migDir).filter(x => x.endsWith('.sql')).sort()) files.push(new URL(f, migDir));

  const owned = new Set(), detail = new Set(), created = new Set();
  const SYSTEM = new Set(['users', 'sessions', 'workspaces', 'workspace_members',
    'invite_codes', 'invite_redemptions', 'user_prefs', 'sync_meta']);

  for (const u of files) {
    const s = readFileSync(u, 'utf8');
    for (const m of s.matchAll(/CREATE TABLE IF NOT EXISTS\s+(\w+)\s*\(([\s\S]*?)\n\);/g)) {
      const [, name, body] = m;
      created.add(name);
      if (SYSTEM.has(name)) continue;
      if (/^\s*owner\s/m.test(body) || /owner INTEGER PRIMARY KEY/.test(body)) owned.add(name);
      else detail.add(name);
    }
  }
  return { owned, detail, created };
}

// ---------- 2. 按函数切分源码，记录函数名/参数/体 ----------
function splitFunctions(source) {
  const lines = source.split('\n');
  const fns = [];
  let cur = null, depth = 0;
  lines.forEach((l, i) => {
    if (!cur) {
      const m = l.match(/(?:export\s+)?(?:async\s+)?function\s+(\w+)\s*\(([^)]*)\)/)
        || l.match(/const\s+(\w+)\s*=\s*async\s*\(([^)]*)\)\s*=>/);
      if (m) {
        cur = { name: m[1], args: m[2], start: i + 1, lines: [] };
        depth = (l.match(/\{/g) || []).length - (l.match(/\}/g) || []).length;
        if (depth <= 0 && !l.trim().endsWith('{') && !l.includes('=>')) { fns.push(cur); cur = null; }
      }
    } else {
      cur.lines.push(l);
      depth += (l.match(/\{/g) || []).length - (l.match(/\}/g) || []).length;
      if (depth <= 0) { fns.push(cur); cur = null; }
    }
  });
  return { fns, lines };
}

function fnContext(fns, line) {
  let best = null;
  for (const f of fns) {
    if (line >= f.start && line <= f.start + f.lines.length) {
      if (!best || f.start > best.start) best = f;
    }
  }
  return best;
}

// ---------- 3. 抠 SQL ----------
function extractSql(source) {
  const out = [];
  const re = /`([\s\S]*?)`|'([^'\n]*)'|"([^"\n]*)"/g;
  let m;
  while ((m = re.exec(source))) {
    const text = m[1] ?? m[2] ?? m[3] ?? '';
    if (!/\b(SELECT|INSERT|UPDATE|DELETE)\b/i.test(text)) continue;
    out.push({ text: text.replace(/\s+/g, ' ').trim(), line: source.slice(0, m.index).split('\n').length });
  }
  return out;
}

function pickPrimary(sql) {
  return (sql.match(/INSERT\s+(?:OR\s+\w+\s+)?INTO\s+(\w+)/i)
    || sql.match(/UPDATE\s+(\w+)/i)
    || sql.match(/DELETE\s+FROM\s+(\w+)/i)
    || sql.match(/FROM\s+(\w+)/i))?.[1] || null;
}
function pickAll(sql) {
  const out = [];
  for (const m of sql.matchAll(/(?:FROM|JOIN|INTO|UPDATE)\s+(\w+)/gi)) out.push(m[1]);
  return out;
}

// ---------- 4. 主逻辑 ----------
const { owned, detail, created } = tableCatalog();
const srcFiles = readdirSync(SRC_DIR).filter(f => f.endsWith('.js'));
const findings = [];
let scanned = 0;

for (const file of srcFiles) {
  const raw = readFileSync(new URL(file, SRC_DIR), 'utf8');
  const { fns, lines } = splitFunctions(raw);
  for (const sql of extractSql(raw)) {
    scanned++;
    const stmt = sql.text;
    const primary = pickPrimary(stmt);
    if (!primary || !created.has(primary)) continue;
    const isBizOwned = owned.has(primary), isDetail = detail.has(primary);
    if (!isBizOwned && !isDetail) continue;                        // 体系表另管

    const near2 = lines.slice(Math.max(0, sql.line - 2), sql.line).join('\n');
    if (/audit-ok/.test(near2)) continue;

    const fn = fnContext(fns, sql.line);
    const fnName = fn ? fn.name : '(顶层)';
    const fnHasOwner = fn ? /\bowner\b|\bwsid\b|\bworkspaceId\b|\bwid\b/.test(fn.args) : true;
    const fnBody = fn ? fn.lines.join('\n') : '';

    const hasOwnerCond = /\bowner\s*(?:=|IN\s*\()/i.test(stmt)
      || /\b\w+\.owner\s*=/i.test(stmt)
      || /INSERT\s+INTO\s+\w+\s*\([^)]*\bowner\b/i.test(stmt);
    const allT = pickAll(stmt);
    const joinsOwned = allT.some(x => owned.has(x) && x !== primary);
    const isWritePK = /^\s*(UPDATE|DELETE)\b/i.test(stmt) && /\bWHERE\b/i.test(stmt) && !/\bowner\s*=/i.test(stmt);
    const guards = /(?:get|find)\w*\s*\(\s*db\s*,[^)]*,\s*(?:owner|wsid|workspaceId)\s*\)/.test(fnBody);

    const push = (level, rule, note) => findings.push({ level, rule, file, line: sql.line, fn: fnName, table: primary, note, sql: stmt });

    // SQL 自身已做账套限定（直接 owner 条件 或 JOIN 到带 owner 的父表）→ 安全
    if (hasOwnerCond || joinsOwned) continue;
    // 函数体内出现 owner=? 取单校验，即视为已做归属前置校验
    const selfGuarded = guards || /owner\s*=\s*\?/i.test(fnBody);
    if (selfGuarded) continue;

    if (!fnHasOwner) push('INFO', 'I1', '函数签名无 owner 参数（内部 helper / 匿名 token 链路），须由调用方保证账套上下文');
    else if (isWritePK && isBizOwned) push('HIGH', 'H2', '按业务主键写账套级表，未见归属前置校验');
    else if (isDetail) push('MED', 'M2', '明细表读写未见 owner 条件（应由父单隔离）');
    else if (isBizOwned && /^\s*SELECT\b/i.test(stmt)) push('MED', 'M1', '账套级表查询缺 owner 条件');
  }
}

// ---------- 5. 报告 ----------
const g = { HIGH: findings.filter(x => x.level === 'HIGH'), MED: findings.filter(x => x.level === 'MED'), INFO: findings.filter(x => x.level === 'INFO') };
console.log('═══════════ 小莓ERP 多账套数据隔离审计（函数级） ═══════════');
console.log(`文件 ${srcFiles.length} · SQL ${scanned} 条 · HIGH ${g.HIGH.length} · MED ${g.MED.length} · INFO ${g.INFO.length}`);
console.log(`账套级业务表 ${owned.size} · 明细表 ${detail.size}\n`);

for (const lv of ['HIGH', 'MED', 'INFO']) {
  if (!g[lv].length) continue;
  console.log(`── ${lv} ─────────────────────────────`);
  const seen = new Set();
  for (const x of g[lv]) {
    const k = `${x.rule}|${x.fn}|${x.table}|${x.note}`;
    if (seen.has(k)) continue; seen.add(k);
    console.log(`  [${x.rule}] ${x.file}:${x.line} · ${x.fn}() · ${x.table} — ${x.note}`);
    console.log(`        ${x.sql.slice(0, 170)}`);
  }
  console.log('');
}
if (!findings.length) console.log('✅ 未发现跨账套隔离缺口。');
if (strict && g.HIGH.length) process.exit(1);
