// v3.44 进销存外围模块完善 —— 实时库存筛选/汇总/分页 + 调拨单筛选/详情
// 运行：node --experimental-sqlite test/node/v344_isc_polish.test.mjs
import { readFileSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import {
  createWarehouse, createProduct, adjustInventory,
  listInventory, listTransfers, createTransfer, confirmTransfer, getTransfer, getTransferItems,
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
  const owner = 7101;
  db.exec(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(${owner},'v344@t','库存','库存','x',${Date.now()})`);

  const hub = await createWarehouse(db, owner, '长沙中心库', '', { kind: 'hub', code: 'HUB' });
  const st = await createWarehouse(db, owner, '衡阳服务站', '', { kind: 'station', parent_id: hub });
  const A = await createProduct(db, owner, { name: '液压滤芯', sku: 'HYL', cost_price: 50, sale_price: 90, safety_stock: 10, unit: '个' });
  const B = await createProduct(db, owner, { name: '密封圈', sku: 'MFQ', cost_price: 10, sale_price: 25, safety_stock: 100, unit: '个' });
  const C = await createProduct(db, owner, { name: '斗齿', sku: 'DC', cost_price: 5, sale_price: 12, safety_stock: 0, unit: '件' });

  console.log('\n[1] 库存汇总口径（全部仓库）');
  await adjustInventory(db, owner, A, hub, 40);
  await adjustInventory(db, owner, B, hub, 5);
  await adjustInventory(db, owner, A, st, 3);
  let r = await listInventory(db, owner, {});
  t('品类数 3', r.total === 3 && r.summary.kinds === 3, JSON.stringify(r.summary));
  t('总件数 48', r.summary.qty === 48, String(r.summary.qty));
  t('库存金额 2200（43×50 + 5×10）', r.summary.value === 2200, String(r.summary.value));
  t('缺货 1 类（斗齿）', r.summary.out_cnt === 1, String(r.summary.out_cnt));
  t('偏低 1 类（密封圈）', r.summary.low_cnt === 1, String(r.summary.low_cnt));
  t('行内含 cost_price 供前端算金额', r.rows.every(x => 'cost_price' in x));

  console.log('\n[2] 仓库维度筛选：数量与低库存判断同口径');
  r = await listInventory(db, owner, { warehouseId: st });
  t('服务站只 1 类', r.total === 1 && r.rows.length === 1, JSON.stringify(r.rows.map(x => x.name)));
  t('服务站该品类数量 3（非全仓 43）', Number(r.rows[0].total_qty) === 3, String(r.rows[0].total_qty));
  t('服务站汇总金额 150', r.summary.value === 150, String(r.summary.value));
  r = await listInventory(db, owner, { warehouseId: st, lowStock: true });
  t('服务站低库存命中滤芯(3<=10)', r.total === 1 && r.rows[0].sku === 'HYL');
  r = await listInventory(db, owner, { warehouseId: hub, lowStock: true });
  t('中心库低库存只命中密封圈（滤芯40>10 不算）', r.total === 1 && r.rows[0].sku === 'MFQ', JSON.stringify(r.rows.map(x => x.sku)));

  console.log('\n[3] 关键字搜索与分页');
  r = await listInventory(db, owner, { q: '密封' });
  t('关键字命中 1 类', r.total === 1 && r.rows[0].sku === 'MFQ');
  r = await listInventory(db, owner, { page: 1, pageSize: 2 });
  t('分页首页 2 行 / total 仍 3', r.rows.length === 2 && r.total === 3, `rows=${r.rows.length} total=${r.total}`);
  const s1 = r.summary;
  r = await listInventory(db, owner, { page: 2, pageSize: 2 });
  t('第二页 1 行 / 汇总不随分页变化', r.rows.length === 1 && r.summary.qty === s1.qty && r.summary.value === s1.value);
  r = await listInventory(db, owner, { q: '不存在的品' });
  t('无匹配时汇总归零', r.total === 0 && r.summary.kinds === 0 && r.summary.value === 0);

  console.log('\n[4] 调拨单列表：状态筛选 / 关键字 / 数量合计 / total');
  const t1 = await createTransfer(db, owner, { from_wh: hub, to_wh: st }, [{ product_id: A, qty: 2 }]);
  await confirmTransfer(db, owner, t1);
  const t2 = await createTransfer(db, owner, { from_wh: st, to_wh: hub, note: '退回中心库' }, [{ product_id: A, qty: 1 }]);
  let tr = await listTransfers(db, owner, {});
  t('全部 2 单', tr.total === 2 && tr.rows.length === 2, String(tr.total));
  const row1 = tr.rows.find(x => Number(x.id) === Number(t1));
  t('已完成单数量合计 2', row1 && Number(row1.items_qty) === 2, JSON.stringify(row1 && row1.items_qty));
  t('状态字段可用于渲染标签', !!row1 && row1.status === 'confirmed');
  tr = await listTransfers(db, owner, { status: 'draft' });
  t('草稿筛选 1 单', tr.total === 1 && Number(tr.rows[0].id) === Number(t2), String(tr.total));
  tr = await listTransfers(db, owner, { q: '退回' });
  t('备注关键字命中 1 单', tr.total === 1 && Number(tr.rows[0].id) === Number(t2));
  tr = await listTransfers(db, owner, { status: 'cancelled' });
  t('已作废 0 单', tr.total === 0 && tr.rows.length === 0);
  tr = await listTransfers(db, owner, { page: 1, pageSize: 1 });
  t('分页 pageSize=1 → 1 行 / total 2', tr.rows.length === 1 && tr.total === 2);

  console.log('\n[5] 调拨单详情（单头 + 明细）');
  const o = await getTransfer(db, t2, owner);
  const items = await getTransferItems(db, t2);
  t('单头可取（含 code/from_wh/to_wh）', o && !!o.code && Number(o.from_wh) === Number(st));
  t('明细带商品名与单位', items.length === 1 && items[0].product_name === '液压滤芯' && items[0].unit === '个', JSON.stringify(items[0]));
  t('明细数量 1', Number(items[0].qty) === 1);
  t('跨账套取不到（详情按 owner 隔离）', (await getTransfer(db, t2, 999999)) === null);

  console.log(`\n===== v344 进销存外围 测试完成：通过 ${pass} / 失败 ${fail} =====`);
  if (fail) process.exit(1);
}
main();
