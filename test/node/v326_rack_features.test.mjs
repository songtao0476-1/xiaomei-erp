// v3.26 货位管理增强 + 标签尺寸 + 行业模块匹配：后端核心单测
// 运行：node --experimental-sqlite test/node/v326_rack_features.test.mjs
import { readFileSync, readdirSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import {
  createWarehouse, createProduct, adjustInventory,
  listRacks, autoRack, setRack,
  rackView, updateRack, batchUpdateRacks, deleteRack, batchDeleteRacks,
  importRacks, rackStats, parseRackCode, formatRackCode, getRackRule, setRackRule,
  MODULES, MODULE_IDS, featuresForIndustry, disabledForIndustry,
  getWorkspaceFeatures, setWorkspaceFeatures, seedWorkspaceByIndustry,
} from '../../worker/src/store.js';

const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
let pass = 0, fail = 0;
function t(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} ${extra}`); }
}
const near = (a, b, eps = 0.01) => Math.abs(Number(a) - Number(b)) < eps;

async function main() {
  const db = makeD1();
  applySql(db, schema);
  const migDir = new URL('../../worker/schema_migrations/', import.meta.url);
  for (const f of readdirSync(migDir).filter(x => x.endsWith('.sql')).sort()) applySql(db, readFileSync(new URL(f, migDir), 'utf8'));

  const owner = 3260;
  const now = Date.now();
  db.exec(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(${owner},'r@t','货位','商户','x',${now})`);
  // 账套（features/rack_rule 走 workspaces 行）
  db.raw.prepare(`INSERT INTO workspaces(id,name,type,owner_user_id,status,industry,created_at) VALUES(?,?,?,?,?,?,?)`)
    .run(owner, '测试账套', 'company', owner, 'opened', '工程机械', now);

  const wh1 = await createWarehouse(db, owner, '中心库');
  const wh2 = await createWarehouse(db, owner, '服务站库房');
  const p1 = await createProduct(db, owner, { name: '液压滤芯', unit: '个', cost_price: 120, sale_price: 200, material_code: 'MC-HY001', sku: 'HY001' });
  const p2 = await createProduct(db, owner, { name: '斗齿', unit: '个', cost_price: 80, sale_price: 150, barcode: '6901234567890' });
  const p3 = await createProduct(db, owner, { name: '机油桶', unit: '桶', cost_price: 300, sale_price: 420 });
  await adjustInventory(db, owner, p1, wh1, 20);
  await adjustInventory(db, owner, p2, wh1, 60);
  await adjustInventory(db, owner, p3, wh2, 8);

  /* ============ [1] 货位编码规则 ============ */
  console.log('\n[1] 货位编码规则（默认向后兼容 + 自定义）');
  const defRule = await getRackRule(db, owner);
  t('默认规则 = {prefix:"",sep:"-",pad:0}', defRule.prefix === '' && defRule.sep === '-' && defRule.pad === 0, JSON.stringify(defRule));
  t('默认格式化 A-1-2-3（与历史 rack_code 一致）', formatRackCode(defRule, 'A', 1, 2, 3) === 'A-1-2-3', formatRackCode(defRule, 'A', 1, 2, 3));

  const r2 = await setRackRule(db, owner, { prefix: 'WH', sep: '-', pad: 2 });
  t('pad=2 补零 → WH-A-01-02-03', formatRackCode(r2, 'a', 1, 2, 3) === 'WH-A-01-02-03', formatRackCode(r2, 'a', 1, 2, 3));
  t('无分隔符 → ABC010203', formatRackCode({ prefix: '', sep: '', pad: 2 }, 'A', 1, 2, 3) === 'A010203', formatRackCode({ prefix: '', sep: '', pad: 2 }, 'A', 1, 2, 3));
  t('规则持久化读回一致', JSON.stringify(await getRackRule(db, owner)) === JSON.stringify(r2), JSON.stringify(await getRackRule(db, owner)));

  console.log('\n[2] 货位码解析（parseRackCode 往返）');
  const parsed = parseRackCode(r2, 'WH-A-01-02-03');
  t('解析 WH-A-01-02-03 → {A,1,2,3}', parsed && parsed.zone === 'A' && parsed.row === 1 && parsed.col === 2 && parsed.level === 3, JSON.stringify(parsed));
  t('解析默认码 A-1-2-3', JSON.stringify(parseRackCode(defRule, 'A-1-2-3')) === JSON.stringify({ zone: 'A', row: 1, col: 2, level: 3 }), JSON.stringify(parseRackCode(defRule, 'A-1-2-3')));
  t('非法码返回 null（段数不足）', parseRackCode(defRule, 'A-1-2') === null);
  t('非法码返回 null（区非字母）', parseRackCode(defRule, '1-1-2-3') === null);
  t('非法码返回 null（数字 0）', parseRackCode(defRule, 'A-0-2-3') === null);
  t('空串返回 null', parseRackCode(defRule, '') === null);

  // 复位为默认规则，后续按默认码断言
  await setRackRule(db, owner, { prefix: '', sep: '-', pad: 0 });

  /* ============ [3] 排布 / 货位列表 ============ */
  console.log('\n[3] 自动排布 + listRacks 返回新列');
  const ar = await autoRack(db, owner, {});
  t('自动排布 3 个货品', ar.assigned === 3, JSON.stringify(ar));
  const lr = await listRacks(db, owner, {});
  t('listRacks 返回 3 行且有 rack_code', lr.length === 3 && lr.every(r => !!r.rack_code), JSON.stringify(lr.map(r => r.rack_code)));
  t('listRacks 带 rack_id / status / capacity', lr.every(r => r.rack_id && r.status === 'normal' && Number(r.capacity) === 0));

  /* ============ [4] rackView 货位管理视图 ============ */
  console.log('\n[4] rackView（含未排布 + 商品字段）');
  const rv = await rackView(db, owner, {});
  t('rackView 返回 3 行', rv.rows.length === 3, String(rv.rows.length));
  t('rackView 回带 rack_rule', rv.rule && rv.rule.sep === '-');
  t('rackView 行含 material_code / barcode', rv.rows.some(r => r.material_code === 'MC-HY001') && rv.rows.some(r => r.barcode === '6901234567890'));
  const rvWh1 = await rackView(db, owner, { warehouseId: wh1 });
  t('按仓过滤只余中心库 2 行', rvWh1.rows.length === 2, String(rvWh1.rows.length));
  const rvQ = await rackView(db, owner, { q: '滤芯' });
  t('关键词过滤命中 1 行', rvQ.rows.length === 1 && rvQ.rows[0].name === '液压滤芯', String(rvQ.rows.length));

  /* ============ [5] 编辑货位 + 冲突检测 ============ */
  console.log('\n[5] updateRack 编辑 + 冲突检测');
  const row1 = rv.rows.find(r => r.product_id === p1);
  const row2 = rv.rows.find(r => r.product_id === p2);
  const up1 = await updateRack(db, owner, row1.rack_id, { label: '整机重件区', capacity: 50, note: '靠窗避光' });
  t('编辑别名/容量/备注成功', up1.ok === true, JSON.stringify(up1));
  const afterUp = (await rackView(db, owner, {})).rows.find(r => r.product_id === p1);
  t('别名已写入', afterUp.label === '整机重件区', afterUp.label);
  t('容量已写入 50', near(afterUp.capacity, 50));
  const conf = await updateRack(db, owner, row1.rack_id, { zone: row2.zone, row: row2.row, col: row2.col, level: row2.level });
  t('移到已占用格被拒(slot_taken)', conf.error === 'slot_taken' && conf.taken_by === '斗齿', JSON.stringify(conf));
  const upSt = await updateRack(db, owner, row1.rack_id, { status: 'disabled' });
  t('停用货位成功', upSt.ok && upSt.id === row1.rack_id);
  t('停用后 status=disabled', (await rackView(db, owner, {})).rows.find(r => r.product_id === p1).status === 'disabled');
  const rvDis = await rackView(db, owner, { status: 'disabled' });
  t('按状态过滤命中 1 行', rvDis.rows.length === 1, String(rvDis.rows.length));
  const up404 = await updateRack(db, owner, 999999, { label: 'x' });
  t('不存在货位返回 not_found', up404.error === 'not_found');

  /* ============ [6] 批量编辑 ============ */
  console.log('\n[6] batchUpdateRacks 批量编辑');
  const allIds = (await rackView(db, owner, {})).rows.map(r => r.rack_id);
  const bu = await batchUpdateRacks(db, owner, allIds, { label: 'A区', capacity: 100, status: 'normal' });
  t('批量更新 3 条', bu.ok && bu.updated === 3, JSON.stringify(bu));
  const afterBatch = (await rackView(db, owner, {})).rows;
  t('全部 label=A区', afterBatch.every(r => r.label === 'A区'));
  t('全部 status 复位 normal', afterBatch.every(r => r.status === 'normal'));
  const buEmpty = await batchUpdateRacks(db, owner, [], { label: 'x' });
  t('空 ids 返回 empty', buEmpty.error === 'empty');
  // 批内冲突：同仓 2 条都改到同一格 → 只应成功 1 条（不同仓同格位互不影响）
  const wh1Ids = (await rackView(db, owner, { warehouseId: wh1 })).rows.map(r => r.rack_id);
  const buMoved = await batchUpdateRacks(db, owner, wh1Ids, { zone: 'Z', row: 9, col: 9, level: 1 });
  t('批内同格冲突只成功 1 条', buMoved.updated === 1 && buMoved.skipped.length === 1 && buMoved.skipped[0].reason === 'batch_conflict', JSON.stringify(buMoved));
  // 跨仓同格位：不同仓各取一条改到同一格位 → 互不冲突（货架按仓独立）
  const oneEach = [
    (await rackView(db, owner, { warehouseId: wh1 })).rows[0].rack_id,
    (await rackView(db, owner, { warehouseId: wh2 })).rows[0].rack_id,
  ];
  const crossWh = await batchUpdateRacks(db, owner, oneEach, { zone: 'Y', row: 8, col: 2, level: 1 });
  t('跨仓同格位不冲突（各仓独立货架）', crossWh.updated === 2 && crossWh.skipped.length === 0, JSON.stringify(crossWh));

  /* ============ [7] 批量导入 ============ */
  console.log('\n[7] importRacks 批量导入（按物料编码/SKU/条码/名称匹配）');
  await batchUpdateRacks(db, owner, allIds, { zone: 'A', row: 1, col: 1, level: 1 });
  // 清空后排布记录，验证「新建」路径；先记住 p1/p2 的 rack_id
  const imRes = await importRacks(db, owner, [
    { key: 'MC-HY001', rack_code: 'B-2-3-4', label: '导入位1', capacity: 66 },     // 物料编码
    { key: '6901234567890', zone: 'B', row: 2, col: 3, level: 5 },                  // 条码 + 分段
    { key: '机油桶', rack_code: 'C-1-1-1' },                                        // 名称（分仓 wh2）
    { key: '不存在的货', rack_code: 'D-1-1-1' },                                    // 商品不存在
    { key: 'MC-HY001', rack_code: 'BADCODE' },                                      // 货位码非法
  ], {});
  t('导入成功 3 条（更新 3）', imRes.ok && (imRes.updated + imRes.created) === 3, JSON.stringify(imRes));
  t('导入错误 2 条', imRes.errors.length === 2, JSON.stringify(imRes.errors));
  t('商品不存在被识别', imRes.errors.some(e => e.reason === 'product_not_found'));
  t('货位码非法被识别', imRes.errors.some(e => e.reason === 'bad_slot'));
  const afterImp = (await rackView(db, owner, {})).rows;
  const ip1 = afterImp.find(r => r.product_id === p1);
  t('p1 货位更新为 B-2-3-4', ip1.rack_code === 'B-2-3-4', ip1.rack_code);
  t('p1 别名与容量已导入', ip1.label === '导入位1' && near(ip1.capacity, 66), JSON.stringify({ l: ip1.label, c: ip1.capacity }));
  t('p3（机油桶，服务站仓）货位 C-1-1-1', afterImp.find(r => r.product_id === p3).rack_code === 'C-1-1-1');

  /* ============ [8] 统计 / 删除 ============ */
  console.log('\n[8] rackStats + 删除');
  const st = await rackStats(db, owner, {});
  t('stats.placed = 3', st.placed === 3, JSON.stringify(st));
  t('stats.total = 96（1区×4排×6列×4层）', st.total === 96, String(st.total));
  t('stats.free = 93', st.free === 93, String(st.free));
  t('stats.unplaced_products = 0', st.unplaced_products === 0, String(st.unplaced_products));
  const d1 = await deleteRack(db, owner, afterImp.find(r => r.product_id === p2).rack_id);
  t('删除单条成功', d1.ok === true);
  t('删除后剩 2 条排布', (await rackStats(db, owner, {})).placed === 2);
  const bd = await batchDeleteRacks(db, owner, afterImp.filter(r => r.product_id !== p2).map(r => r.rack_id));
  t('批量删除 2 条', bd.ok && bd.deleted === 2, JSON.stringify(bd));
  t('清空后 placed=0 且 unplaced=3', (await rackStats(db, owner, {})).placed === 0 && (await rackStats(db, owner, {})).unplaced_products === 3);

  /* ============ [9] 行业 → 功能模块匹配 ============ */
  console.log('\n[9] 行业特性自动匹配功能模块');
  t('MODULES 覆盖 23 个模块', MODULE_IDS.length === 23, String(MODULE_IDS.length));
  t('MODULES 含 racks 货位管理', MODULE_IDS.includes('racks'));
  const engFeat = featuresForIndustry('工程机械');
  t('工程机械 = 全模块（含 machines/models/service）', engFeat.length === MODULE_IDS.length && engFeat.includes('machines') && engFeat.includes('models'), String(engFeat.length));
  t('工程机械无禁用项', disabledForIndustry('工程机械').length === 0);
  const foodFeat = featuresForIndustry('餐饮');
  t('餐饮禁用 machines/models/service/wreport/racks', ['machines', 'models', 'service', 'wreport', 'racks'].every(x => !foodFeat.includes(x)), JSON.stringify(foodFeat));
  // v3.28：餐饮现默认再关会计总账五件套（无凭证则其余无意义），故改验「进销存仍在、总账已关」
  t('餐饮保留 商品/采购/销售/库存，关闭会计总账', ['products', 'purchase', 'sale', 'inventory'].every(x => foodFeat.includes(x)) && ['vouchers', 'accounts', 'ledger', 'balances', 'bsheet'].every(x => !foodFeat.includes(x)), JSON.stringify(foodFeat));
  const ecomFeat = featuresForIndustry('电商');
  t('电商禁用 machines/models/service', ['machines', 'models', 'service'].every(x => !ecomFeat.includes(x)), JSON.stringify(ecomFeat));
  t('未知行业 → 其他（保守模板）', JSON.stringify(featuresForIndustry('不存在的行业')) === JSON.stringify(featuresForIndustry('其他')));
  t('每行业模板模块数 ≤ 总数且无重复', ['工程机械', '汽配维修', '整车销售', '五金建材', '家居家装', '家电数码', '医药药械', '食品生鲜', '餐饮', '超市便利', '服装鞋帽', '珠宝饰品', '图书文具', '化工塑料', '印刷包装', '农产品农资', '物流仓储', '电商', '批发零售', '其他'].every(k => { const a = featuresForIndustry(k); return a.length <= MODULE_IDS.length && new Set(a).size === a.length; }));

  /* ============ [10] 账套模块开关读写 ============ */
  console.log('\n[10] getWorkspaceFeatures / setWorkspaceFeatures');
  // 先清空 features 模拟「老账套」
  db.raw.prepare(`UPDATE workspaces SET features=NULL WHERE id=?`).run(owner);
  const f0 = await getWorkspaceFeatures(db, owner);
  t('未配置 → all=true（全开，向后兼容）', f0.all === true && f0.enabled.length === MODULE_IDS.length, JSON.stringify({ all: f0.all, n: f0.enabled.length }));
  t('未配置 → features=null', f0.features === null);

  const f1 = await setWorkspaceFeatures(db, owner, featuresForIndustry('餐饮'));
  // v3.28：餐饮启用模块数 = 23 - (machines/models/service + wreport + racks + 会计5件) = 23 - 9 = 14
  t('按餐饮写入成功', f1.all === false && f1.enabled.length === MODULE_IDS.length - disabledForIndustry('餐饮').length, String(f1.enabled.length));
  t('写入后读回一致', JSON.stringify((await getWorkspaceFeatures(db, owner)).enabled) === JSON.stringify(f1.enabled));
  const f2 = await setWorkspaceFeatures(db, owner, ['products', 'sale', 'inventory']);
  t('仅启用 3 模块', f2.enabled.length === 3 && f2.disabled.length === MODULE_IDS.length - 3, JSON.stringify({ e: f2.enabled.length, d: f2.disabled.length }));
  const f3 = await setWorkspaceFeatures(db, owner, ['*']);
  t('传 ["*"] 恢复全开（features=null）', f3.all === true && f3.features === null);
  const f4 = await setWorkspaceFeatures(db, owner, MODULE_IDS);
  t('全选 23 项 → 存 null（全开语义）', f4.all === true && f4.features === null);
  const f5 = await setWorkspaceFeatures(db, owner, ['不存在的模块', 'products']);
  t('非法模块 id 被过滤', f5.enabled.length === 1 && f5.enabled[0] === 'products', JSON.stringify(f5.enabled));
  const f6 = await setWorkspaceFeatures(db, owner, []);
  t('空数组 → 全开（防误清空）', f6.all === true);

  /* ============ [11] 行业种子仍可用（回归 v3.20） ============ */
  console.log('\n[11] 行业种子回归（v3.20 不回归）');
  const owner2 = 3261;
  db.exec(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(${owner2},'s@t','种子','商户','x',${Date.now()})`);
  db.raw.prepare(`INSERT INTO workspaces(id,name,type,owner_user_id,status,industry,created_at) VALUES(?,?,?,?,?,?,?)`)
    .run(owner2, '种子账套', 'company', owner2, 'initial', '工程机械', Date.now());
  const seedRes = await seedWorkspaceByIndustry(db, owner2, '工程机械');
  t('工程机械种子预置 6 分类/2 仓库', seedRes.categories.length === 6 && seedRes.warehouses.length === 2, JSON.stringify({ c: seedRes.categories.length, w: seedRes.warehouses.length }));
  const whs = db.raw.prepare(`SELECT name, kind, code FROM warehouses WHERE owner=? ORDER BY id`).all(owner2);
  t('中心库 hub + 服务站 station', whs[0].kind === 'hub' && whs[1].kind === 'station', JSON.stringify(whs));
  const seed2 = await seedWorkspaceByIndustry(db, owner2, '工程机械');
  t('幂等：二次执行不重复预置', seed2.categories.length === 0 && seed2.warehouses.length === 0);

  console.log(`\n===== v3.26 货位与模块开关测试：通过 ${pass} / 失败 ${fail} =====\n`);
  if (fail) process.exit(1);
}

main().catch(e => { console.error(e); process.exit(1); });
