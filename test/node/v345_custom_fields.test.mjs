// v3.45 自定义字段（UDF）全链路：定义 CRUD + sort_order + 值校验/落位 + listProducts 注入 + 跨账套隔离
// 运行：/Users/songtao/.workbuddy/binaries/node/versions/22.22.2-2/bin/node --experimental-sqlite test/node/v345_custom_fields.test.mjs
import { readFileSync, readdirSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import {
  createProduct, listProducts,
  listCustomFieldDefs, listAllCustomFieldDefs, upsertCustomFieldDef, deleteCustomFieldDef,
  getEntityAttrsBulk, setEntityAttrs, attachExtraFields,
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
  const migs = readdirSync(migDir).filter(x => x.endsWith('.sql')).sort();
  for (const f of migs) applySql(db, readFileSync(new URL(f, migDir), 'utf8'));
  t('迁移含 022_custom_fields.sql', migs.includes('022_custom_fields.sql'));

  const now = Date.now();
  for (const [id, name] of [[101, '甲账套'], [202, '乙账套']]) {
    db.exec(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(${id},'u${id}@t','老板${id}','${name}','x',${now})`);
    db.exec(`INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,industry,created_at) VALUES(${id},'${name}','company',${id},'opened',${now},'批发零售',${now})`);
    db.exec(`INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(${id},${id},'owner',${now})`);
  }

  /* ============ [1] 定义 CRUD ============ */
  console.log('\n[1] 自定义字段定义 CRUD');
  let r;
  r = await upsertCustomFieldDef(db, 101, 'product', { key: 'warranty_months', label: '保修月数', type: 'int', required: true, show_in_list: true });
  t('新增 保修月数(int/必填/列表)', r.ok && !r.error, JSON.stringify(r));
  r = await upsertCustomFieldDef(db, 101, 'product', { key: 'color', label: '颜色', type: 'select', options: ['红', '蓝', '黑'], show_in_list: true });
  t('新增 颜色(select/列表)', r.ok && !r.error, JSON.stringify(r));
  r = await upsertCustomFieldDef(db, 101, 'product', { key: 'batch_note', label: '批次备注', type: 'textarea' });
  t('新增 批次备注(textarea，不进列表)', r.ok && !r.error, JSON.stringify(r));
  r = await upsertCustomFieldDef(db, 101, 'product', { key: 'launch_date', label: '上架日期', type: 'date' });
  t('新增 上架日期(date)', r.ok && !r.error, JSON.stringify(r));
  r = await upsertCustomFieldDef(db, 101, 'product', { key: 'is_promotion', label: '是否促销', type: 'bool', show_in_list: true });
  t('新增 是否促销(bool/列表)', r.ok && !r.error, JSON.stringify(r));
  r = await upsertCustomFieldDef(db, 101, 'customer', { key: 'crm_period', label: '结算周期', type: 'text' });
  t('新增 客户字段(customer)', r.ok && !r.error, JSON.stringify(r));

  r = await upsertCustomFieldDef(db, 101, 'product', { key: 'BadKey', label: '大写', type: 'text' });
  t('大写 key 被后端拒（bad_key）', !r.ok && /bad_key/.test(r.error || ''), JSON.stringify(r));
  r = await upsertCustomFieldDef(db, 101, 'product', { key: 'foo', label: 'bar', type: 'money' });
  t('未知类型被拒（bad_type）', r.error === 'bad_type', JSON.stringify(r));
  r = await upsertCustomFieldDef(db, 101, 'product', { key: 'pick', label: '拣货位', type: 'select' });
  t('select 缺 options 被拒', r.error === 'select 需 options', JSON.stringify(r));
  r = await upsertCustomFieldDef(db, 101, 'notreal', { key: 'ill', label: '坏实体', type: 'text' });
  t('非法 entity_type 被拒', r.error === 'bad_entity_type', JSON.stringify(r));

  // 同 key 二次写入 = 更新（不重复插入）
  r = await upsertCustomFieldDef(db, 101, 'product', { key: 'warranty_months', label: '保修(月)', type: 'int', required: true, show_in_list: true });
  const cntRow = db.q(`SELECT COUNT(*) c FROM custom_field_defs WHERE owner=101 AND entity_type='product' AND field_key='warranty_months'`)[0];
  const defsA = await listCustomFieldDefs(db, 101, 'product');
  const w0 = defsA.find(d => d.key === 'warranty_months');
  t('同 key 二次写入=更新且不重复插入', r.ok && Number(cntRow.c) === 1 && w0.label === '保修(月)', JSON.stringify({ c: cntRow.c, w0 }));
  t('product 定义列表按 entity_type 过滤（5 条）', defsA.length === 5 && defsA.every(d => d.entity_type === 'product'), `len=${defsA.length}`);
  const allDefs = await listAllCustomFieldDefs(db, 101);
  t('listAllCustomFieldDefs 按类型分组', (allDefs.product || []).length === 5 && (allDefs.customer || []).length === 1 && !allDefs.supplier, JSON.stringify(Object.keys(allDefs)));

  /* ============ [2] sort_order ============ */
  console.log('\n[2] sort_order 排序与更新语义');
  r = await upsertCustomFieldDef(db, 101, 'product', { key: 'color', label: '颜色', type: 'select', options: ['红', '蓝', '黑'], show_in_list: true, sort_order: 5 });
  let d = await listCustomFieldDefs(db, 101, 'product');
  t('显式 sort_order=5 生效且排首位', r.ok && d[0].key === 'color' && Number(d[0].sort_order) === 5, JSON.stringify(d.map(x => x.key)));
  // 再次更新但不传 sort_order → 保持 5（COALESCE 不覆盖）
  await upsertCustomFieldDef(db, 101, 'product', { key: 'color', label: '颜色(新)', type: 'select', options: ['红', '蓝'], show_in_list: true });
  d = await listCustomFieldDefs(db, 101, 'product');
  t('未传 sort_order 时保留原值 5', Number(d.find(x => x.key === 'color').sort_order) === 5, JSON.stringify(d.find(x => x.key === 'color')));
  await upsertCustomFieldDef(db, 101, 'product', { key: 'color', label: '颜色(新)', type: 'select', options: ['红', '蓝'], show_in_list: true, sort_order: 30 });
  d = await listCustomFieldDefs(db, 101, 'product');
  t('显式 sort_order=30 覆盖成功', Number(d.find(x => x.key === 'color').sort_order) === 30);
  t('默认 sort_order=100', Number(d.find(x => x.key === 'batch_note').sort_order) === 100);

  /* ============ [3] setEntityAttrs 校验 ============ */
  console.log('\n[3] 值写入校验（必填 / 数字 / 日期 / 选项）');
  const pidA1 = await createProduct(db, 101, { name: '甲商品1' });
  const pidA2 = await createProduct(db, 101, { name: '甲商品2' });
  const pidB = await createProduct(db, 202, { name: '乙商品' });
  const defsNow = await listCustomFieldDefs(db, 101, 'product');

  r = await setEntityAttrs(db, 101, 'product', pidA2, { warranty_months: '' }, defsNow);
  t('必填字段为空被拒', !r.ok && /必填/.test(r.error || ''), JSON.stringify(r));
  r = await setEntityAttrs(db, 101, 'product', pidA2, { warranty_months: 'abc' }, defsNow);
  t('int 非数字被拒', !r.ok && /数字/.test(r.error || ''), JSON.stringify(r));
  r = await setEntityAttrs(db, 101, 'product', pidA2, { warranty_months: 12, launch_date: '2026/09/11' }, defsNow);
  t('date 非 yyyy-MM-dd 被拒', !r.ok && /日期/.test(r.error || ''), JSON.stringify(r));
  r = await setEntityAttrs(db, 101, 'product', pidA2, { warranty_months: 12, color: '绿' }, defsNow);
  t('select 选项外值被拒', !r.ok && /不在选项内/.test(r.error || ''), JSON.stringify(r));
  r = await setEntityAttrs(db, 101, 'product', pidA2, { warranty_months: 12, color: '蓝', launch_date: '2026-09-11', is_promotion: true, batch_note: '首批' }, defsNow);
  t('合法值通过', r.ok, JSON.stringify(r));

  /* ============ [4] 值读写与落位 ============ */
  console.log('\n[4] 值读写与物理落位');
  await setEntityAttrs(db, 101, 'product', pidA1, { warranty_months: 24, color: '红', is_promotion: false }, defsNow);
  const rawRows = db.q(`SELECT field_key, value_text, value_num FROM entity_attributes WHERE owner=101 AND entity_type='product' AND entity_id=${pidA1} ORDER BY field_key`);
  const byKey = Object.fromEntries(rawRows.map(x => [x.field_key, x]));
  t('int 落 value_num=24 且 value_text 为空', Number(byKey.warranty_months.value_num) === 24 && byKey.warranty_months.value_text === null, JSON.stringify(byKey.warranty_months));
  t('bool=false 落 value_text="0"', byKey.is_promotion.value_text === '0', JSON.stringify(byKey.is_promotion));
  t('select 落 value_text="红"', byKey.color.value_text === '红', JSON.stringify(byKey.color));

  const bulkA = await getEntityAttrsBulk(db, 101, 'product', [pidA1, pidA2]);
  t('getEntityAttrsBulk 还原 int 为数字', bulkA[pidA1].warranty_months === 24, JSON.stringify(bulkA[pidA1]));
  t('getEntityAttrsBulk 还原 bool 为 "0"/"1"', bulkA[pidA1].is_promotion === '0' && bulkA[pidA2].is_promotion === '1', JSON.stringify([bulkA[pidA1].is_promotion, bulkA[pidA2].is_promotion]));
  t('清空值=删除行', (await setEntityAttrs(db, 101, 'product', pidA1, { color: '' }, defsNow)).ok
    && db.q(`SELECT COUNT(*) c FROM entity_attributes WHERE owner=101 AND entity_id=${pidA1} AND field_key='color'`)[0].c === 0);
  await setEntityAttrs(db, 101, 'product', pidA1, { color: '红' }, defsNow);
  r = await setEntityAttrs(db, 101, 'product', pidA1, { unknown_key: 'x' }, defsNow);
  t('未知字段静默忽略', r.ok && db.q(`SELECT COUNT(*) c FROM entity_attributes WHERE owner=101 AND field_key='unknown_key'`)[0].c === 0);

  /* ============ [5] attachExtraFields ============ */
  console.log('\n[5] attachExtraFields：仅 show_in_list 字段进 _extra');
  const ex = await getEntityAttrsBulk(db, 101, 'product', [pidA1, pidA2]);
  const attached = attachExtraFields([{ id: pidA1 }, { id: pidA2 }], defsNow, ex);
  const e1 = attached[0]._extra;
  t('列表字段进入 _extra（warranty_months/color/is_promotion）', e1.warranty_months === 24 && e1.color === '红' && e1.is_promotion === '0', JSON.stringify(e1));
  t('非列表字段（batch_note/launch_date）不出现', !('batch_note' in e1) && !('launch_date' in e1), JSON.stringify(Object.keys(e1)));
  t('上游行字段保留', attached[0].id === pidA1 && attached[1].id === pidA2);

  /* ============ [6] listProducts 注入 ============ */
  console.log('\n[6] listProducts 注入 _extra');
  const lp1 = await listProducts(db, 101, { page: 1, pageSize: 50 });
  t('返回结构不变 {rows,total,page,pageSize}', Array.isArray(lp1.rows) && lp1.total === 2 && lp1.page === 1 && lp1.pageSize === 50, JSON.stringify({ total: lp1.total }));
  const rowA1 = lp1.rows.find(x => x.id === pidA1);
  t('商品行带 _extra 且命中列表字段', rowA1 && rowA1._extra && rowA1._extra.warranty_months === 24 && rowA1._extra.color === '红', JSON.stringify(rowA1 && rowA1._extra));
  t('商品行 _extra 不含非列表字段', rowA1 && !('batch_note' in rowA1._extra) && !('launch_date' in rowA1._extra));
  t('整机/库存等原有字段仍在', rowA1 && rowA1.name === '甲商品1' && 'total_qty' in rowA1 && 'convertRatio' in rowA1);
  // 无定义的账套：不注入 _extra（零多余字段）
  const lpB = await listProducts(db, 202, { page: 1, pageSize: 50 });
  t('无定义账套的商品行不带 _extra', lpB.rows.length === 1 && lpB.rows[0]._extra === undefined, JSON.stringify(lpB.rows[0]._extra));

  /* ============ [7] 跨账套隔离 ============ */
  console.log('\n[7] 跨账套隔离');
  const defs202 = await listCustomFieldDefs(db, 202, 'product');
  t('乙账套看不到甲的定义', defs202.length === 0, `len=${defs202.length}`);
  await upsertCustomFieldDef(db, 202, 'product', { key: 'only_b', label: '乙专属', type: 'text', show_in_list: true });
  await setEntityAttrs(db, 202, 'product', pidB, { only_b: 'B值' }, await listCustomFieldDefs(db, 202, 'product'));
  const lp202 = await listProducts(db, 202, {});
  t('乙账套注入自己的字段', lp202.rows[0]._extra.only_b === 'B值', JSON.stringify(lp202.rows[0]._extra));
  t('乙账套行不含甲账套字段', !('warranty_months' in lp202.rows[0]._extra) && !('color' in lp202.rows[0]._extra));
  const lp101b = await listProducts(db, 101, {});
  const rowA1b = lp101b.rows.find(x => x.id === pidA1);
  t('甲账套行不含乙账套字段', !('only_b' in rowA1b._extra));
  const exB = await getEntityAttrsBulk(db, 202, 'product', [pidA1]);
  t('乙账套读甲实体 id → 空（owner 维度隔离）', !exB[pidA1] || Object.keys(exB[pidA1]).length === 0, JSON.stringify(exB));

  /* ============ [8] 删除定义级联清值 ============ */
  console.log('\n[8] 删除定义级联清空值');
  r = await deleteCustomFieldDef(db, 101, 'product', 'color');
  const afterDel = await listCustomFieldDefs(db, 101, 'product');
  const orphan = db.q(`SELECT COUNT(*) c FROM entity_attributes WHERE owner=101 AND entity_type='product' AND field_key='color'`)[0];
  t('定义被删除', r.ok && !afterDel.some(x => x.key === 'color'), `len=${afterDel.length}`);
  t('该字段值被级联清空（无孤儿）', Number(orphan.c) === 0, `orphan=${orphan.c}`);
  const lpAfter = await listProducts(db, 101, {});
  t('删定义后 listProducts 不再注入该字段', lpAfter.rows.every(x => !('color' in (x._extra || {}))));

  console.log(`\n===== v3.45 自定义字段：通过 ${pass} / 失败 ${fail} =====`);
  if (fail) process.exit(1);
}
main().catch(e => { console.error(e); process.exit(1); });
