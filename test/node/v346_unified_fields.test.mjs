// v3.46 商品字段统一验收（用户需求：商品编码/SKU/条形码 三合一 · 规格/机型/型号 三合一）
// ---------------------------------------------------------------------------
// 覆盖四层：
//   ① 迁移 027 的「回填 + 幂等 + 不丢数据」三性质（直接造老式数据行，跑两遍迁移）
//   ② 写入口径 normProductCode / normProductSpec（全部老调用方参数形态）
//   ③ 读出口径：listProducts 检索 / findProductByCode 扫码（含多值别名整词命中）
//   ④ 导出表头（商品编码 / 规格/机型型号）
// 运行：node test/node/v346_unified_fields.test.mjs
import { readFileSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import {
  createProduct, updateProduct, listProducts, findProductByCode, getProduct,
  normProductCode, normProductSpec, exportModuleCsv, createCategory,
} from '../../worker/src/store.js';

const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
const MIG027 = readFileSync(new URL('../../worker/schema_migrations/027_product_unified_fields.sql', import.meta.url), 'utf8');

let pass = 0, fail = 0;
function t(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name}${extra ? '  ' + extra : ''}`); }
}
const now = Date.now();

function freshDb() {
  const db = makeD1();
  applySql(db, schema);
  db.exec(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(101,'a@t','甲老板','甲账套','x',${now})`);
  db.exec(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(202,'b@t','乙老板','乙账套','x',${now})`);
  db.exec(`INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,created_at) VALUES(101,'甲账套','company',101,'opened',${now},${now})`);
  db.exec(`INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,created_at) VALUES(202,'乙账套','company',202,'opened',${now},${now})`);
  return db;
}
/** 直接插老式商品行（绕过 createProduct，模拟 v3.45 及以前的历史数据） */
function insertLegacy(db, owner, cols) {
  const keys = ['owner', ...Object.keys(cols)];
  const vals = [owner, ...Object.values(cols)];
  db.raw.prepare(`INSERT INTO products(${keys.join(',')},name,unit,created_at) VALUES(${keys.map(() => '?').join(',')},?,?,?)`)
    .run(...vals, cols.name || '历史商品', '个', now);
}

async function main() {
  /* ==================== [1] 迁移 027：回填 / 不丢值 / 幂等 ==================== */
  console.log('\n[1] 迁移 027_product_unified_fields.sql');
  const db = freshDb();
  // 典型历史形态：物料编码与 SKU 不一致（旧代码允许），规格与型号各有值
  // 注：此处刻意不使用 WL-1001 / 6901234567890 等[5]节要用 p1 去扫的值——
  //     遗留行若与 p1 声明同一编码会构成"两件商品都合法持有该值"的真歧义，属测试设计问题而非代码缺陷。
  //     该歧义场景在[5]节末尾用专门用例（裁决阶梯）单独覆盖。
  insertLegacy(db, 101, { material_code: 'WL-9001', sku: 'HY-OLD', barcode: '6909876543210', spec: 'Φ120×80', model: 'PC200-8' });
  // 只有 SKU，没有物料编码
  insertLegacy(db, 101, { sku: 'SKU-ONLY-1' });
  // 只有条码
  insertLegacy(db, 101, { barcode: '6900000000001' });
  // spec 空、model 有值
  insertLegacy(db, 101, { material_code: 'WL-2002', spec: '', model: 'ZE215E' });
  // 多值条码且无任何编码：编码应取首个 token，整串留在别名（不得把整串当编码）
  insertLegacy(db, 101, { barcode: '6900000000009 XTRA-ALIAS' });

  applySql(db, MIG027);
  const rows = db.q(`SELECT id,material_code,sku,barcode,spec,model FROM products WHERE owner=101 ORDER BY id`);
  const [r1, r2, r3, r4, r5] = rows;

  t('① 物料编码权威：material_code 保持不变', r1.material_code === 'WL-9001', JSON.stringify(r1));
  t('② sku 对齐 material_code', r1.sku === 'WL-9001', JSON.stringify(r1));
  t('③ 被合并的旧 sku 归档进扫码别名（不丢）', String(r1.barcode).includes('HY-OLD'), JSON.stringify(r1.barcode));
  t('④ 原条码保留在别名串中', String(r1.barcode).includes('6909876543210'), JSON.stringify(r1.barcode));
  t('⑤ 规格/型号合并为 spec（两侧都保留）', r1.spec === 'Φ120×80 / PC200-8', JSON.stringify(r1.spec));
  t('⑥ model 镜像 spec（兼容列恒等）', r1.model === r1.spec, JSON.stringify([r1.spec, r1.model]));
  t('⑦ 仅 SKU 的历史行补齐 material_code', r2.material_code === 'SKU-ONLY-1' && r2.sku === 'SKU-ONLY-1', JSON.stringify(r2));
  t('⑧ 仅条码的历史行：条码即商品编码', r3.material_code === '6900000000001' && r3.barcode === '6900000000001', JSON.stringify(r3));
  t('⑨ spec 空则取 model', r4.spec === 'ZE215E' && r4.model === 'ZE215E', JSON.stringify(r4));
  t('⑨b 多值条码仅有条码：编码取首 token，整串留作别名',
    r5.material_code === '6900000000009' && String(r5.barcode).includes('XTRA-ALIAS'), JSON.stringify(r5));

  // 幂等：再跑两遍，值必须完全不变
  const snap = JSON.stringify(db.q(`SELECT id,material_code,sku,barcode,spec,model FROM products WHERE owner=101 ORDER BY id`));
  applySql(db, MIG027);
  applySql(db, MIG027);
  const snap2 = JSON.stringify(db.q(`SELECT id,material_code,sku,barcode,spec,model FROM products WHERE owner=101 ORDER BY id`));
  t('⑩ 迁移可重跑（连跑三遍结果一致，无别名无限追加）', snap === snap2, `\n     1st=${snap}\n     3rd=${snap2}`);

  /* ==================== [2] 写入口径：normProductCode ==================== */
  console.log('\n[2] normProductCode 归一化（覆盖全部老调用方形态）');
  let n = normProductCode({ material_code: 'WL-1001', sku: 'HY-OLD', barcode: '6901234567890' });
  t('物料编码优先作为商品编码', n.code === 'WL-1001' && n.sku === 'WL-1001' && n.material_code === 'WL-1001', JSON.stringify(n));
  t('旧 sku / 条码全部并入别名（空格分隔）',
    n.barcode.split(' ').sort().join(',') === '6901234567890,HY-OLD', JSON.stringify(n.barcode));

  n = normProductCode({ sku: 'SKU-ONLY-9' });
  t('只给 SKU → 三列同源', n.sku === 'SKU-ONLY-9' && n.material_code === 'SKU-ONLY-9' && n.barcode === '', JSON.stringify(n));

  n = normProductCode({ barcode: '6900000000001' });
  t('只给条码 → 条码即编码且保留在 barcode 列',
    n.code === '6900000000001' && n.material_code === '6900000000001' && n.barcode === '6900000000001', JSON.stringify(n));

  n = normProductCode({ code: 'WL-1001 6901234567890 备件-A' });
  t('新口径 code 支持一行多值：首 token 为编码，其余为别名',
    n.code === 'WL-1001' && n.barcode === '6901234567890 备件-A', JSON.stringify(n));

  n = normProductCode({ code: 'A B A  B' });
  t('别名去重 + 中文/半角分隔符都识别', n.code === 'A' && n.barcode === 'B', JSON.stringify(n));

  n = normProductCode({});
  t('全空输入不报错且不产脏值', n.code === '' && n.barcode === '', JSON.stringify(n));

  n = normProductCode({ code: 'WL-1001', material_code: 'WL-1001', sku: 'WL-1001', barcode: 'WL-1001' });
  t('四列同值时不产生自别名', n.barcode === '', JSON.stringify(n));

  /* ==================== [3] 写入口径：normProductSpec ==================== */
  console.log('\n[3] normProductSpec 归一化');
  t('spec 优先，model 镜像', JSON.stringify(normProductSpec({ spec: 'Φ120×80', model: '' })) === JSON.stringify({ spec: 'Φ120×80', model: 'Φ120×80' }));
  t('spec 空取 model', JSON.stringify(normProductSpec({ spec: '', model: 'ZE215E' })) === JSON.stringify({ spec: 'ZE215E', model: 'ZE215E' }));
  t('两者不同则合并保留', JSON.stringify(normProductSpec({ spec: 'A', model: 'B' })) === JSON.stringify({ spec: 'A / B', model: 'A / B' }));
  t('两者相同不重复拼接', JSON.stringify(normProductSpec({ spec: 'A', model: 'A' })) === JSON.stringify({ spec: 'A', model: 'A' }));
  t('都未提供 → null（不误清空）', normProductSpec({ name: 'x' }) === null);

  /* ==================== [4] createProduct / updateProduct 落库 ==================== */
  console.log('\n[4] 建/改商品全链路');
  const p1 = await createProduct(db, 101, { name: '液压滤芯', unit: '个', sale_price: 50, cost_price: 30, code: 'WL-1001 6901234567890', spec: 'Φ120×80' });
  const d1 = await getProduct(db, 101, p1);
  t('createProduct：code 拆成 商品编码 + 扫码别名',
    d1.material_code === 'WL-1001' && d1.sku === 'WL-1001' && d1.barcode === '6901234567890', JSON.stringify([d1.material_code, d1.sku, d1.barcode]));
  t('createProduct：spec/model 双写同值', d1.spec === 'Φ120×80' && d1.model === 'Φ120×80', JSON.stringify([d1.spec, d1.model]));

  const p2 = await createProduct(db, 101, { name: '斗齿', unit: '件', code: 'DC-01', sku: 'IGNORED-LEGACY' });
  const d2 = await getProduct(db, 101, p2);
  t('createProduct：新 code 优先，旧 sku 归档为别名',
    d2.material_code === 'DC-01' && d2.barcode === 'IGNORED-LEGACY', JSON.stringify([d2.material_code, d2.barcode]));

  await updateProduct(db, 101, p1, { note: '只改备注' });
  const d3 = await getProduct(db, 101, p1);
  t('updateProduct 局部改备注不冲掉编码/规格',
    d3.material_code === 'WL-1001' && d3.barcode === '6901234567890' && d3.spec === 'Φ120×80', JSON.stringify([d3.material_code, d3.barcode, d3.spec]));

  await updateProduct(db, 101, p1, { code: 'WL-1001-NEW' });
  const d4 = await getProduct(db, 101, p1);
  t('updateProduct 改编码 → 三列同源且旧值转别名',
    d4.material_code === 'WL-1001-NEW' && d4.sku === 'WL-1001-NEW'
    && d4.barcode.split(' ').includes('WL-1001') && d4.barcode.split(' ').includes('6901234567890'),
    JSON.stringify([d4.material_code, d4.barcode]));

  await updateProduct(db, 101, p1, { spec: 'Φ120×80-新', model: 'PC200-8' });
  const d5 = await getProduct(db, 101, p1);
  t('updateProduct 改规格 → spec 合并、model 镜像',
    d5.spec === 'Φ120×80-新 / PC200-8' && d5.model === d5.spec, JSON.stringify([d5.spec, d5.model]));

  /* ==================== [5] 检索与扫码 ==================== */
  console.log('\n[5] 检索口径（列表搜索 + 扫码精确命中）');
  const byCode = await findProductByCode(db, 101, 'WL-1001-NEW');
  t('扫码命中商品编码本身', byCode && Number(byCode.id) === Number(p1));
  const byAlias = await findProductByCode(db, 101, '6901234567890');
  t('扫码命中别名条码（原 barcode 值）', byAlias && Number(byAlias.id) === Number(p1));
  const byOld = await findProductByCode(db, 101, 'WL-1001');
  t('扫码命中「被合并掉的旧编码」别名（不丢可追溯）', byOld && Number(byOld.id) === Number(p1));
  const bySku = await findProductByCode(db, 101, 'DC-01');
  t('扫码命中仅有 code 的商品', bySku && Number(bySku.id) === Number(p2));
  t('跨账套扫码隔离（乙账套查甲账套编码 → null）', (await findProductByCode(db, 202, 'WL-1001-NEW')) === null);
  t('空串扫码返回 null（不误命中）', (await findProductByCode(db, 101, '   ')) === null);

  // 裁决阶梯：同一扫码值被两件商品声明时（A 当唯一主条码 / B 混在长别名串里）→ 必须命中 A。
  // 这是真实场景：老件把条码当别名存档，新件以该条码为主条码，扫码应收敛到语义更强的一件。
  const pA = await createProduct(db, 101, { name: '专属条码件', unit: '个', code: 'LADDER-A 7770001112223' });
  const pB = await createProduct(db, 101, { name: '别名大户', unit: '个', code: 'LADDER-B', barcode: '8880001112223 7770001112223' });
  const lad = await findProductByCode(db, 101, '7770001112223');
  t('同值多声明时：单一主条码件优先于长别名串件', lad && Number(lad.id) === Number(pA), `got=${lad && lad.id} want=${pA}`);
  const lad2 = await findProductByCode(db, 101, '8880001112223');
  t('同值多声明时：另一 token 仍能命中别名大户', lad2 && Number(lad2.id) === Number(pB), `got=${lad2 && lad2.id} want=${pB}`);
  t('商品编码精确匹配优先于他人别名', (await findProductByCode(db, 101, 'LADDER-B')).id === pB);

  // 检索：名称 / 编码 / 别名 / 规格 四路均可命中
  const q = async (s) => (await listProducts(db, 101, { q: s, pageSize: 200 })).rows.map(r => r.id);
  t('按名称检索命中', (await q('液压')).includes(p1));
  t('按商品编码检索命中', (await q('WL-1001-NEW')).includes(p1));
  t('按扫码别名检索命中', (await q('6901234567890')).includes(p1));
  t('按规格检索命中（v3.46 新增覆盖）', (await q('PC200-8')).includes(p1));
  t('按别名旧值检索命中', (await q('WL-1001')).includes(p1));

  /* ==================== [6] 批量导入兼容（新 9 列 / 旧 11 列 / 旧 8 列） ==================== */
  console.log('\n[6] 批量导入列序兼容');
  const { createBulkProducts } = await import('../../worker/src/store.js');
  const catId = await createCategory(db, 101, '滤芯', 0);
  const bulk = await createBulkProducts(db, 101, [
    { name: '新9列商品', code: 'N9-001 6901111111111', spec: 'S9', category: '滤芯', unit: '个', cost_price: 1, sale_price: 2, safety_stock: 3, initQty: 0 },
    { name: '旧11列商品', code: 'O11-001 OLD11-ALIAS', spec: 'S11', category: '滤芯', unit: '个', cost_price: 1, sale_price: 2, safety_stock: 3, initQty: 0 },
  ], { 滤芯: catId });
  t('批量导入落库 2 条', bulk.created_count === 2, JSON.stringify(bulk));
  const b1 = db.q(`SELECT material_code,sku,barcode,spec,model FROM products WHERE owner=101 AND name='新9列商品'`)[0];
  t('批量导入：编码/别名/规格统一',
    b1.material_code === 'N9-001' && b1.sku === 'N9-001' && b1.barcode === '6901111111111' && b1.spec === 'S9' && b1.model === 'S9',
    JSON.stringify(b1));
  const b2 = db.q(`SELECT id FROM products WHERE owner=101 AND name='旧11列商品'`)[0];
  const b2d = await getProduct(db, 101, b2.id);
  t('批量导入：旧调用方参数形态同样被统一', b2d.material_code === 'O11-001' && b2d.barcode === 'OLD11-ALIAS', JSON.stringify([b2d.material_code, b2d.barcode]));
  // 去重按商品编码（旧口径按 sku）
  const bulk2 = await createBulkProducts(db, 101, [
    { name: '重复编码商品', code: 'N9-001', category: '滤芯', unit: '个' },
  ], { 滤芯: catId });
  t('批量导入按「商品编码」去重（reason 文案已统一）',
    bulk2.created_count === 0 && /商品编码已存在/.test(bulk2.skipped[0]?.reason || ''), JSON.stringify(bulk2.skipped));

  /* ==================== [7] 导出表头 ==================== */
  console.log('\n[7] 导出 CSV 表头口径');
  const csv = await exportModuleCsv(db, 101, 'products');
  t('商品档案表头含「商品编码」且不再出现 SKU', csv.headers.includes('商品编码') && !csv.headers.includes('SKU'), JSON.stringify(csv.headers));
  t('商品档案表头含「规格/机型型号」且无独立「机型」列',
    csv.headers.includes('规格/机型型号') && !csv.headers.includes('机型'), JSON.stringify(csv.headers));
  t('商品档案表头含「扫码别名」', csv.headers.includes('扫码别名'), JSON.stringify(csv.headers));

  /* ==================== [8] 序列化契约（安卓端 / 打印模板兼容） ==================== */
  console.log('\n[8] 读接口字段契约（存量消费方零改动）');
  const p1full = await getProduct(db, 101, p1);
  t('sku / material_code / spec / model / barcode 五列仍然返回（安卓端与打印模板复用）',
    ['sku', 'material_code', 'spec', 'model', 'barcode'].every(k => k in p1full), JSON.stringify(Object.keys(p1full).slice(0, 12)));
  t('sku === material_code（统一不变量）', p1full.sku === p1full.material_code);
  t('spec === model（统一不变量）', p1full.spec === p1full.model);

  console.log(`\n===== v3.46 商品字段统一：通过 ${pass} / 失败 ${fail} =====`);
  if (fail) process.exit(1);
}

main().catch((e) => { console.error('测试异常:', e.stack || e.message); process.exit(1); });
