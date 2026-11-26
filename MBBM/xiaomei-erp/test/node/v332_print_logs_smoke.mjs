// v3.32 冒烟：单据打印审计流水 print_logs——打印留痕（谁/何时）+ 详情抽屉「打印记录」展示
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { bumpSalePrintCount, bumpPurchasePrintCount, listPrintLogs } from '../../worker/src/store.js';

const HTML = readFileSync(new URL('../../web/index.html', import.meta.url), 'utf8');
const STORE = readFileSync(new URL('../../worker/src/store.js', import.meta.url), 'utf8');
const INDEX = readFileSync(new URL('../../worker/src/index.js', import.meta.url), 'utf8');
const MIG = readFileSync(new URL('../../worker/schema_migrations/024_print_logs.sql', import.meta.url), 'utf8');
const SCHEMA = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
let pass = 0, fail = 0;
const t = (n, c, extra = '') => { if (c) { pass++; console.log(`  OK ${n}`); } else { fail++; console.log(`  FAIL ${n} ${extra}`); } };

// 1) 迁移 + schema.sql 双写
t('迁移 024_print_logs.sql 建表 print_logs（含 owner/ref_type/ref_id/operator）',
  MIG.includes('CREATE TABLE IF NOT EXISTS print_logs') && MIG.includes('ref_type TEXT') && MIG.includes('operator TEXT'),
  '迁移缺关键列');
t('迁移含按单据维度索引',
  MIG.includes('idx_print_logs_ref ON print_logs(owner, ref_type, ref_id)'),
  '缺索引');
t('schema.sql 双写 print_logs 建表',
  SCHEMA.includes('CREATE TABLE IF NOT EXISTS print_logs'),
  'schema.sql 未同步');

// 2) 后端：bump 时落流水 + 查询
t('store.js: bumpSalePrintCount 写入 print_logs',
  STORE.includes("INSERT INTO print_logs(owner, ref_type, ref_id, operator_id, operator)") && STORE.includes("'sale'"),
  '销售 bump 未落流水');
t('store.js: bumpPurchasePrintCount 写入 print_logs',
  STORE.includes("'purchase'") && STORE.includes('INSERT INTO print_logs'),
  '采购 bump 未落流水');
t('store.js: 导出 listPrintLogs',
  STORE.includes('export async function listPrintLogs('),
  '缺少 listPrintLogs');
t('store.js: listPrintLogs 按单据过滤并倒序',
  STORE.includes('WHERE owner=? AND ref_type=? AND ref_id=') && STORE.includes('ORDER BY id DESC'),
  '查询条件/排序缺失');

// 3) 路由
t('index.js: import listPrintLogs',
  INDEX.includes('listPrintLogs'),
  '未 import');
t('index.js: 销售 /print-logs 路由',
  INDEX.includes("listPrintLogs(db, wsid, 'sale'"),
  '销售打印流水路由缺失');
t('index.js: 采购 /print-logs 路由',
  INDEX.includes("listPrintLogs(db, wsid, 'purchase'"),
  '采购打印流水路由缺失');
t('index.js: 打印次数自增时带上操作人',
  INDEX.includes('auth.user.name') && INDEX.includes('auth.user.id'),
  '未传操作人');

// 4) 前端：详情抽屉打印记录区块
t('前端: 详情抽屉含 printLogBox 容器',
  HTML.includes('id="printLogBox"'),
  '缺容器');
t('前端: 抽屉打开即加载打印记录',
  HTML.includes('loadPrintLogs(type,id);'),
  '未触发加载');
t('前端: loadPrintLogs 函数已定义',
  /async function loadPrintLogs\(type,id\)\{/.test(HTML),
  '缺函数');
t('前端: 打印记录以倒序次数展示（第 N 次）',
  HTML.includes('第 ${logs.length-i} 次'),
  '次数展示缺失');

// 5) 回归：打印次数自增与「第 N 次打印」版式未被破坏
t('v3.29 回归: openPrintOrder 打印次数自增仍走 print-count',
  HTML.includes('/print-count') && HTML.includes('printCount=Number(pc.print_count)'),
  'print-count 回归被破坏');
t('v3.29 回归: print-count 路由仍在',
  INDEX.includes('/print-count'),
  'print-count 路由被移除');

// 6) 动态：内存 SQLite 跑通「打印留痕 + 查询」
(async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(MIG.replaceAll('CREATE TABLE IF NOT EXISTS', 'CREATE TABLE IF NOT EXISTS').trim());
  db.exec(`
    CREATE TABLE sales_orders (id INTEGER PRIMARY KEY, owner TEXT, print_count INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE purchase_orders (id INTEGER PRIMARY KEY, owner TEXT, print_count INTEGER NOT NULL DEFAULT 0);
    INSERT INTO sales_orders(id, owner) VALUES (101, 'demo');
    INSERT INTO purchase_orders(id, owner) VALUES (202, 'demo');
  `);
  const dbi = {
    prepare(sql) { const st = db.prepare(sql); let bp = []; return {
      bind(...a) { bp = a; return this; },
      async all(...a) { return { results: st.all(...(a.length ? a : bp)) }; },
      async first(...a) { return st.get(...(a.length ? a : bp)) ?? null; },
      async run(...a) { const r = st.run(...(a.length ? a : bp)); return { meta: { lastRowId: Number(r.lastInsertRowid) } }; },
    }; },
  };
  const c1 = await bumpSalePrintCount(dbi, 'demo', 101, '9', '张销售');
  const c2 = await bumpSalePrintCount(dbi, 'demo', 101, '7', '李经理');
  const cp = await bumpPurchasePrintCount(dbi, 'demo', 202, '9', '张销售');
  t('动态: 销售打印两次 print_count 依次 1/2',
    c1 === 1 && c2 === 2, `got ${c1}/${c2}`);
  t('动态: 采购打印 print_count=1', cp === 1, `got ${cp}`);
  const saleLogs = await listPrintLogs(dbi, 'demo', 'sale', 101);
  t('动态: 销售单返回 2 条流水且倒序（先李经理后张销售）',
    saleLogs.length === 2 && saleLogs[0].operator === '李经理' && saleLogs[0].ref_id === 101,
    JSON.stringify(saleLogs));
  t('动态: 流水含操作人ID',
    saleLogs[0].operator_id === '7',
    'operator_id 未落库');
  const purLogs = await listPrintLogs(dbi, 'demo', 'purchase', 202);
  t('动态: 采购单返回 1 条流水',
    purLogs.length === 1 && purLogs[0].ref_type === 'purchase',
    JSON.stringify(purLogs));
  t('动态: 无打印记录的单返回空数组',
    (await listPrintLogs(dbi, 'demo', 'sale', 999)).length === 0,
    '空单应返回空数组');
  db.close();
  console.log(`\nresult: ${pass} passed, ${fail} failed`);
  process.exit(fail > 0 ? 1 : 0);
})().catch(e => { console.error('EXEC ERROR', e); process.exit(1); });
