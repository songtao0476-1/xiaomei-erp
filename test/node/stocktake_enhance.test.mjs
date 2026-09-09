// 库存盘点增强（v1.4）后端冒烟：抽盘/多仓/审批流(复核)/盘亏原因/差异报表
// 运行：node --experimental-sqlite test/node/stocktake_enhance.test.mjs
import { readFileSync, readdirSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import * as S from '../../worker/src/store.js';

const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
const migDir = new URL('../../worker/schema_migrations/', import.meta.url);
const migs = readdirSync(migDir).filter(f => /^\d\d\d_.*\.sql$/.test(f)).sort();
console.log('migrations:', migs.join(', '));

let pass = 0, fail = 0;
function t(name, cond, extra = '') { if (cond) { pass++; console.log(`  ✅ ${name}`); } else { fail++; console.log(`  ❌ ${name} ${extra}`); } }

async function main() {
  const db = makeD1();
  applySql(db, schema);
  for (const f of migs) { applySql(db, readFileSync(new URL(f, migDir), 'utf8')); }
  const O = 7;
  // 基础：2 仓库、3 商品（含1 分类）、库存
  db.prepare(`INSERT INTO warehouses(owner,name) VALUES(?,?)`).bind(O, '中心库').run();
  const w1 = Number(db.prepare(`SELECT last_insert_rowid() AS id`).first().id);
  db.prepare(`INSERT INTO warehouses(owner,name) VALUES(?,?)`).bind(O, '服务站A').run();
  const w2 = Number(db.prepare(`SELECT last_insert_rowid() AS id`).first().id);
  db.prepare(`INSERT INTO categories(owner,name) VALUES(?,?)`).bind(O, '滤芯').run();
  const c1 = Number(db.prepare(`SELECT last_insert_rowid() AS id`).first().id);
  const mk = (name, cat, cost) => {
    db.prepare(`INSERT INTO products(owner,name,category_id,cost_price,unit,safety_stock,created_at) VALUES(?,?,?,?,?,?,?)`)
      .bind(O, name, cat, cost, '个', 5, Date.now()).run();
    return Number(db.prepare(`SELECT last_insert_rowid() AS id`).first().id);
  };
  const p1 = mk('机油滤芯', c1, 20), p2 = mk('空气滤芯', c1, 35), p3 = mk('液压油管', null, 80);
  const seed = (p, w, q) => db.prepare(`INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)`).bind(O, p, w, q).run();
  seed(p1, w1, 100); seed(p2, w1, 50); seed(p3, w1, 30);
  seed(p1, w2, 10); seed(p3, w2, 5);

  // 1) 全盘单仓
  let full = await S.createStockTake(db, O, { warehouse_ids: [w1], kind: 'full' });
  t('全盘建单快照该仓3商品', !full.error && full.ids.length === 1 && full.itemCount === 3, JSON.stringify(full));
  const fullId = full.ids[0];
  let det = await S.getStockTake(db, fullId, O);
  t('全盘默认 kind=full + status=counting', det.kind === 'full' && det.status === 'counting' && det.batch_no === null, JSON.stringify({ kind: det.kind, status: det.status }));

  // 2) 录实盘 + 盘亏原因
  let its = await S.getStockTakeItems(db, fullId, O);
  const it1 = its.find(x => x.product_id === p1);
  await S.setStockTakeItemCount(db, O, it1.id, { counted: 90, loss_reason: '破损' });
  let upd = await S.getStockTakeItems(db, fullId, O).then(r => r.find(x => x.id === it1.id));
  t('录实盘90 + 盘亏原因=破损', upd.counted_qty === 90 && upd.loss_reason === '破损', JSON.stringify({ c: upd.counted_qty, r: upd.loss_reason }));

  // 3) 提交复核 → reviewing；再改被锁定
  let sub = await S.submitStockTakeForReview(db, O, fullId);
  let stNow = await S.getStockTake(db, fullId, O);
  t('提交复核 → reviewing, diff=1', !sub.error && sub.diff_count === 1 && stNow.status === 'reviewing', JSON.stringify({ ok: sub.ok, status: stNow.status }));
  let locked = await S.setStockTakeItemCount(db, O, it1.id, { counted: 88 });
  t('reviewing 下锁定编辑', locked.error === 'locked');

  // 4) 复核驳回 → counting 可改
  let rej = await S.rejectStockTake(db, O, fullId, '请复核损耗');
  stNow = await S.getStockTake(db, fullId, O);
  t('复核驳回回 counting', !rej.error && stNow.status === 'counting', JSON.stringify({ ok: rej.ok, status: stNow.status }));
  await S.setStockTakeItemCount(db, O, it1.id, { counted: 90 });

  // 5) 再次提交并过账
  await S.submitStockTakeForReview(db, O, fullId);
  let comp = await S.completeStockTake(db, O, fullId, { reviewer: '复核员' });
  t('过账：盘亏10(=90-100) 金额-200', !comp.error && Math.abs(comp.loss - 10) < 0.001 && Math.abs(comp.loss_amount - 200) < 0.01,
    JSON.stringify(comp));
  const st = await S.getStockTake(db, fullId, O);
  t('过账后 status=completed + reviewed_by', st.status === 'completed' && st.reviewed_by === '复核员');
  const inv1 = await db.prepare(`SELECT qty FROM inventory WHERE owner=? AND product_id=? AND warehouse_id=?`).bind(O, p1, w1).first();
  t('过账后库存 100→90', Math.abs(inv1.qty - 90) < 0.001, JSON.stringify(inv1));

  // 6) 抽盘（按分类 c1 的两商品）
  let part = await S.createStockTake(db, O, { warehouse_ids: [w1], kind: 'partial', scope: { ids: [p1, p2] }, section: 'A区', operator_name: '盘员' });
  t('抽盘建单仅纳入范围2商品', !part.error && part.itemCount === 2 && part.codes.length === 1, JSON.stringify(part));
  const pdet = await S.getStockTake(db, part.ids[0], O);
  t('抽盘记录 kind=partial + section + operator', pdet.kind === 'partial' && pdet.section === 'A区' && pdet.operator_name === '盘员');
  // 7) 抽盘范围外商品(液压油管)不应被快照
  const partItems = await S.getStockTakeItems(db, part.ids[0], O);
  t('抽盘不含范围外商品', !partItems.some(x => x.product_id === p3), partItems.map(x => x.product_id).join(','));
  // 抽盘含盘账外商品(库存0但在范围清单内) → 快照 expected=0 允许录入盘盈
  await db.prepare(`UPDATE inventory SET qty=0 WHERE owner=? AND product_id=? AND warehouse_id=?`).bind(O, p3, w1).run();
  let zero = await S.createStockTake(db, O, { warehouse_ids: [w1], kind: 'partial', scope: [p3] });
  let zit = await S.getStockTakeItems(db, zero.ids[0], O);
  t('抽盘可纳入账面0商品(expected=0)以盘盘盈', zit.length === 1 && zit[0].expected_qty === 0, JSON.stringify(zit[0]));

  // 8) 多仓一次建单 → 同 batch_no、2 张单
  let multi = await S.createStockTake(db, O, { warehouse_ids: [w1, w2], kind: 'full', note: '双仓月盘' });
  t('多仓建单返回2张单(w1:p1/p2两件 w2:p1/p3两件=4)', !multi.error && multi.ids.length === 2 && multi.itemCount === 4, JSON.stringify(multi));
  let a = await S.getStockTake(db, multi.ids[0], O), b = await S.getStockTake(db, multi.ids[1], O);
  t('两单共享 batch_no', !!a.batch_no && a.batch_no === b.batch_no && a.warehouse_id !== b.warehouse_id);
  let bl = await S.listStockTakes(db, O, { batch_no: a.batch_no });
  t('按 batch_no 过滤到2张', bl.rows.length === 2, JSON.stringify(bl.rows.map(r => r.warehouse_id)));

  // 9) 差异报表（按仓库）含已完成 full 单的盘亏
  await S.submitStockTakeForReview(db, O, multi.ids[0]);
  await S.completeStockTake(db, O, multi.ids[0], { reviewer: 'x' });
  await S.submitStockTakeForReview(db, O, multi.ids[1]);
  await S.completeStockTake(db, O, multi.ids[1], { reviewer: 'x' });
  const rep = await S.stockTakeDiffReport(db, O, { group: 'warehouse' });
  t('差异报表返回行+合计', rep.rows.length >= 1 && rep.totals.items >= 1 && typeof rep.totals.loss_qty === 'number', JSON.stringify({ rows: rep.rows.length, totals: rep.totals }));
  const repW = rep.rows.find(r => r.key === '中心库');
  t('报表中心库行含盘亏量', !!repW && Number(repW.loss_qty) >= 10, JSON.stringify(repW));

  console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}
main().catch(e => { console.error('RUN ERR', e); process.exit(1); });
