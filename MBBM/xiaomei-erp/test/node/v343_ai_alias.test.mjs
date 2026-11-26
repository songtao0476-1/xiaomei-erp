// v3.43「一句话开单 · 零跳转闭环」：就地建档 + 别名自学习
// 运行：node --experimental-sqlite test/node/v343_ai_alias.test.mjs
import { readFileSync, readdirSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import { createProduct, createParty, createWarehouse, normAlias, loadAliases, setAlias, clearAlias } from '../../worker/src/store.js';
import { parseOrderText, matchEntities, learnAlias, quickCreateEntity, draftFromText } from '../../worker/src/aiorder.js';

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
  for (const f of readdirSync(migDir).filter((x) => x.endsWith('.sql')).sort()) applySql(db, readFileSync(new URL(f, migDir), 'utf8'));

  const now = Date.now();
  db.exec(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(101,'u101@t','松涛','小莓ERP','x',${now})`);
  db.exec(`INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,industry,created_at) VALUES(101,'小莓ERP','company',101,'opened',${now},'批发零售',${now})`);
  db.exec(`INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(101,101,'owner',${now})`);
  await createWarehouse(db, 101, '总仓');

  const pFilter = await createProduct(db, 101, { name: '液压滤芯', sku: 'L-001', spec: 'Φ60', unit: '个', cost_price: 30, sale_price: 60 });
  const pFilter2 = await createProduct(db, 101, { name: '滤芯总成', sku: 'L-002', unit: '个', cost_price: 80, sale_price: 150 });
  await createParty(db, 'customers', 101, { name: '张三机械厂' });
  await createParty(db, 'suppliers', 101, { name: '华兴液压' });

  /* ============ [1] 归一化与别名存取 ============ */
  console.log('\n[1] 别名归一化与存取');
  t('normAlias 去空白+小写', normAlias(' 液压 滤芯ABC ') === '液压滤芯abc', normAlias(' 液压 滤芯ABC '));
  let r = await setAlias(db, 101, 'product', pFilter, '滤芯');
  t('setAlias 写入成功', r.ok === 1 && r.alias === '滤芯', JSON.stringify(r));
  r = await setAlias(db, 101, 'product', pFilter, '滤  芯');
  let rows = await loadAliases(db, 101, 'product');
  t('归一化后重复写入不产生第二条', rows.length === 1, JSON.stringify(rows));
  await setAlias(db, 101, 'product', pFilter2, '滤芯');
  rows = await loadAliases(db, 101, 'product');
  t('同一说法改绑到新档案（后说为准）', rows.length === 1 && Number(rows[0].ref_id) === pFilter2, JSON.stringify(rows));
  await clearAlias(db, 101, 'product', pFilter2, '滤芯');
  rows = await loadAliases(db, 101, 'product');
  t('clearAlias 删除成功', rows.length === 0, JSON.stringify(rows));

  /* ============ [2] learnAlias 三重防呆 ============ */
  console.log('\n[2] learnAlias 防呆');
  r = await learnAlias(db, 101, 'product', pFilter, '滤');
  t('单字别名不记（太短）', r.skipped === 'alias_too_short', JSON.stringify(r));
  r = await learnAlias(db, 101, 'product', pFilter, '滤芯总成');
  t('与其它档案全名冲突不记', r.skipped === 'name_conflict', JSON.stringify(r));
  r = await learnAlias(db, 101, 'product', pFilter, '液压滤芯');
  t('与自身名字相同不记', r.skipped === 'same_as_name', JSON.stringify(r));
  r = await learnAlias(db, 101, 'product', 999999, '滤芯');
  t('档案不存在不记', r.skipped === 'ref_not_found', JSON.stringify(r));
  r = await learnAlias(db, 101, 'product', pFilter, '滤芯');
  t('正常口述名记成功', r.ok === true && r.alias === '滤芯', JSON.stringify(r));
  rows = await loadAliases(db, 101, 'product');
  t('落库 1 条别名', rows.length === 1 && Number(rows[0].ref_id) === pFilter, JSON.stringify(rows));

  /* ============ [3] 匹配层：别名优先命中 ============ */
  console.log('\n[3] 匹配层别名优先');
  const parsed = parseOrderText('给张三机械厂开一单：2个滤芯 单价50');
  t('解析出「滤芯」×2', parsed.items[0] && parsed.items[0].name === '滤芯' && parsed.items[0].qty === 2, JSON.stringify(parsed.items[0]));

  // 对照：先清空别名 → 「滤芯」对「液压滤芯」「滤芯总成」是并列包含，应判为 ambiguous
  await clearAlias(db, 101, 'product', pFilter, '滤芯');
  let m = await matchEntities(db, 101, parseOrderText('给张三机械厂开一单：2个滤芯 单价50'));
  t('无别名时「滤芯」歧义（需人工挑）', m.items[0].status === 'ambiguous', JSON.stringify(m.items[0]));

  // 记别名后再匹配 → 直接命中「液压滤芯」
  await learnAlias(db, 101, 'product', pFilter, '滤芯');
  m = await matchEntities(db, 101, parseOrderText('给张三机械厂开一单：2个滤芯 单价50'));
  t('有别名时直接命中液压滤芯', m.items[0].status === 'matched' && Number(m.items[0].product_id) === pFilter, JSON.stringify(m.items[0]));
  t('命中标记 alias_hit=true', m.items[0].alias_hit === true, JSON.stringify(m.items[0]));
  t('商品名仍是账套真名', m.items[0].product_name === '液压滤芯', JSON.stringify(m.items[0]));
  t('行价保留手填 50', Number(m.items[0].price) === 50, JSON.stringify(m.items[0]));

  // 客户简称别名：「张三」→「张三机械厂」
  let mc = await matchEntities(db, 101, parseOrderText('给张三开一单：1个液压滤芯'));
  t('客户简称为候选（未绑别名时非确定）', mc.party === null || mc.party.name === '张三机械厂', JSON.stringify(mc.party));
  await learnAlias(db, 101, 'customer', 1, '张三');
  mc = await matchEntities(db, 101, parseOrderText('给张三开一单：1个液压滤芯'));
  t('别名绑定后客户确定命中', mc.party && mc.party.name === '张三机械厂' && mc.party.alias_hit === true, JSON.stringify(mc.party));

  /* ============ [4] 就地建档 quickCreateEntity ============ */
  console.log('\n[4] 就地建档');
  r = await quickCreateEntity(db, 101, { scope: 'product', name: '液压油46#', alias: '液压油', raw: '液压油', unit: '箱', price: 380, type: 'sale' });
  t('新建商品返回 created=true', r.created === true && r.id > 0, JSON.stringify(r));
  t('售价落库 380', Number(r.sale_price) === 380, JSON.stringify(r));
  t('别名「液压油」已记住', r.alias_saved === true, JSON.stringify(r));

  r = await quickCreateEntity(db, 101, { scope: 'product', name: '液压油46#', alias: '液压油46', unit: '箱' });
  t('同名商品复用不重复建', r.created === false && r.id > 0, JSON.stringify(r));

  // 建档后立刻可用于开单：一句话直接命中新建的商品
  m = await matchEntities(db, 101, parseOrderText('给张三开一单：3箱 液压油'));
  t('新建商品即可被别名命中', m.items[0].status === 'matched' && m.items[0].product_name === '液压油46#', JSON.stringify(m.items[0]));
  t('销售价自动带出 380', Number(m.items[0].price) === 380, JSON.stringify(m.items[0]));

  r = await quickCreateEntity(db, 101, { scope: 'customer', name: '李四修理厂', alias: '李四', raw: '李四' });
  t('新建客户 created=true', r.created === true && r.id > 0, JSON.stringify(r));
  t('客户别名已记住', r.alias_saved === true, JSON.stringify(r));
  m = await matchEntities(db, 101, parseOrderText('给李四开一单：1个滤芯'));
  t('新客户别名可命中', m.party && m.party.name === '李四修理厂', JSON.stringify(m.party));

  r = await quickCreateEntity(db, 101, { scope: 'supplier', name: '华兴液压设备', alias: '华兴设备', raw: '华兴设备' });
  t('新建供应商成功', r.created === true && r.id > 0, JSON.stringify(r));
  m = await matchEntities(db, 101, parseOrderText('向华兴设备采购：2箱 液压油'));
  t('采购单供应商别名命中', m.type === 'purchase' && m.party && m.party.name === '华兴液压设备', JSON.stringify(m.party));

  r = await quickCreateEntity(db, 101, { scope: 'product', name: '', alias: 'x' });
  t('空名拒绝', r.error === 'name_required', JSON.stringify(r));
  r = await quickCreateEntity(db, 101, { scope: 'robot', name: 'x' });
  t('非法 scope 拒绝', r.error === 'invalid_scope', JSON.stringify(r));

  /* ============ [5] 端到端：一句话 → 建档 → 草稿单 ============ */
  console.log('\n[5] 端到端');
  const d = await draftFromText(db, 101, '给李四开一单：2箱 液压油，1个滤芯');
  t('两行全部匹配（无需人工挑）', d.items.every((x) => x.status === 'matched'), JSON.stringify(d.items));
  t('客户为新建的李四修理厂', d.party && d.party.name === '李四修理厂', JSON.stringify(d.party));

  /* ============ [6] 兜底：别名表缺失时不影响原有开单 ============ */
  console.log('\n[6] 未迁移降级');
  {
    const db2 = makeD1();
    applySql(db2, schema);
    const now2 = Date.now();
    db2.exec(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(201,'u201@t','松涛','小莓ERP','x',${now2})`);
    db2.exec(`INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,created_at) VALUES(201,'旧库','company',201,'opened',${now2},${now2})`);
    db2.exec(`DROP TABLE name_aliases`);
    const la = await loadAliases(db2, 201);
    t('表缺失时 loadAliases 降级为空数组', Array.isArray(la) && la.length === 0, JSON.stringify(la));
    const sa = await setAlias(db2, 201, 'product', 1, '滤芯');
    t('表缺失时 setAlias 返回错误而非抛异常', !!sa.error, JSON.stringify(sa));
    await createProduct(db2, 201, { name: '液压滤芯', unit: '个', sale_price: 50 });
    const m2 = await matchEntities(db2, 201, parseOrderText('开一单：2个液压滤芯'));
    t('表缺失时匹配链路仍可用', m2.items[0].status === 'matched' && m2.items[0].alias_hit === false, JSON.stringify(m2.items[0]));
  }

  console.log(`\n===== v3.43 别名闭环：${pass} 通过 / ${fail} 失败 =====`);
  if (fail) process.exitCode = 1;
}
main();
