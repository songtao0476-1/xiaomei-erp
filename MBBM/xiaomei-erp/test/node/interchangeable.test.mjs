// OE 互换件（v3.4）—— 建立/解除/双向对称/连通互换组/候选推荐
// 运行：node --experimental-sqlite test/node/interchangeable.test.mjs
import { readFileSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import {
  createProduct, adjustInventory, createMachineModel,
  setProductModelFits, createMachine,
  addInterchangeable, removeInterchangeable, listInterchangeables, interchangeCandidates, listInterchangeableGroup,
} from '../../worker/src/store.js';

const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
const MIG = ['002_multi_unit.sql', '003_share_flow.sql', '004_material_model_note.sql', '005_batch_expiry.sql']
  .map(f => readFileSync(new URL(`../../worker/schema_migrations/${f}`, import.meta.url), 'utf8'));

let pass = 0, fail = 0;
function t(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} ${extra}`); }
}

async function main() {
  const db = makeD1();
  applySql(db, schema);
  for (const m of MIG) applySql(db, m);
  const owner = 6001;
  db.exec(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(6001,'ie@t','互换商','互换','x',${Date.now()})`);

  // 建配件（同类不同 SKU，模拟互换）：机油滤芯三家
  const f1 = await createProduct(db, owner, { name: '机油滤芯 中联原厂', sku: 'JL-1001', unit: '个', sale_price: 120 });
  const f2 = await createProduct(db, owner, { name: '机油滤芯 通用副厂', sku: 'JL-2002', unit: '个', sale_price: 68 });
  const f3 = await createProduct(db, owner, { name: '机油滤芯 大牌平替', sku: 'JL-3003', unit: '个', sale_price: 85 });
  const diesel = await createProduct(db, owner, { name: '柴油滤芯', sku: 'CL-1001', unit: '个' });

  console.log('\n[1] 建立互换（双向对称）');
  const r1 = await addInterchangeable(db, owner, f1, f2, '同为 M12×1.5 接口');
  t('建立 f1⇄f2 成功', r1 && r1.ok, JSON.stringify(r1));
  const listF1 = await listInterchangeables(db, owner, f1);
  t('查 f1 的互换件含 f2', Array.isArray(listF1.alternates) && listF1.alternates.some(x => Number(x.id) === Number(f2)), JSON.stringify(listF1.alternates));
  const listF2 = await listInterchangeables(db, owner, f2);
  t('反向：查 f2 的互换件含 f1（自动对称）', Array.isArray(listF2.alternates) && listF2.alternates.some(x => Number(x.id) === Number(f1)));

  console.log('\n[2] 重复 / 自身 / 不存在');
  const rDup = await addInterchangeable(db, owner, f1, f2);
  t('重复建立被拒(dup)', rDup && rDup.error === 'dup', JSON.stringify(rDup));
  const rSelf = await addInterchangeable(db, owner, f1, f1);
  t('与自身互换被拒(self)', rSelf && rSelf.error === 'self', JSON.stringify(rSelf));
  const rBad = await addInterchangeable(db, owner, f1, 999999);
  t('商品不存在被拒(product_not_found)', rBad && rBad.error === 'product_not_found', JSON.stringify(rBad));

  console.log('\n[3] 连通互换组（f1⇄f2, f2⇄f3 → 组内{f1,f2,f3}）');
  const r23 = await addInterchangeable(db, owner, f2, f3, '可互换');
  t('建立 f2⇄f3 成功', r23 && r23.ok);
  const listF1full = await listInterchangeables(db, owner, f1);
  t('查 f1 的互换件含 f2+f3（沿 f2 连通到 f3）',
    Array.isArray(listF1full.alternates) && listF1full.alternates.length === 2 &&
    listF1full.alternates.some(x=>Number(x.id)===Number(f2)) && listF1full.alternates.some(x=>Number(x.id)===Number(f3)),
    JSON.stringify(listF1full.alternates));
  const grp = await listInterchangeableGroup(db, owner, f2);
  t('完整互换组(f2)含 f1/f2/f3 三件', Array.isArray(grp) && grp.length === 3 && grp.some(x=>Number(x.id)===Number(f1)) && grp.some(x=>Number(x.id)===Number(f2)), JSON.stringify(grp.map(x=>x.id)));
  t('互换组不含无关件(柴油滤芯)', Array.isArray(grp) && !grp.some(x=>Number(x.id)===Number(diesel)));

  console.log('\n[4] 可售量透出');
  const wh = 1;
  await adjustInventory(db, owner, f2, wh, 25);   // f2 有 25 库存
  const listF1q = await listInterchangeables(db, owner, f1);
  const altF2 = listF1q.alternates.find(x=>Number(x.id)===Number(f2));
  t('互换件 f2 带可售量 total_qty=25', altF2 && Number(altF2.total_qty) === 25, JSON.stringify(altF2 && altF2.total_qty));

  console.log('\n[5] 候选推荐（同机型适配优先）');
  const mdl = await createMachineModel(db, owner, { name: 'ZTC250V', brand: '中联', mtype: '起重机' });
  // f1/f2 都适配 ZTC250V，f3/diesel 不设 —— 当以 f1 为主体时，候选里共享机型者(仍是互换组内，被排除)；
  // 用 diesel 为主体测试：给 f1 加 ZTC250V 适配后，diesel 若也适配则共享机型应排前。
  await setProductModelFits(db, owner, f1, [{ model_id: mdl.id, std_qty: 1 }]);
  await setProductModelFits(db, owner, diesel, [{ model_id: mdl.id, std_qty: 2 }]);
  const cands = await interchangeCandidates(db, owner, diesel, { limit: 20 });
  // diesel 的互换组仅 {diesel}；候选应为 f1/f2/f3（非整机、非自身、非组内）。f1 与 diesel 共享 ZTC250V → 应排最前
  const inCand = cands.some(x=>Number(x.id)===Number(f1)) && cands.some(x=>Number(x.id)===Number(f3));
  t('候选含 f1 与 f3（排除自身/组内）', inCand, JSON.stringify(cands.map(x=>x.name)));
  t('f1 与 diesel 共享机型 → 带 shared_models 且排最前', cands.length && Number(cands[0].id) === Number(f1) && (cands[0].shared_models||[]).length >= 1, JSON.stringify(cands.slice(0,2).map(x=>({id:x.id,sm:x.shared_count}))));
  t('候选不含已在互换组内的件(f2,f3 已在 diesel? 否——diesel 独立组，故 f3 该在候选)', cands.some(x=>Number(x.id)===Number(f3)));
  const candsQ = await interchangeCandidates(db, owner, diesel, { q: '机油', limit: 20 });
  t('候选支持关键词过滤(q=机油)', candsQ.every(x => x.name.includes('机油')) && candsQ.length >= 1, JSON.stringify(candsQ.map(x=>x.name)));

  console.log('\n[6] 解除互换（对称删）');
  const rm = await removeInterchangeable(db, owner, f2, f3);
  t('解除 f2⇄f3 成功', rm && rm.ok);
  const listF2after = await listInterchangeables(db, owner, f2);
  t('解除后 f2 互换件仅剩 f1（不再含 f3）', Array.isArray(listF2after.alternates) && listF2after.alternates.length === 1 && Number(listF2after.alternates[0].id) === Number(f1), JSON.stringify(listF2after.alternates.map(x=>x.id)));
  const listF3after = await listInterchangeables(db, owner, f3);
  t('反向也清空：f3 不再与 f2 互换', Array.isArray(listF3after.alternates) && !listF3after.alternates.some(x=>Number(x.id)===Number(f2)), JSON.stringify(listF3after.alternates.map(x=>x.id)));

  console.log(`\n===== interchangeable 测试完成：通过 ${pass} / 失败 ${fail} =====`);
  process.exit(fail ? 1 : 0);
}
main();
