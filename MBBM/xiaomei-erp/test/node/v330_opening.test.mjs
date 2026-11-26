// 期初开账（v3.30）——期初余额 / 试算平衡 / 一键平衡 / 期初库存 / 每账套免费开账 10 次
// 运行：node --experimental-sqlite test/node/v330_opening.test.mjs
import { readFileSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import { seedAccounts } from '../../worker/src/accounting.js';
import {
  OPENING_CORE, saveOpeningBalances, getOpeningBalance, openingCheck, autoBalanceOpening,
} from '../../worker/src/accounting.js';
import {
  FREE_OPENING_QUOTA, openingQuota, recordOpening, listOpenings,
  getOpeningSnapshot, setOpeningSnapshot, setOpeningStocks,
  createWarehouse, createProduct,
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
  const owner = 7001;
  db.exec(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(7001,'op@t','开账商','商贸','x',${Date.now()})`);

  console.log('\n[1] 科目表播种 + 期初余额录入');
  await seedAccounts(db, owner);
  let chk = await openingCheck(db, owner);
  t('空账套期初天然平衡', chk.balanced === true && chk.debit_total === 0 && chk.credit_total === 0, JSON.stringify(chk));
  t('期初核心科目清单非空', OPENING_CORE.length >= 10, String(OPENING_CORE.length));
  const saved = await saveOpeningBalances(db, owner, [
    { code: '1002', balance: 50000 },
    { code: '4001', balance: 50000 },
  ]);
  t('期初余额批量写入 2 条', saved.saved === 2, JSON.stringify(saved));
  t('单科目期初读取 = 50000', (await getOpeningBalance(db, owner, '1002')) === 50000);
  chk = await openingCheck(db, owner);
  t('借贷各 50000 试算平衡', chk.balanced && chk.debit_total === 50000 && chk.credit_total === 50000, JSON.stringify(chk));
  t('资产/权益分组合计正确', chk.asset_total === 50000 && chk.equity_total === 50000, JSON.stringify(chk));
  t('未知科目编码被跳过', (await saveOpeningBalances(db, owner, [{ code: '9999', balance: 1 }])).skipped.length === 1);

  console.log('\n[2] 借贷不平 → 一键差额计入实收资本');
  await saveOpeningBalances(db, owner, [{ code: '1002', balance: 60000 }]);
  chk = await openingCheck(db, owner);
  t('借方多 10000 → 不平衡', !chk.balanced && chk.diff === 10000, JSON.stringify(chk));
  const fixed = await autoBalanceOpening(db, owner);
  t('一键平衡后 4001 补至 60000', fixed.balanced === true && (await getOpeningBalance(db, owner, '4001')) === 60000, JSON.stringify(fixed));

  console.log('\n[3] 期初库存数量（覆盖语义 + 留痕）');
  const wh = await createWarehouse(db, owner, '总仓', '长沙', {});
  const pid = await createProduct(db, owner, { name: '期初商品', cost_price: 10, sale_price: 20 });
  const wid = Number(wh.id || wh);
  t('仓库/商品创建成功', wid > 0 && Number(pid) > 0, `${wid}/${pid}`);
  let st = await setOpeningStocks(db, owner, [{ product_id: pid, warehouse_id: wid, qty: 20 }]);
  let inv = db.q('SELECT qty FROM inventory WHERE owner=? AND product_id=? AND warehouse_id=?', owner, pid, wid)[0];
  t('期初数量 20 落库', st.saved === 1 && Number(inv.qty) === 20, JSON.stringify(st) + JSON.stringify(inv));
  st = await setOpeningStocks(db, owner, [{ product_id: pid, warehouse_id: wid, qty: 15 }]);
  inv = db.q('SELECT qty FROM inventory WHERE owner=? AND product_id=? AND warehouse_id=?', owner, pid, wid)[0];
  t('再次录入 15 为覆盖（非累加）', Number(inv.qty) === 15, JSON.stringify(inv));
  const logs = db.q('SELECT COUNT(*) c FROM stock_logs WHERE owner=?', owner)[0];
  t('每次期初调整均留痕 stock_logs', Number(logs.c) === 2, String(logs.c));
  t('非法入参（缺仓库）被跳过', (await setOpeningStocks(db, owner, [{ product_id: pid, qty: 5 }])).skipped.length === 1);

  console.log('\n[4] 每账套免费开账 10 次（配额计次）');
  let q = await openingQuota(db, owner);
  t('初始额度 10 次未使用', q.limit === FREE_OPENING_QUOTA && q.limit === 10 && q.used === 0 && q.remaining === 10, JSON.stringify(q));
  for (let i = 1; i <= 10; i++) await recordOpening(db, owner, { mode: 'opening', stock_items: 1, stock_amount: 150 });
  q = await openingQuota(db, owner);
  t('开账 10 次后额度耗尽', q.used === 10 && q.remaining === 0, JSON.stringify(q));
  const over = await recordOpening(db, owner, { mode: 'opening' });
  t('第 11 次被拒（quota_exceeded）', over.error === 'quota_exceeded', JSON.stringify(over));
  const rec = await listOpenings(db, owner);
  t('开账记录留存 10 条且序号递增', rec.length === 10 && rec[0].seq === 1 && rec[9].seq === 10, JSON.stringify(rec.map(r => r.seq)));

  console.log('\n[5] 期初快照（审计回显）');
  const snap = { at: Date.now(), mode: 'opening', balances: [{ code: '1002', balance: 60000 }], stocks: [{ product_id: pid, warehouse_id: wid, qty: 15 }], check: { balanced: true } };
  await setOpeningSnapshot(db, owner, snap);
  const got = await getOpeningSnapshot(db, owner);
  t('快照写入并可回读', got && got.check.balanced === true && got.balances[0].balance === 60000, JSON.stringify(got));

  console.log('\n[6] 多账套隔离');
  const owner2 = 7002;
  db.exec(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(7002,'op2@t','开账商2','商贸','x',${Date.now()})`);
  await seedAccounts(db, owner2);
  const q2 = await openingQuota(db, owner2);
  t('新账套额度独立（10 次）', q2.used === 0 && q2.remaining === 10, JSON.stringify(q2));
  t('账套2 期初余额不受账套1 影响', (await getOpeningBalance(db, owner2, '1002')) === 0);

  console.log(`\n===== 期初开账：${pass} 通过 / ${fail} 失败 =====`);
  if (fail) process.exit(1);
}

main();
