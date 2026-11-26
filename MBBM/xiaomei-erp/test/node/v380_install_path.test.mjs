// v3.80 安装路径护栏：防止「测试库只装半套」与「代码写了新列但没装路径」再次潜伏
// ---------------------------------------------------------------------------
// 事故背景（2026-11-09 排查）：v3.70 的迁移 031 给 products 加了
//   retail_price / wholesale_price / min_sale_price / max_stock，
// createProduct() 无条件写这些列；但 28 个老用例把迁移清单写死成 002~005 / 030，
// → 一建商品就 `no such column: retail_price` 整体 FATAL，55 个用例红了 31 个，
// 发版基线长期失守却无人察觉（旧断言还写死 72 张表 / 12 个区块 / 37 页）。
//
// 本用例把「防线」本身钉死，今后加迁移、加列、改建库方式都会立刻显形。
// 运行：node test/node/v380_install_path.test.mjs
import { readFileSync, readdirSync } from 'node:fs';
import {
  makeD1, applySql, applyFullSchema, fullInstallSql, sqlDiagnostics, clearSqlDiagnostics,
} from './d1.mjs';
import { statementForPartyRange } from '../../worker/src/store.js';

const SCHEMA = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
const STORE = readFileSync(new URL('../../worker/src/store.js', import.meta.url), 'utf8');
const HTML = readFileSync(new URL('../../web/index.html', import.meta.url), 'utf8');
const MIG_DIR = new URL('../../worker/schema_migrations/', import.meta.url);
const MIG_FILES = readdirSync(MIG_DIR).filter(f => f.endsWith('.sql')).sort();

let pass = 0, fail = 0;
function t(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name}${extra ? '  → ' + extra : ''}`); }
}

const colsOf = (db, tbl) => new Set(db.q('SELECT name FROM pragma_table_info(?)', tbl).map(r => r.name));
const tableCount = db => db.q("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").length;

console.log('\n① 完整安装路径（schema.sql + 全量迁移）');
clearSqlDiagnostics();
const db = makeD1();
applyFullSchema(db);
const productCols = colsOf(db, 'products');
t('非幂等 SQL 错误为 0（逐条容错没有吞掉真错误）',
  sqlDiagnostics().length === 0, JSON.stringify(sqlDiagnostics().slice(0, 3)));
t('重放库业务表数 ≥ 105（031~039 全部生效）', tableCount(db) >= 105, String(tableCount(db)));
t('031 新增的四个价格/库存列都在 products 上',
  ['retail_price', 'wholesale_price', 'min_sale_price', 'max_stock'].every(c => productCols.has(c)),
  [...productCols].filter(c => /price|max_stock/.test(c)).join(','));
t('关键新表都在（price_tiers / assemble_orders / product_serials）',
  ['price_tiers', 'assemble_orders', 'product_serials'].every(n =>
    db.q("SELECT name FROM sqlite_master WHERE type='table' AND name=?", n).length === 1));

console.log('\n② 垫片口径：传 schema.sql 就必须等于完整安装');
t('schema.sql 头部仍声明「安装路径 = 本文件 + 全量迁移」（垫片哨兵）',
  SCHEMA.includes('【安装路径 = 本文件 + schema_migrations/ 全部迁移'));
const db2 = makeD1();
applySql(db2, SCHEMA);   // 老用例的调用方式，应被自动展开
t('applySql(db, schema.sql) 与 applyFullSchema(db) 表数一致',
  tableCount(db2) === tableCount(db), `${tableCount(db2)} vs ${tableCount(db)}`);
t('applySql(db, schema.sql) 同样建出 031 四列',
  ['retail_price', 'wholesale_price', 'min_sale_price', 'max_stock'].every(c => colsOf(db2, 'products').has(c)));
t('fullInstallSql() 一个不落地包含每个迁移文件',
  MIG_FILES.length >= 40 && MIG_FILES.every(f =>
    fullInstallSql().includes(readFileSync(new URL(f, MIG_DIR), 'utf8'))),
  `迁移 ${MIG_FILES.length} 个`);

console.log('\n③ 代码写入的列必须有安装路径（防「加列不回写」）');
const insertCols = new Set();
for (const m of STORE.matchAll(/INSERT\s+INTO\s+products\s*\(([^)]*)\)/gi)) {
  for (const c of m[1].split(',')) {
    const n = c.trim().replace(/[`"\[\]]/g, '');
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(n)) insertCols.add(n);
  }
}
t('store.js 的 INSERT INTO products 列清单已解析（≥20 列）', insertCols.size >= 20, String(insertCols.size));
const missingCols = [...insertCols].filter(c => !productCols.has(c));
t('每个写入列都能由安装路径建出（加列不写迁移必红）', missingCols.length === 0, missingCols.join(','));

console.log('\n④ 两个真实缺陷的回归钉子');
// 缺陷一：对账区间接口直接 SELECT tier_name（不是物理列）→ 500 → 弹窗永远「加载中…」
const now = Date.now();
db.exec(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(1,'g@t','护栏账套','护栏','x',${now})`);
db.exec(`INSERT INTO customers(id,owner,name) VALUES(1,1,'甲客户')`);
db.exec(`INSERT INTO suppliers(id,owner,name) VALUES(1,1,'乙供应商')`);
const cusRange = await statementForPartyRange(db, 1, 'customer', 1, {});
const supRange = await statementForPartyRange(db, 1, 'supplier', 1, {});
t('客户对账区间接口不再 500（tier_name 错列回归）',
  !!cusRange && !cusRange.error && cusRange.party && cusRange.party.id === 1 && 'tier_name' in cusRange.party,
  JSON.stringify(cusRange && cusRange.error ? cusRange : (cusRange || {}).party));
t('供应商对账区间接口可用（供应商无 tier_id 也能查）',
  !!supRange && !supRange.error && supRange.party && supRange.party.id === 1,
  JSON.stringify(supRange && supRange.error ? supRange : (supRange || {}).party));
// 缺陷二：renderParties 把可选增强的失败降级写成解引用 undefined
t('往来单位渲染对信用额度概览做了结构兜底',
  HTML.includes('let credMap={customer:{},supplier:{}}') && HTML.includes('(credMap[tb.k]||{})[String(x.id)]'));
t('对账单失败时不再永远停在「加载中…」',
  HTML.includes('对账单加载失败，请稍后重试'));

console.log(`\n===== v3.80 安装路径护栏：通过 ${pass} / 失败 ${fail} =====`);
if (fail) process.exit(1);
