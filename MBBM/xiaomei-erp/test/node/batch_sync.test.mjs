// 批次自洽修复（v3.15）后端冒烟：盘点/库存调整/调拨对 track_batch=1 商品须同步维护批次
// 不变量：每仓 Σ product_batches.qty(status=1) 应随 inventory.qty 同步变化
// 运行：node --experimental-sqlite test/node/batch_sync.test.mjs
import { readFileSync, readdirSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import * as S from '../../worker/src/store.js';

const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
const migDir = new URL('../../worker/schema_migrations/', import.meta.url);
const migs = readdirSync(migDir).filter(f => /^\d\d\d_.*\.sql$/.test(f)).sort();
let pass = 0, fail = 0;
function t(name, cond, extra = '') { if (cond) { pass++; console.log(`  ✅ ${name}`); } else { fail++; console.log(`  ❌ ${name} ${extra}`); } }

async function batchTotal(db, owner, pid, wid) {
  const r = await db.prepare(`SELECT COALESCE(SUM(qty),0) AS q FROM product_batches WHERE owner=? AND product_id=? AND warehouse_id=? AND status=1`).bind(owner, pid, wid).first();
  return Number(r.q);
}
async function invQty(db, owner, pid, wid) {
  const r = await db.prepare(`SELECT qty FROM inventory WHERE owner=? AND product_id=? AND warehouse_id=?`).bind(owner, pid, wid).first();
  return r ? Number(r.qty) : 0;
}
const mkpid = (db, owner, cost, track) => {
  db.prepare(`INSERT INTO products(owner,name,cost_price,unit,track_batch,created_at) VALUES(?,?,?,?,?,?)`)
    .bind(owner, '批次品' + Math.random().toString(36).slice(2, 7), cost, '个', track, Date.now()).run();
  return Number(db.prepare(`SELECT last_insert_rowid() AS id`).first().id);
};

async function main() {
  const db = makeD1();
  applySql(db, schema);
  for (const f of migs) applySql(db, readFileSync(new URL(f, migDir), 'utf8'));
  const O = 7;
  db.prepare(`INSERT INTO warehouses(owner,name) VALUES(?,?)`).bind(O, 'A仓').run();
  const wA = Number(db.prepare(`SELECT last_insert_rowid() AS id`).first().id);
  db.prepare(`INSERT INTO warehouses(owner,name) VALUES(?,?)`).bind(O, 'B仓').run();
  const wB = Number(db.prepare(`SELECT last_insert_rowid() AS id`).first().id);

  // ===== 场景1：库存调整（adjustInventory）对批次商品 =====
  const pb = mkpid(db, O, 12, 1); // 批次品 cost12
  // 先补 10 个批次 A01 + inventory 基线 10（模拟采购确认已同时建批+建库存）
  await S.addBatchStock(db, O, { productId: pb, warehouseId: wA, batchNo: 'A01', producedAt: '2026-01-01', expireAt: '2026-12-31', qty: 10, cost: 12, refType: 'purchase', refId: 1 });
  await db.prepare(`INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)`).bind(O, pb, wA, 10).run();
  t('加批+基线后 inventory==batch==10', (await invQty(db, O, pb, wA)) === 10 && (await batchTotal(db, O, pb, wA)) === 10);
  // 库存调整 +5 → inventory 15，batch 15（应新增调整批）
  await S.adjustInventory(db, O, pb, wA, 5, '盘点多收');
  t('调整+5 → inventory==batch==15', (await invQty(db, O, pb, wA)) === 15 && (await batchTotal(db, O, pb, wA)) === 15);
  // 库存调整 -8 → inventory 7，batch 7（FEFO 扣：先扣到期早？此处只有 A01(2026-12) + 调整批(无到期)）
  const r1 = await S.adjustInventory(db, O, pb, wA, -8, '盘亏');
  t('调整-8 → inventory==batch==7', (await invQty(db, O, pb, wA)) === 7 && (await batchTotal(db, O, pb, wA)) === 7, JSON.stringify(r1));
  // 负调整超出批总量 → 不允许把 batch 扣成负，库存仍按实盘下调，返回 warning
  const over = await S.adjustInventory(db, O, pb, wA, -100, '超扣');
  t('负调整超批量不抛错且给warning', !over.error && !!over.warning, JSON.stringify(over));
  t('负调整超量后 batch>=0', (await batchTotal(db, O, pb, wA)) >= 0);

  // ===== 场景2：盘点过账对批次商品 =====
  const pc = mkpid(db, O, 30, 1); // 另一批次品
  await S.addBatchStock(db, O, { productId: pc, warehouseId: wA, batchNo: 'C01', expireAt: '2026-12-31', qty: 100, cost: 30, refType: 'purchase', refId: 2 });
  const full = await S.createStockTake(db, O, { warehouse_ids: [wA], kind: 'full' });
  const fid = full.ids[0];
  // 全盘快照应含 pc（batch 商品在 inventory 有 qty，需有 inventory 行）。先确保 inv 行存在
  // addBatchStock 未建 inventory 行 → 建单前补 inventory 100
  await db.prepare(`INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)`).bind(O, pc, wA, 100).run();
  // 重新建单以纳入 pc
  const full2 = await S.createStockTake(db, O, { warehouse_ids: [wA], kind: 'full' });
  const f2id = full2.ids[0];
  let its = await S.getStockTakeItems(db, f2id, O);
  const itPc = its.find(x => x.product_id === pc);
  t('盘点快照含批次品pc', !!itPc, JSON.stringify({ n: its.length, has: !!itPc }));
  // 实盘 90（盘亏10）
  await S.setStockTakeItemCount(db, O, itPc.id, { counted: 90, loss_reason: '过期报废' });
  await S.submitStockTakeForReview(db, O, f2id);
  const cmp = await S.completeStockTake(db, O, f2id, { reviewer: 'x' });
  t('批次品盘点过账成功且batch=90', !cmp.error && (await invQty(db, O, pc, wA)) === 90 && (await batchTotal(db, O, pc, wA)) === 90, JSON.stringify(cmp));
  t('批次品盘点loss_amount=10*30=300', Math.abs(cmp.loss_amount - 300) < 0.01, JSON.stringify(cmp));

  // ===== 场景3：调拨 confirmTransfer 对批次商品（跨仓保批次身份）=====
  const pd = mkpid(db, O, 8, 1);
  await S.addBatchStock(db, O, { productId: pd, warehouseId: wA, batchNo: 'D01', producedAt: '2026-02-01', expireAt: '2026-11-30', qty: 50, cost: 8, refType: 'purchase', refId: 3 });
  await db.prepare(`INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)`).bind(O, pd, wA, 50).run();
  // 建调拨单 from wA to wB 20
  const trItems = [{ product_id: pd, qty: 20 }];
  const tid = await S.createTransfer(db, O, { from_wh: wA, to_wh: wB, note: '补货' }, trItems);
  const cf = await S.confirmTransfer(db, O, tid);
  t('批次调拨成功', !cf.error, JSON.stringify(cf));
  t('调拨后 A仓 inv==batch==30', (await invQty(db, O, pd, wA)) === 30 && (await batchTotal(db, O, pd, wA)) === 30);
  t('调拨后 B仓 inv==batch==20', (await invQty(db, O, pd, wB)) === 20 && (await batchTotal(db, O, pd, wB)) === 20);
  // B 仓应保留批次 D01 与到期日（批次身份搬移）
  const bRow = await db.prepare(`SELECT batch_no, expire_at, qty, cost FROM product_batches WHERE owner=? AND product_id=? AND warehouse_id=? AND qty>0`).bind(O, pd, wB).first();
  t('B仓新批保留 D01/2026-11-30/20/cost8', bRow && bRow.batch_no === 'D01' && bRow.expire_at === '2026-11-30' && Number(bRow.qty) === 20 && Number(bRow.cost) === 8, JSON.stringify(bRow));
  // 调拨后普通商品不受影响（回归）
  const norm = mkpid(db, O, 5, 0);
  await db.prepare(`INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)`).bind(O, norm, wA, 40).run();
  const tid2 = await S.createTransfer(db, O, { from_wh: wA, to_wh: wB }, [{ product_id: norm, qty: 15 }]);
  const cf2 = await S.confirmTransfer(db, O, tid2);
  t('普通品调拨回归', !cf2.error && (await invQty(db, O, norm, wA)) === 25 && (await invQty(db, O, norm, wB)) === 15, JSON.stringify(cf2));

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error('RUN ERR', e); process.exit(1); });
