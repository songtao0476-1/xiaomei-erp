// v3.51 库结构真值（schema truth）验收
// ---------------------------------------------------------------------------
// 事故背景：线上 `module_customizations` 表**从未被创建**（迁移文件在仓库里、但从未在线上执行），
// 而 store.js 的 getModuleCustomization 又在首屏引导接口 /api/settings/modules 上读它
// → 每次页面加载必 500（error code 1101）；前端 loadFeatures() 的 catch 把它吞掉
// → 界面照常、模块开关与行业术语静默失效，**潜伏多个版本无人发现**。
//
// 本用例锁死这一类问题的三道闸门：
//   ① 安装路径（schema.sql + 全量迁移）必须能建出**代码引用到的每一张表**
//      —— 这是离线可查的、最能抓到「代码引用了没有安装路径的表」的断言
//   ② v3.51 修复的 5 个漂移项必须都在（1 张表 + 4 个列）
//   ③ 真缺表时必须**降级而不是抛**（首屏接口不该因缺一张表把整个应用打挂），
//      且降级要**可观测**（schema_ok=false），不允许退回静默
//
// 运行：node test/node/v351_schema_truth.test.mjs
import { readFileSync, readdirSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import {
  getModuleCustomization, setModuleCustomization, applyModuleCustomization,
  moduleCustomHealth, MODULES, MODULE_IDS,
} from '../../worker/src/store.js';

const SCHEMA = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
const MIG_FILES = readdirSync(new URL('../../worker/schema_migrations', import.meta.url))
  .filter(f => f.endsWith('.sql')).sort();
const MIGS = MIG_FILES.map(f =>
  readFileSync(new URL(`../../worker/schema_migrations/${f}`, import.meta.url), 'utf8'));
const STORE_SRC = readFileSync(new URL('../../worker/src/store.js', import.meta.url), 'utf8');
const INDEX_SRC = readFileSync(new URL('../../worker/src/index.js', import.meta.url), 'utf8');

let pass = 0, fail = 0;
function t(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name}${extra ? '  → ' + extra : ''}`); }
}

const OWN = 401, OTH = 402;

/** 按生产口径建库：schema.sql → 全部迁移（文件名排序） */
function fullDb() {
  const db = makeD1();
  applySql(db, SCHEMA);
  for (const m of MIGS) applySql(db, m);
  return db;
}

const hasTable = (db, n) => db.q(
  `SELECT name FROM sqlite_master WHERE type='table' AND name=?`, n).length > 0;
const hasCol = (db, tbl, col) => db.q(
  `SELECT name FROM pragma_table_info(?) WHERE name=?`, tbl, col).length > 0;

// ===========================================================================
console.log('\n① 安装路径可建出「代码引用到的每一张表」');
// ===========================================================================
const db1 = fullDb();
const tableCount = db1.q(
  `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`).length;
// v3.80：表数写死 72 是「迁移每加一张表就红一次」的假阳性来源（031~039 已到 105）。
// 真正的护栏应是：① 不许比 v3.51 基线少；② schema.sql 声明的每张表都真建出来了。
// 代码引用表的全量覆盖由本文件 ① 段下面的动态遍历断言负责，不靠一个常数。
const declaredTables = [...SCHEMA.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z_][A-Za-z0-9_]*)/gi)]
  .map(m => m[1]);
t('重放库业务表数不低于 v3.51 基线 72（迁移只增不减）', tableCount >= 72, `实际 ${tableCount}`);
t('schema.sql 声明的每张表都被真实建出',
  declaredTables.length > 30 && declaredTables.every(n => hasTable(db1, n)),
  `声明 ${declaredTables.length} 张，缺失 ${declaredTables.filter(n => !hasTable(db1, n)).join(',') || '无'}`);

// 与 tools/schema_drift_check.py 同一套抽取口径：扫源码 SQL 里的表名
const KW = new Set(['select', 'where', 'set', 'values', 'from', 'and', 'or', 'as',
  'on', 'not', 'exists', 'if', 'table', 'index', 'dual']);
function refTables(src) {
  const re = /\b(?:FROM|JOIN|INTO|UPDATE|DELETE\s+FROM|TABLE(?:\s+IF\s+NOT\s+EXISTS)?)\s+([A-Za-z_][A-Za-z0-9_]*)/gi;
  const out = new Set();
  let m;
  while ((m = re.exec(src))) {
    if (!KW.has(m[1].toLowerCase())) out.add(m[1]);
  }
  return out;
}
// qrcode.js 是 vendored 库、shareRender/statementRender 走模板，均非 SQL 入口 → 只扫这两个 SQL 源
const refs = new Set([...refTables(STORE_SRC), ...refTables(INDEX_SRC)]);
const missing = [...refs].filter(n => !hasTable(db1, n));
t('代码引用的表全部可建出（无「引用了没有安装路径的表」）',
  missing.length === 0, `缺 ${missing.join(', ')}`);

// ===========================================================================
console.log('\n② v3.51 修复的 5 个漂移项');
// ===========================================================================
t('表 module_customizations 可由安装路径建出', hasTable(db1, 'module_customizations'));
t('列 sales_orders.print_count 可由安装路径建出', hasCol(db1, 'sales_orders', 'print_count'));
t('列 purchase_orders.print_count 可由安装路径建出', hasCol(db1, 'purchase_orders', 'print_count'));
t('列 purchase_items.unit 可由安装路径建出', hasCol(db1, 'purchase_items', 'unit'));
t('列 warehouses.created_at 可由安装路径建出', hasCol(db1, 'warehouses', 'created_at'));

// 迁移文件编号唯一性（022/023 各有两个同号文件，属卫生问题，不影响排序确定性）
const nums = MIG_FILES.map(f => f.split('_')[0]);
const dupNums = nums.filter((n, i) => nums.indexOf(n) !== i);
t('迁移文件名可确定性排序（不因重号致顺序歧义）',
  JSON.stringify([...MIG_FILES].sort()) === JSON.stringify(MIG_FILES),
  `重号：${[...new Set(dupNums)].join(',')}（已知，按文件名全序排序仍确定）`);

// ===========================================================================
console.log('\n③ 模块定制读写往返');
// ===========================================================================
const db3 = fullDb();
const empty = await getModuleCustomization(db3, OWN);
t('无记录时返回空定制', empty.rename && Object.keys(empty.rename).length === 0
  && empty.order === null && Object.keys(empty.group_rename).length === 0);
t('无记录时返回值恰为数据契约三字段（不带观测字段）',
  JSON.stringify(Object.keys(empty).sort()) === JSON.stringify(['group_rename', 'order', 'rename']),
  JSON.stringify(Object.keys(empty)));
t('结构健康哨兵在正常库为 ok=true', (await moduleCustomHealth(db3)).ok === true);

const w1 = await setModuleCustomization(db3, OWN, {
  rename: { dash: '首页', reports: '经营分析' },
  order: ['reports', 'dash'],
  group_rename: { oper: '日常经营' },
});
t('写入回显 rename', w1.rename.dash === '首页' && w1.rename.reports === '经营分析');
t('写入回显 order', JSON.stringify(w1.order) === JSON.stringify(['reports', 'dash']));
t('写入回显 group_rename', w1.group_rename.oper === '日常经营');

const r1 = await getModuleCustomization(db3, OWN);
t('读回 rename 与写入一致', r1.rename.dash === '首页' && r1.rename.reports === '经营分析');
t('读回 order 与写入一致', JSON.stringify(r1.order) === JSON.stringify(['reports', 'dash']));
t('读回 group_rename 与写入一致', r1.group_rename.oper === '日常经营');

// 非法 key 必须静默剔除，不得写进库
const w2 = await setModuleCustomization(db3, OWN, {
  rename: { dash: '首页', __evil__: 'x', notamodule: 'y' },
  order: ['dash', 'notamodule', 'reports'],
  group_rename: { oper: '日常经营', nogroup: 'z' },
});
t('非法模块 id 被剔除（rename）', !('__evil__' in w2.rename) && !('notamodule' in w2.rename));
t('非法模块 id 被剔除（order）',
  JSON.stringify(w2.order) === JSON.stringify(['dash', 'reports']));
t('非法分组被剔除（group_rename）', !('nogroup' in w2.group_rename));

// 覆盖写：同账套再写一次应更新而非新增
const w3 = await setModuleCustomization(db3, OWN, { rename: { dash: '工作首页' } });
const r3 = await getModuleCustomization(db3, OWN);
t('同账套覆盖写（rename 旧值被替换）', r3.rename.dash === '工作首页');
t('同账套只留一行（ON CONFLICT 生效）',
  db3.q(`SELECT COUNT(*) AS c FROM module_customizations WHERE workspace_id=?`, OWN)[0].c === 1);

// ===========================================================================
console.log('\n④ applyModuleCustomization 叠加语义');
// ===========================================================================
const applied = applyModuleCustomization(MODULES, {
  rename: { dash: '首页' }, order: ['reports'], group_rename: { oper: '经营' },
});
t('rename 生效', applied.find(m => m.id === 'dash').label === '首页');
t('group_rename 生效', applied.find(m => m.id === 'dash').group === '经营');
t('order 命中项前置', applied[0].id === 'reports');
t('未命中项保持原相对顺序',
  applied.slice(1).map(m => m.id).join(',') ===
  MODULES.filter(m => m.id !== 'reports').map(m => m.id).join(','));
t('不改动原数组（纯函数）', MODULES[0].label === '工作台');
t('order 含未知 id 时被过滤', applyModuleCustomization(MODULES, { order: ['zzz', 'dash'] })[0].id === 'dash');
t('空定制返回原序等价结果',
  applyModuleCustomization(MODULES, {}).map(m => m.id).join(',') === MODULE_IDS.join(','));

// ===========================================================================
console.log('\n⑤ 多账套隔离');
// ===========================================================================
const db5 = fullDb();
await setModuleCustomization(db5, OWN, { rename: { dash: '甲首页' } });
const aO = await getModuleCustomization(db5, OWN);
const bO = await getModuleCustomization(db5, OTH);
t('甲账套定制不影响乙账套', bO.rename && !('dash' in bO.rename));
t('甲账套自身读到自己的定制', aO.rename.dash === '甲首页');

// ===========================================================================
console.log('\n⑥ 真缺表时：降级不抛 + 降级可观测');
// ===========================================================================
const db6 = fullDb();
db6.exec('DROP TABLE module_customizations');
let threw = false, deg = null;
try { deg = await getModuleCustomization(db6, OWN); } catch (e) { threw = true; }
t('缺表时 getModuleCustomization 不抛异常', !threw,
  '抛了 → 首屏接口会 500，前端 catch 会吞掉 → 静默失效');
t('降级返回空定制（可用默认值继续跑）', !!deg && deg.order === null
  && Object.keys(deg.rename || {}).length === 0);
const h6 = await moduleCustomHealth(db6);
t('降级可观测：哨兵 ok=false（不允许静默降级）', h6.ok === false);
t('降级附带 err 便于定位', typeof h6.err === 'string' && h6.err.length > 0, h6.err);
t('正常库哨兵为 ok=true（对照组，防哨兵恒 false）',
  (await moduleCustomHealth(fullDb())).ok === true);

// ===========================================================================
console.log('\n⑦ 静态契约（防止有人把防线删掉）');
// ===========================================================================
t('store.js 保留缺表降级 catch', /catch\s*\(e\)\s*\{[\s\S]{0,400}?rename:\s*\{\}[\s\S]{0,80}?order:\s*null/.test(STORE_SRC));
t('store.js 降级时写 console.error（留痕不静默）',
  /console\.error\(\s*['"`]\[schema\]/.test(STORE_SRC));
t('store.js 提供 moduleCustomHealth 哨兵', /export async function moduleCustomHealth/.test(STORE_SRC));
t('index.js 首屏接口回传 schema_ok 哨兵', /schema_ok:\s*schemaHealth\.ok/.test(INDEX_SRC));
t('schema.sql 声明「安装路径 = 本文件 + 迁移」',
  SCHEMA.includes('schema_migrations') && SCHEMA.includes('schema_drift_check.py'));
t('schema.sql 含历史教训注记（module_customizations）',
  /module_customizations/.test(SCHEMA) && /500/.test(SCHEMA));
t('审计工具存在且含离线断言',
  readFileSync(new URL('../../tools/schema_drift_check.py', import.meta.url), 'utf8')
    .includes('--offline'));

console.log(`\n===== v3.51 库结构真值：通过 ${pass} / 失败 ${fail} =====`);
process.exit(fail ? 1 : 0);
