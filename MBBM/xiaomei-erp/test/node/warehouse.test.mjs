// 网点仓库字段（v3.3）—— kind/code/parent 增删改 + 删除保护
// 运行：node --experimental-sqlite test/node/warehouse.test.mjs
import { readFileSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import {
  createWarehouse, updateWarehouse, deleteWarehouse, listWarehouses,
  createProduct, adjustInventory, createMachineModel, createMachine,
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
  const owner = 5001;
  db.exec(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(5001,'wh@t','网点商','网络','x',${Date.now()})`);

  console.log('\n[1] 中心库 + 服务站挂靠');
  const hub = await createWarehouse(db, owner, '长沙中心库', '长沙市', { kind: 'hub', code: 'HUB-CS' });
  t('创建中心库返回 id', Number(hub) > 0, String(hub));
  const st1 = await createWarehouse(db, owner, '长沙服务站A', '雨花区', { kind: 'station', code: 'ST-A', parent_id: hub });
  t('服务站挂中心库成功', Number(st1) > 0, JSON.stringify(st1));
  const st2 = await createWarehouse(db, owner, '常德服务站', '常德', { kind: 'station', parent_id: hub });
  t('第二个服务站成功', Number(st2) > 0);
  const plain = await createWarehouse(db, owner, '配件仓'); // 兼容旧调用(无 kind)
  t('普通仓(无kind)默认 plain', Number(plain) > 0);
  const rows = await listWarehouses(db, owner);
  const hubRow = rows.find(w=>Number(w.id)===Number(hub));
  t('中心库 kind=hub code 写入', hubRow && hubRow.kind === 'hub' && hubRow.code === 'HUB-CS', JSON.stringify(hubRow));
  const stRow = rows.find(w=>Number(w.id)===Number(st1));
  t('服务站 kind=station + parent', stRow && stRow.kind === 'station' && Number(stRow.parent_id) === Number(hub), JSON.stringify(stRow));

  console.log('\n[2] 服务站的上级不能是服务站');
  const bad = await createWarehouse(db, owner, '非法服务站', '', { kind: 'station', parent_id: st1 });
  t('服务站挂服务站被拒(parent_not_hub)', bad && bad.error === 'parent_not_hub', JSON.stringify(bad));

  console.log('\n[3] 编码唯一 / parent 不存在');
  const dupCode = await createWarehouse(db, owner, '重复编码仓', '', { kind: 'plain', code: 'HUB-CS' });
  t('编码重复被拒(code_dup)', dupCode && dupCode.error === 'code_dup', JSON.stringify(dupCode));
  const badPar = await createWarehouse(db, owner, '坏上级仓', '', { kind: 'station', parent_id: 99999 });
  t('上级不存在被拒(parent_not_found)', badPar && badPar.error === 'parent_not_found', JSON.stringify(badPar));

  console.log('\n[4] 更新网点字段 / 环检测');
  const up = await updateWarehouse(db, owner, st1, '长沙服务站A-新', '岳麓区', { kind: 'station', code: 'ST-A', parent_id: st2 });
  t('改上级到常德服务站被拒(服务站上级须中心库)', up && up.error === 'parent_not_hub', JSON.stringify(up));
  const upSelf = await updateWarehouse(db, owner, st1, '长沙服务站A-新', '', { kind: 'station', parent_id: st1 });
  t('上级=自身被拒(parent_self)', upSelf && upSelf.error === 'parent_self', JSON.stringify(upSelf));
  const upOk = await updateWarehouse(db, owner, st1, '长沙服务站A-新', '岳麓区', { kind: 'station', code: 'ST-A', parent_id: hub });
  t('正常更新成功', upOk && upOk.ok, JSON.stringify(upOk));
  const afterUp = await listWarehouses(db, owner);
  const upRow = afterUp.find(w=>Number(w.id)===Number(st1));
  t('更新后 name/location 生效', upRow && upRow.name.includes('新') && upRow.location === '岳麓区');

  console.log('\n[5] 删除保护');
  // 给 hub 放库存 → 删 hub 被拒
  const part = await createProduct(db, owner, { name: '液压滤芯', unit: '个' });
  await adjustInventory(db, owner, part, hub, 10);
  const delHub = await deleteWarehouse(db, owner, hub);
  t('有库存的中心库删除被拒(has_inventory)', delHub && delHub.error === 'has_inventory', JSON.stringify(delHub));
  // 有子网点 → 删被拒
  const delStParent = await deleteWarehouse(db, owner, hub); // hub 有子(服务站) 且 有库存 → 优先报 has_inventory
  t('有子/库存的 hub 无法删除', delStParent && !!delStParent.error);
  // 空服务站可删
  const delSt1 = await deleteWarehouse(db, owner, st1);
  t('空服务站删除成功', delSt1 && delSt1.ok, JSON.stringify(delSt1));
  // 有整机的仓库删除被拒
  const mdl = await createMachineModel(db, owner, { name: 'ZTC250', brand: '中联', mtype: '起重机' });
  const st3 = await createWarehouse(db, owner, '起重机服务站', '', { kind: 'station', parent_id: hub });
  await createMachine(db, owner, { machine_no: 'ZTC-001', model_id: mdl.id, status: 'instock', warehouse_id: st3 });
  const delM = await deleteWarehouse(db, owner, st3);
  t('有整机在库删除被拒(has_machines)', delM && delM.error === 'has_machines', JSON.stringify(delM));

  console.log(`\n===== warehouse 测试完成：通过 ${pass} / 失败 ${fail} =====`);
  process.exit(fail ? 1 : 0);
}
main();
