// v3.29 模块化 + 定制化：自定义字段 + 模块重命名/排序/分组重命名
// 运行：node --experimental-sqlite test/node/v329_custom_module.test.mjs
import { readFileSync, readdirSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import {
  createProduct, createParty,
  listCustomFieldDefs, listAllCustomFieldDefs, upsertCustomFieldDef, deleteCustomFieldDef,
  getEntityAttrsBulk, setEntityAttrs, attachExtraFields,
  getModuleCustomization, setModuleCustomization, applyModuleCustomization,
  MODULES, MODULE_IDS,
} from '../../worker/src/store.js';

const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
let pass = 0, fail = 0;
function t(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} ${extra}`); }
}

async function main() {
  const db = makeD1();
  applySql(db, schema);
  const migDir = new URL('../../worker/schema_migrations/', import.meta.url);
  for (const f of readdirSync(migDir).filter(x => x.endsWith('.sql')).sort()) applySql(db, readFileSync(new URL(f, migDir), 'utf8'));

  const now = Date.now();
  for (const [id, name] of [[101, '甲账套'], [202, '乙账套']]) {
    db.exec(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(${id},'u${id}@t','老板${id}','${name}','x',${now})`);
    db.exec(`INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,industry,created_at) VALUES(${id},'${name}','company',${id},'opened',${now},'批发零售',${now})`);
    db.exec(`INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(${id},${id},'owner',${now})`);
  }

  /* ============ [1] 自定义字段定义：CRUD ============ */
  console.log('\n[1] 自定义字段定义 CRUD');
  let r;
  r = await upsertCustomFieldDef(db, 101, 'product', { key: 'warranty_months', label: '保修月数', type: 'int', required: true, show_in_list: true });
  t('创建 保修月数(int+必填+列表)', r.ok && !r.error, JSON.stringify(r));
  r = await upsertCustomFieldDef(db, 101, 'product', { key: 'color', label: '颜色', type: 'select', options: ['红', '蓝', '黑'], show_in_list: true });
  t('创建 颜色(select+列表)', r.ok && !r.error, JSON.stringify(r));
  r = await upsertCustomFieldDef(db, 101, 'product', { key: 'batch_note', label: '批次备注', type: 'textarea' });
  t('创建 批次备注(textarea)', r.ok && !r.error, JSON.stringify(r));
  r = await upsertCustomFieldDef(db, 101, 'product', { key: 'launch_date', label: '上架日期', type: 'date' });
  t('创建 上架日期(date)', r.ok && !r.error, JSON.stringify(r));
  r = await upsertCustomFieldDef(db, 101, 'product', { key: 'is_promotion', label: '是否促销', type: 'bool', show_in_list: true });
  t('创建 是否促销(bool+列表)', r.ok && !r.error, JSON.stringify(r));
  r = await upsertCustomFieldDef(db, 101, 'customer', { key: 'level', label: '客户等级', type: 'select', options: ['A', 'B', 'C'] });
  t('创建 客户等级(customer)', r.ok && !r.error, JSON.stringify(r));

  r = await upsertCustomFieldDef(db, 101, 'product', { key: 'bad key', label: '坏', type: 'text' });
  t('key 不合法被拒', r.error === 'bad_key（仅 [a-z_] 开头，限 40 字符）', JSON.stringify(r));
  r = await upsertCustomFieldDef(db, 101, 'product', { key: 'foo', label: 'bar', type: 'money' });
  t('未知类型被拒', r.error === 'bad_type', JSON.stringify(r));
  r = await upsertCustomFieldDef(db, 101, 'product', { key: 'pick', label: '拣货位', type: 'select' });
  t('select 缺 options 被拒', r.error === 'select 需 options', JSON.stringify(r));
  r = await upsertCustomFieldDef(db, 101, 'notreal', { key: 'ill', label: '坏实体', type: 'text' });
  t('非法 entity_type 被拒', r.error === 'bad_entity_type', JSON.stringify(r));

  // 二次写入 label 修改（保留全部元信息）
  r = await upsertCustomFieldDef(db, 101, 'product', { key: 'warranty_months', label: '保修(月)', type: 'int', required: true, show_in_list: true });
  const defs = await listCustomFieldDefs(db, 101, 'product');
  const w0 = defs.find(d => d.key === 'warranty_months');
  t('二次写入=更新 label 同时保留 required=true', w0 && w0.label === '保修(月)' && w0.required === true, JSON.stringify(w0));

  /* ============ [2] 自定义字段值：类型校验 + 必填 + 跨账套隔离 ============ */
  console.log('\n[2] 自定义字段值：类型与必填与隔离');
  const pidA1 = await createProduct(db, 101, { name: '甲商品1' });
  const pidA2 = await createProduct(db, 101, { name: '甲商品2' });
  const pidB = await createProduct(db, 202, { name: '乙商品' });

  const defsA = await listCustomFieldDefs(db, 101, 'product');

  r = await setEntityAttrs(db, 101, 'product', pidA1, {
    warranty_months: 24, color: '红', batch_note: '首批', launch_date: '2026-09-11', is_promotion: true,
  }, defsA);
  t('甲商品1 写入有效值', r.ok, JSON.stringify(r));

  // 必填字段空值 → 应被拒（warranty_months 是 required=true）
  r = await setEntityAttrs(db, 101, 'product', pidA2, { warranty_months: '' }, defsA);
  t('空字符串 → 必填被拒', r && r.error && r.error.indexOf('必填') >= 0, JSON.stringify(r));

  // 类型错误
  r = await setEntityAttrs(db, 101, 'product', pidA1, { warranty_months: 'abc' }, defsA);
  t('数字字段传字符串被拒', r && r.error && r.error.indexOf('数字') >= 0, JSON.stringify(r));

  // select 越界
  r = await setEntityAttrs(db, 101, 'product', pidA1, { color: '绿' }, defsA);
  t('select 越界被拒', r && r.error && r.error.indexOf('不在选项内') >= 0, JSON.stringify(r));

  // 日期格式
  r = await setEntityAttrs(db, 101, 'product', pidA1, { launch_date: '今天' }, defsA);
  t('日期格式错被拒', r && r.error && r.error.indexOf('日期') >= 0, JSON.stringify(r));

  // 未知字段被忽略
  r = await setEntityAttrs(db, 101, 'product', pidA1, { unknown_key: 'x', color: '蓝' }, defsA);
  t('未知字段被忽略', r && r.ok, JSON.stringify(r));

  // 批量取回
  const bulk = await getEntityAttrsBulk(db, 101, 'product', [pidA1, pidA2]);
  t('bulk 拉回 pidA1 多个值（color 蓝+warranty 24+is_promo "1"）',
    bulk[pidA1] && bulk[pidA1].color === '蓝' && bulk[pidA1].warranty_months === 24 && bulk[pidA1].is_promotion === '1');
  t('bulk 拉回 pidA2 空值（无字段值）', !bulk[pidA2] || bulk[pidA2].color === undefined);

  // 跨账套隔离
  const bulkB = await getEntityAttrsBulk(db, 101, 'product', [pidB]);
  t('跨账套：拿不到乙商品的甲字段', !bulkB[pidB] || Object.keys(bulkB[pidB]).length === 0);

  r = await setEntityAttrs(db, 202, 'product', pidB, { warranty_months: 12 }, await listCustomFieldDefs(db, 202, 'product'));
  const cb = await getEntityAttrsBulk(db, 101, 'product', [pidB]);
  t('乙账套写入未传染到甲账套', !cb[pidB] || Object.keys(cb[pidB]).length === 0);

  /* ============ [3] attachExtraFields 列表注入 ============ */
  console.log('\n[3] attachExtraFields：列表注入');
  const rows = [
    { id: pidA1, name: '甲1', qty: 10 },
    { id: pidA2, name: '甲2', qty: 20 },
  ];
  const defsA2 = await listCustomFieldDefs(db, 101, 'product');
  const ex = await getEntityAttrsBulk(db, 101, 'product', [pidA1, pidA2]);
  const out = attachExtraFields(rows, defsA2, ex);
  t('attachExtraFields 注入 pidA1（warranty+color 都在 _extra）',
    out[0]._extra && out[0]._extra.warranty_months === 24 && out[0]._extra.color === '蓝');
  t('attachExtraFields 不注入未标记 show_in_list 的字段（launch_date 不在 _extra）',
    out[0]._extra && out[0]._extra.launch_date === undefined);

  /* ============ [4] 模块定制：重命名/排序/分组 ============ */
  console.log('\n[4] 模块定制：重命名/排序/分组');
  const cust0 = await getModuleCustomization(db, 101);
  t('默认空定制', JSON.stringify(cust0) === JSON.stringify({ rename: {}, order: null, group_rename: {} }), JSON.stringify(cust0));

  r = await setModuleCustomization(db, 101, {
    rename: { products: '配件目录', sale: '销货' },
    order: ['sale', 'purchase', 'products', 'inventory'],
    group_rename: { biz: '业务舱' },
  });
  t('写入定制', r && r.ok, JSON.stringify(r));
  const c1 = await getModuleCustomization(db, 101);
  t('定制已持久化', c1.rename.products === '配件目录' && c1.order[0] === 'sale' && c1.group_rename.biz === '业务舱');

  r = await setModuleCustomization(db, 101, { rename: { products: 'OK', evil_key: '非法' } });
  const c2 = await getModuleCustomization(db, 101);
  t('非法 key 被拒', !c2.rename.evil_key && c2.rename.products === 'OK', JSON.stringify(c2));

  r = await setModuleCustomization(db, 101, { group_rename: { biz: '业务舱', evil_group: '坏' } });
  const c3 = await getModuleCustomization(db, 101);
  t('非法分组被拒', !c3.group_rename.evil_group, JSON.stringify(c3));

  const modOut = applyModuleCustomization(MODULES, c1);
  const productsOut = modOut.find(m => m.id === 'products');
  const saleOut = modOut.find(m => m.id === 'sale');
  t('应用重命名（商品→配件目录）', productsOut && productsOut.label === '配件目录');
  t('应用重命名（销售→销货）', saleOut && saleOut.label === '销货');
  t('应用分组重命名', modOut.find(m => m.group === '业务舱') !== undefined);
  t('order[0]=sale 排名第一', modOut[0].id === 'sale');
  t('不在 order 列表中的模块排末', modOut[modOut.length - 1].id !== 'sale');

  const cOther = await getModuleCustomization(db, 202);
  t('模块定制跨账套隔离', JSON.stringify(cOther) === JSON.stringify({ rename: {}, order: null, group_rename: {} }), JSON.stringify(cOther));

  /* ============ [5] 删除字段：值一并清空 ============ */
  console.log('\n[5] 删除字段清空');
  r = await deleteCustomFieldDef(db, 101, 'product', 'warranty_months');
  t('删除字段成功', r && r.ok);
  const after = await getEntityAttrsBulk(db, 101, 'product', [pidA1]);
  t('删字段后值一并清理', !after[pidA1] || after[pidA1].warranty_months === undefined, JSON.stringify(after));

  /* ============ [6] 6 类型枚举均通过校验 ============ */
  console.log('\n[6] 6 类型枚举均通过校验');
  for (const tp of ['text', 'textarea', 'int', 'num', 'date', 'bool']) {
    r = await upsertCustomFieldDef(db, 101, 'supplier', { key: `f_${tp}`, label: `${tp}`, type: tp });
    t(`supplier.${tp} OK`, r && r.ok, JSON.stringify(r));
  }

  /* ============ [7] listAllCustomFieldDefs 分组 ============ */
  console.log('\n[7] listAllCustomFieldDefs 分组');
  const all = await listAllCustomFieldDefs(db, 101);
  t('product 分组存在', Array.isArray(all.product));
  t('customer 分组存在', Array.isArray(all.customer));
  t('supplier 分组有 6 个字段', Array.isArray(all.supplier) && all.supplier.length === 6);

  console.log(`\n通过 ${pass} / 失败 ${fail}`);
  if (fail) process.exit(1);
}
main().catch(e => { console.error(e); process.exit(1); });
