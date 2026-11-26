// v3.25 会计凭证与总账：科目种子 / 借贷必平 / 过账锁定 / 试算平衡恒等 / 明细账 / 资产负债表平衡 / 自动生凭证
// 运行：node --experimental-sqlite test/node/accounting.test.mjs
import { readFileSync, readdirSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import {
  createWarehouse, createProduct, adjustInventory,
  createSale, confirmSale, createPurchase, confirmPurchase, addExpense,
} from '../../worker/src/store.js';
import {
  seedAccounts, listAccounts, createAccount, updateAccount,
  createVoucher, updateVoucher, postVoucher, voidVoucher, getVoucher, listVouchers, deleteVoucher,
  reportTrialBalance, reportAccountBalance, reportLedger, reportBalanceSheet, autoVoucherFromOrder,
  DEFAULT_ACCOUNTS, ACC,
} from '../../worker/src/accounting.js';

const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
let pass = 0, fail = 0;
function t(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} ${extra}`); }
}
const near = (a, b, eps = 0.01) => Math.abs(Number(a) - Number(b)) < eps;

async function main() {
  const db = makeD1();
  applySql(db, schema);
  const migDir = new URL('../../worker/schema_migrations/', import.meta.url);
  for (const f of readdirSync(migDir).filter(x => x.endsWith('.sql')).sort()) applySql(db, readFileSync(new URL(f, migDir), 'utf8'));
  const owner = 3250;
  db.exec(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(${owner},'a@t','会计','商户','x',${Date.now()})`);
  const wh = await createWarehouse(db, owner, '中心库');
  const p1 = await createProduct(db, owner, { name: '液压滤芯', unit: '个', cost_price: 120, sale_price: 200 });
  await adjustInventory(db, owner, p1, wh, 100);
  db.raw.prepare(`INSERT INTO customers(owner,name,contact,phone) VALUES(?, '内蒙路桥','张','1')`).run(owner);
  const cust = db.raw.prepare(`SELECT id FROM customers WHERE owner=? AND name=?`).get(owner, '内蒙路桥');
  db.raw.prepare(`INSERT INTO suppliers(owner,name,phone) VALUES(?, '中联配件厂', '1')`).run(owner);
  const sup = db.raw.prepare(`SELECT id FROM suppliers WHERE owner=? AND name=?`).get(owner, '中联配件厂');

  // ---------- [1] 科目种子 ----------
  console.log('\n[1] 科目种子（幂等）');
  const s1 = await seedAccounts(db, owner);
  t('首次播种返回 seeded>0', s1.seeded === DEFAULT_ACCOUNTS.length, JSON.stringify(s1));
  const s2 = await seedAccounts(db, owner);
  t('二次播种幂等（seeded=0, existed>0）', s2.seeded === 0 && s2.existed > 0, JSON.stringify(s2));
  const accs = await listAccounts(db, owner);
  t('科目数 = 默认科目数', accs.length === DEFAULT_ACCOUNTS.length, `${accs.length} vs ${DEFAULT_ACCOUNTS.length}`);
  const byCode = Object.fromEntries(accs.map(a => [a.code, a]));
  t('含 1001 库存现金(asset/debit)', !!byCode['1001'] && byCode['1001'].category === 'asset' && byCode['1001'].dir === 'debit');
  t('含 2202 应付账款(liability/credit)', !!byCode['2202'] && byCode['2202'].category === 'liability' && byCode['2202'].dir === 'credit');
  t('含 6001 主营业务收入(profit/credit)', !!byCode['6001'] && byCode['6001'].category === 'profit');

  // ---------- [2] 科目 CRUD ----------
  console.log('\n[2] 科目增改');
  const na = await createAccount(db, owner, { code: '1001', name: '重复编码', category: 'asset' });
  t('重复编码被拒(code_exists)', na.error === 'code_exists', JSON.stringify(na));
  const nb = await createAccount(db, owner, { code: '6602', name: '招待费', category: 'profit', dir: 'debit' });
  t('新增科目成功', !!nb.id, JSON.stringify(nb));
  const nu = await updateAccount(db, owner, nb.id, { name: '业务招待费' });
  t('修改科目名称成功', nu.ok === true, JSON.stringify(nu));
  const accs2 = await listAccounts(db, owner);
  t('科目数 +1', accs2.length === DEFAULT_ACCOUNTS.length + 1);

  // ---------- [3] 借贷必平校验 ----------
  console.log('\n[3] 借贷必平（后端硬校验）');
  const acctAR = byCode['1122'].id, acctRev = byCode['6001'].id, acctCash = byCode['1001'].id;
  const bad = await createVoucher(db, owner, {
    vdate: Date.now(), summary: '不平的凭证',
    entries: [
      { account_id: acctAR, debit: 1000, credit: 0 },
      { account_id: acctRev, debit: 0, credit: 900 },
    ],
  });
  t('借贷不平被拒(not_balanced)', bad.error === 'not_balanced', JSON.stringify(bad));
  t('不平凭证未落库（列表为空）', (await listVouchers(db, owner)).total === 0);

  const both = await createVoucher(db, owner, {
    vdate: Date.now(),
    entries: [{ account_id: acctAR, debit: 100, credit: 100 }, { account_id: acctRev, debit: 0, credit: 100 }],
  });
  t('同行同借同贷被拒(both_sides)', both.error === 'both_sides', JSON.stringify(both));

  const noAcc = await createVoucher(db, owner, {
    vdate: Date.now(), entries: [{ account_id: 0, debit: 100, credit: 0 }],
  });
  t('缺科目被拒(account_required)', noAcc.error === 'account_required');

  const badAcc = await createVoucher(db, owner, {
    vdate: Date.now(), entries: [{ account_id: 999999, debit: 100, credit: 0 }, { account_id: acctRev, debit: 0, credit: 100 }],
  });
  t('跨账套科目被拒(bad_account)', badAcc.error === 'bad_account', JSON.stringify(badAcc));

  // ---------- [4] 正常凭证：建/查/过账 ----------
  console.log('\n[4] 凭证建/查/过账');
  const d0 = new Date('2026-09-01T10:00:00').getTime();
  const v1 = await createVoucher(db, owner, {
    vdate: d0, summary: '赊销液压滤芯 10 个',
    entries: [
      { account_id: acctAR, debit: 2000, credit: 0, party_id: cust.id },
      { account_id: acctRev, debit: 0, credit: 2000, party_id: cust.id },
    ],
  }, { id: 1, name: '张会计' });
  t('凭证创建成功且返回 id/code', !!v1.id && !!v1.code, JSON.stringify(v1));
  t('凭证号形如 记-YYYYMM-NNN', /^记-\d{6}-\d{3}$/.test(v1.code || ''), v1.code);
  const gv = await getVoucher(db, owner, v1.id);
  t('凭证详情含 2 条分录', gv.entries.length === 2, String(gv.entries.length));
  t('分录带科目编码/名称回显', gv.entries[0].account_code === '1122' && gv.entries[0].account_name === '应收账款', JSON.stringify(gv.entries[0]));
  t('制单人快照正确', gv.maker_name === '张会计', gv.maker_name);
  t('初始状态为 draft', gv.status === 'draft', gv.status);

  const vlist = await listVouchers(db, owner);
  t('凭证列表 total>=1', vlist.total >= 1, String(vlist.total));
  t('列表带 amount 汇总字段', Number(vlist.rows[0].amount) > 0, JSON.stringify(vlist.rows[0]));

  const pv = await postVoucher(db, owner, v1.id, { id: 1, name: '张会计' });
  t('过账成功', pv.ok === true && pv.status === 'posted', JSON.stringify(pv));
  const gv2 = await getVoucher(db, owner, v1.id);
  t('过账后 poster_name 落库', gv2.poster_name === '张会计', gv2.poster_name);
  t('过账后 posted_at 非空', !!gv2.posted_at);

  const rep = await postVoucher(db, owner, v1.id, { id: 1, name: 'x' });
  t('重复过账被拒(already_posted)', rep.error === 'already_posted');

  const updPosted = await updateVoucher(db, owner, v1.id, { summary: '改摘要' });
  t('已过账凭证禁止修改(posted_locked)', updPosted.error === 'posted_locked');

  const delPosted = await deleteVoucher(db, owner, v1.id);
  t('已过账凭证禁止删除(posted_locked)', delPosted.error === 'posted_locked');

  // ---------- [5] 试算平衡（会计恒等式） ----------
  console.log('\n[5] 试算平衡');
  // 再补一张：付现购货 500（现金减少，库存增加）
  const acctInv = byCode['1405'].id;
  const v2 = await createVoucher(db, owner, {
    vdate: new Date('2026-09-02T10:00:00').getTime(), summary: '现购库存商品',
    entries: [
      { account_id: acctInv, debit: 500, credit: 0 },
      { account_id: acctCash, debit: 0, credit: 500 },
    ],
  }, { id: 1, name: '张会计' });
  await postVoucher(db, owner, v2.id, { id: 1, name: '张会计' });
  // 再补一张：收回应收 800
  const v3 = await createVoucher(db, owner, {
    vdate: new Date('2026-09-03T10:00:00').getTime(), summary: '收回应收账款',
    entries: [
      { account_id: acctCash, debit: 800, credit: 0 },
      { account_id: acctAR, debit: 0, credit: 800, party_id: cust.id },
    ],
  }, { id: 1, name: '张会计' });
  await postVoucher(db, owner, v3.id, { id: 1, name: '张会计' });

  const tb = await reportTrialBalance(db, owner);
  t('试算平衡 balanced=true', tb.balanced === true, JSON.stringify({ d: tb.total_debit, c: tb.total_credit, diff: tb.diff }));
  t('Σ借方余额 == Σ贷方余额', near(tb.total_debit, tb.total_credit), `${tb.total_debit} vs ${tb.total_credit}`);
  // 手工核对：AR 借2000-贷800=1200；现金 借800-贷500=300；库存 借500=500；收入 贷2000
  // 借方合计 = 1200+300+500 = 2000；贷方合计 = 2000 ✓
  t('借方合计 = 2000', near(tb.total_debit, 2000), String(tb.total_debit));
  const arRow = tb.rows.find(r => r.code === '1122');
  t('应收账款余额 = 1200', arRow && near(arRow.balance, 1200), arRow && String(arRow.balance));
  t('应收账款方向为 debit', arRow && arRow.dir === 'debit');

  // ---------- [6] 科目余额表 / 明细账 ----------
  console.log('\n[6] 科目余额表 / 明细账');
  const ab = await reportAccountBalance(db, owner);
  t('科目余额表返回 rows', Array.isArray(ab.rows) && ab.rows.length > 0);
  const abAR = ab.rows.find(r => r.code === '1122');
  t('余额表 AR 本期借2000/贷800', near(abAR.period_debit, 2000) && near(abAR.period_credit, 800), JSON.stringify({ d: abAR.period_debit, c: abAR.period_credit }));

  const led = await reportLedger(db, owner, acctAR);
  t('明细账返回 2 条分录', led.rows.length === 2, String(led.rows.length));
  t('明细账逐行余额：第1行2000、第2行1200', near(led.rows[0].balance, 2000) && near(led.rows[1].balance, 1200),
    led.rows.map(r => r.balance).join(','));
  t('明细账合计借2000/贷800', near(led.total_debit, 2000) && near(led.total_credit, 800));
  t('明细账期末余额 1200', near(led.end_balance, 1200), String(led.end_balance));
  t('明细账带凭证号回显', !!led.rows[0].voucher_code);

  // ---------- [7] 资产负债表（资产 = 负债 + 权益） ----------
  console.log('\n[7] 资产负债表');
  const bs = await reportBalanceSheet(db, owner);
  // 资产：AR 1200 + 现金 300 + 库存 500 = 2000；负债 0；权益 = 本年利润(收入2000) = 2000
  t('资产合计 = 2000', near(bs.total_assets, 2000), String(bs.total_assets));
  t('本年利润 = 2000', near(bs.current_profit, 2000), String(bs.current_profit));
  t('权益合计(含利润) = 2000', near(bs.total_equity, 2000), String(bs.total_equity));
  t('会计恒等式平衡 资产=负债+权益', bs.balanced === true, JSON.stringify({ a: bs.total_assets, l: bs.total_liabilities, e: bs.total_equity, diff: bs.diff }));

  // ---------- [8] 作废 ----------
  console.log('\n[8] 凭证作废');
  const vv = await voidVoucher(db, owner, v2.id, '录错金额', { id: 1, name: 'x' });
  t('已过账凭证可作废', vv.ok === true && vv.status === 'void', JSON.stringify(vv));
  const gvv = await getVoucher(db, owner, v2.id);
  t('作废原因写入摘要留痕', (gvv.summary || '').includes('作废'), gvv.summary);
  const tb2 = await reportTrialBalance(db, owner);
  t('作废后仍试算平衡', tb2.balanced === true, JSON.stringify({ d: tb2.total_debit, c: tb2.total_credit }));
  // 作废 v2(借库存500/贷现金500) 后：现金 800-0=800、库存 0、AR 1200 → 借方合计 = 800+1200 = 2000（现金补回了500）
  t('作废后借方合计 = 2000（现金补回500）', near(tb2.total_debit, 2000), String(tb2.total_debit));
  const cashRow = tb2.rows.find(r => r.code === '1001');
  t('作废后库存现金余额 = 800', cashRow && near(cashRow.balance, 800), cashRow && String(cashRow.balance));
  const invRow = tb2.rows.find(r => r.code === '1405');
  // 作废后库存商品余额归 0，试算表只列「有发生额或期初」的科目；1405 已无有效发生额故不出现在 rows 中
  t('作废后库存商品余额归 0（不出现在试算表）', !invRow || near(invRow.balance, 0), invRow && String(invRow.balance));
  const dupVoid = await voidVoucher(db, owner, v2.id, 'again', { id: 1 });
  t('重复作废被拒(already_void)', dupVoid.error === 'already_void');

  // ---------- [9] 自动生凭证 ----------
  console.log('\n[9] 业务单据自动生凭证');
  const saleId = await createSale(db, owner, { customer_id: cust.id, warehouse_id: wh }, [{ product_id: p1, qty: 10, price: 200 }]);
  await confirmSale(db, owner, saleId);
  const av = await autoVoucherFromOrder(db, owner, 'sale', saleId, { id: 1, name: '系统' });
  t('销售单自动生凭证成功', !!av.id, JSON.stringify(av));
  const avv = await getVoucher(db, owner, av.id);
  t('自动凭证含 4 条分录（应收/收入/成本/库存）', avv.entries.length === 4, String(avv.entries.length));
  const avAR = avv.entries.find(e => e.account_code === '1122');
  const avRev = avv.entries.find(e => e.account_code === '6001');
  t('自动凭证：借应收 2000', avAR && near(avAR.debit, 2000), avAR && String(avAR.debit));
  t('自动凭证：贷收入 2000', avRev && near(avRev.credit, 2000), avRev && String(avRev.credit));
  t('自动凭证借贷平衡', near(
    avv.entries.reduce((s, e) => s + Number(e.debit), 0),
    avv.entries.reduce((s, e) => s + Number(e.credit), 0)));
  t('自动凭证状态为 draft', avv.status === 'draft');

  const avDup = await autoVoucherFromOrder(db, owner, 'sale', saleId, { id: 1 });
  t('同单据重复生凭证被拒(already_exists)', avDup.error === 'already_exists', JSON.stringify(avDup));

  const purId = await createPurchase(db, owner, { supplier_id: sup.id, warehouse_id: wh }, [{ product_id: p1, qty: 5, price: 120 }]);
  await confirmPurchase(db, owner, purId);
  const av2 = await autoVoucherFromOrder(db, owner, 'purchase', purId, { id: 1, name: '系统' });
  t('采购单自动生凭证成功', !!av2.id, JSON.stringify(av2));
  const av2v = await getVoucher(db, owner, av2.id);
  const av2AP = av2v.entries.find(e => e.account_code === '2202');
  t('自动凭证：贷应付 600', av2AP && near(av2AP.credit, 600), av2AP && String(av2AP.credit));

  const expR = await addExpense(db, owner, { amount: 300, category: '水电' }, 1);
  const av3 = await autoVoucherFromOrder(db, owner, 'expense', expR.id, { id: 1 });
  t('费用单自动生凭证成功', !!av3.id, JSON.stringify(av3));
  const av3v = await getVoucher(db, owner, av3.id);
  t('自动凭证：借管理费用 300', av3v.entries.some(e => e.account_code === '6402' && near(e.debit, 300)));

  const avBad = await autoVoucherFromOrder(db, owner, 'unknown_type', 1, { id: 1 });
  t('非法类型被拒(bad_type)', avBad.error === 'bad_type');

  const tb3 = await reportTrialBalance(db, owner);
  t('自动生凭证后仍试算平衡', tb3.balanced === true, JSON.stringify({ d: tb3.total_debit, c: tb3.total_credit, diff: tb3.diff }));

  console.log(`\n===== 会计凭证与总账测试：通过 ${pass} / 失败 ${fail} =====`);
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error('测试异常：', e); process.exit(1); });
