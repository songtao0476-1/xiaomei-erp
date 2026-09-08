// 批次与保质期 / 库存健康度 —— 真实单测（node:sqlite 内存库 + 真 store.js 函数）
// 运行：node --experimental-sqlite test/node/batch.test.mjs
import { readFileSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import {
  createWarehouse, createProduct, createPurchase, confirmPurchase, createSale, confirmSale,
  adjustInventory, listBatches, batchExpiring, initBatchesFromStock, traceBatches, reportInventoryHealth,
  batchDaysLeft, batchStatusOf, cnDateStr,
} from '../../worker/src/store.js';

const DAY = 86400000;
const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
// 历史迁移（002 多单位 / 003 分享流转 / 004 物料档案）已部分合入 schema.sql，逐条容错叠加
const MIG = ['002_multi_unit.sql', '003_share_flow.sql', '004_material_model_note.sql', '005_batch_expiry.sql']
  .map(f => readFileSync(new URL(`../../worker/schema_migrations/${f}`, import.meta.url), 'utf8'));

let pass = 0, fail = 0;
function t(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} ${extra}`); }
}
const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;

async function main() {
  const db = makeD1();
  applySql(db, schema);
  for (const m of MIG) applySql(db, m);
  const owner = 1001;
  db.exec(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(1001,'t@t','测试','测试商户','x',${Date.now()})`);

  // ---------- 纯函数：到期日计算 ----------
  console.log('\n[1] 到期日与分桶（纯函数）');
  const today = cnDateStr(Date.now());
  t('今天到期 → 剩余0天', batchDaysLeft(today) === 0, `got ${batchDaysLeft(today)}`);
  t('+10天 → 剩余10天', batchDaysLeft(cnDateStr(Date.now() + 10 * DAY)) === 10);
  t('-1天 → 已过期(-1)', batchDaysLeft(cnDateStr(Date.now() - DAY)) === -1);
  t('空值 → null', batchDaysLeft('') === null && batchDaysLeft(null) === null);
  t('状态: expired', batchStatusOf(cnDateStr(Date.now() - DAY)) === 'expired');
  t('状态: d7', batchStatusOf(cnDateStr(Date.now() + 5 * DAY)) === 'd7');
  t('状态: d30', batchStatusOf(cnDateStr(Date.now() + 20 * DAY)) === 'd30');
  t('状态: d90', batchStatusOf(cnDateStr(Date.now() + 60 * DAY)) === 'd90');
  t('状态: ok', batchStatusOf(cnDateStr(Date.now() + 200 * DAY)) === 'ok');
  t('状态: none', batchStatusOf('') === 'none');

  // ---------- 建基础档案 ----------
  const wh = await createWarehouse(db, owner, '主仓', 'A区');
  const pMilk = await createProduct(db, owner, { name: '鲜牛奶', unit: '盒', cost_price: 0, sale_price: 5, track_batch: 1, shelf_life_days: 180 });
  const pWater = await createProduct(db, owner, { name: '矿泉水', unit: '瓶', cost_price: 1, sale_price: 2, track_batch: 0 });

  // ---------- 采购入库建批 ----------
  console.log('\n[2] 采购入库建批');
  const exp30 = cnDateStr(Date.now() + 30 * DAY);
  const exp10 = cnDateStr(Date.now() + 10 * DAY);
  const po1 = await createPurchase(db, owner, { supplier_id: null, warehouse_id: wh, note: '第一批' },
    [{ product_id: pMilk, qty: 100, price: 3, unit: '盒', batch_no: 'B01', produced_at: today, expire_at: exp30 }]);
  const c1 = await confirmPurchase(db, owner, po1);
  t('入库返回建批数=1', c1.batches === 1, JSON.stringify(c1));
  let bs = (await listBatches(db, owner, { productId: pMilk })).rows;
  t('批次1条', bs.length === 1, JSON.stringify(bs));
  t('批号 B01 / 数量100 / 成本3', bs[0].batch_no === 'B01' && bs[0].qty === 100 && bs[0].cost === 3);
  t('到期日正确', bs[0].expire_at === exp30);
  t('剩余天数≈30', bs[0].days_left === 30);

  const po2 = await createPurchase(db, owner, { supplier_id: null, warehouse_id: wh, note: '第二批' },
    [{ product_id: pMilk, qty: 50, price: 3.2, unit: '盒', batch_no: 'B02', produced_at: today, expire_at: exp10 }]);
  await confirmPurchase(db, owner, po2);
  bs = (await listBatches(db, owner, { productId: pMilk })).rows;
  t('两批并存', bs.length === 2);
  const b01 = bs.find(b => b.batch_no === 'B01'), b02 = bs.find(b => b.batch_no === 'B02');
  t('B02 独立批次 50/3.2', !!b02 && b02.qty === 50 && b02.cost === 3.2);
  t('台账按到期日升序（B02 在前）', bs[0].batch_no === 'B02', bs.map(b => b.batch_no).join(','));

  // 同批号同到期日再加 → 合并 + 移动加权成本
  await confirmPurchase(db, owner, await createPurchase(db, owner, { supplier_id: null, warehouse_id: wh },
    [{ product_id: pMilk, qty: 50, price: 4, unit: '盒', batch_no: 'B01', expire_at: exp30 }]));
  bs = (await listBatches(db, owner, { productId: pMilk })).rows;
  const b01b = bs.find(b => b.batch_no === 'B01');
  t('同批号合并数量 150', b01b.qty === 150, String(b01b.qty));
  t('移动加权成本 (100*3+50*4)/150=3.3333', Math.abs(b01b.cost - 3.3333) < 0.001, String(b01b.cost));

  // ---------- 销售出库 FEFO 扣批 ----------
  console.log('\n[3] 销售出库 FEFO 先出快过期的');
  const so1 = await createSale(db, owner, { customer_id: null, warehouse_id: wh, pay_method: 'cash', note: '' },
    [{ product_id: pMilk, qty: 80, price: 5, unit: '盒' }]);
  const s1 = await confirmSale(db, owner, so1);
  t('出库跨2个批次', s1.batches && s1.batches[0].used.length === 2, JSON.stringify(s1.batches));
  const used = s1.batches[0].used;
  t('先扣 B02(50)', used[0].batch_no === 'B02' && used[0].qty === 50, JSON.stringify(used[0]));
  t('再扣 B01(30)', used[1].batch_no === 'B01' && used[1].qty === 30, JSON.stringify(used[1]));
  bs = (await listBatches(db, owner, { productId: pMilk })).rows;
  t('B02 清零', bs.find(b => b.batch_no === 'B02').qty === 0);
  t('B01 剩 120', bs.find(b => b.batch_no === 'B01').qty === 120, String(bs.find(b => b.batch_no === 'B01').qty));
  const trace = await traceBatches(db, owner, 'sale', so1);
  t('批次流水可追溯2条', trace.length === 2, JSON.stringify(trace.map(x => x.batch_no)));

  // ---------- 临期预警 ----------
  console.log('\n[4] 临期/过期预警');
  const exp5 = cnDateStr(Date.now() + 5 * DAY);
  const expOld = cnDateStr(Date.now() - 3 * DAY);
  await confirmPurchase(db, owner, await createPurchase(db, owner, { supplier_id: null, warehouse_id: wh },
    [{ product_id: pMilk, qty: 10, price: 3, unit: '盒', batch_no: 'B03', expire_at: exp5 },
     { product_id: pMilk, qty: 7, price: 3, unit: '盒', batch_no: 'B04', expire_at: expOld }]));
  const exp = await batchExpiring(db, owner, { days: 30 });
  t('30天内预警含 B01/B03/B04', ['B01', 'B03', 'B04'].every(n => exp.rows.some(r => r.batch_no === n)), JSON.stringify(exp.rows.map(r => r.batch_no)));
  t('过期桶数量=7', exp.buckets.expired.qty === 7, JSON.stringify(exp.buckets.expired));
  t('7天内桶数量=10', exp.buckets.d7.qty === 10, JSON.stringify(exp.buckets.d7));
  t('预警批次数=3', exp.alert_count === 3, String(exp.alert_count));
  t('预警货值>0', exp.alert_value > 0, String(exp.alert_value));

  // ---------- 过期批不可售拦截（回归，v2.10.1） ----------
  console.log('\n[4b] 过期批次拦截：FEFO 不售过期批');
  const pM2 = await createProduct(db, owner, { name: '过期货品', unit: '袋', cost_price: 0, sale_price: 3, track_batch: 1, shelf_life_days: 30 });
  const w2 = await createWarehouse(db, owner, '冷库', 'B区');
  const expFuture = cnDateStr(Date.now() + 20 * DAY);   // 未过期
  const expPast = cnDateStr(Date.now() - 2 * DAY);      // 已过期 2 天
  await confirmPurchase(db, owner, await createPurchase(db, owner, { supplier_id: null, warehouse_id: w2 },
    [{ product_id: pM2, qty: 30, price: 1, unit: '袋', batch_no: 'NEW', expire_at: expFuture },
     { product_id: pM2, qty: 10, price: 1, unit: '袋', batch_no: 'OLD', expire_at: expPast }]));
  let m2bs = (await listBatches(db, owner, { productId: pM2, warehouseId: w2 })).rows;
  t('建了 NEW30/未过期 + OLD10/已过期 两批', m2bs.length === 2 && m2bs.find(b => b.batch_no === 'NEW').qty === 30 && m2bs.find(b => b.batch_no === 'OLD').qty === 10);
  // 只卖未过期部分(≤NEW 的30)：成功，只扣 NEW
  const soM2a = await createSale(db, owner, { customer_id: null, warehouse_id: w2, pay_method: '', note: '' },
    [{ product_id: pM2, qty: 10, price: 3, unit: '袋' }]);
  const sM2a = await confirmSale(db, owner, soM2a);
  t('卖未过期量成功且 ok', sM2a.ok === true, JSON.stringify(sM2a));
  t('只扣了 NEW 批(不用 OLD 过期批)', sM2a.batches[0].used.length === 1 && sM2a.batches[0].used[0].batch_no === 'NEW', JSON.stringify(sM2a.batches));
  m2bs = (await listBatches(db, owner, { productId: pM2, warehouseId: w2 })).rows;
  t('NEW 剩 20 / OLD 仍 10(未被动)', m2bs.find(b => b.batch_no === 'NEW').qty === 20 && m2bs.find(b => b.batch_no === 'OLD').qty === 10, JSON.stringify(m2bs));
  // 卖超过未过期可售(需 OLD 过期批补)：整单拒绝
  const soM2b = await createSale(db, owner, { customer_id: null, warehouse_id: w2, pay_method: '', note: '' },
    [{ product_id: pM2, qty: 25, price: 3, unit: '袋' }]);  // 未过期只剩20 → 需动用过期批 → 拒绝
  const sM2b = await confirmSale(db, owner, soM2b);
  t('需动用过期批时整单拒绝', !sM2b.ok && sM2b.error === 'insufficient_expiring', JSON.stringify(sM2b));
  // 拒绝后库存与批次都不变（原子性）
  m2bs = (await listBatches(db, owner, { productId: pM2, warehouseId: w2 })).rows;
  t('拒绝后批次账不变(NEW20/OLD10)', m2bs.find(b => b.batch_no === 'NEW').qty === 20 && m2bs.find(b => b.batch_no === 'OLD').qty === 10);
  const invM2b = db.q('SELECT qty FROM inventory WHERE owner=? AND product_id=? AND warehouse_id=?', owner, pM2, w2)[0];
  t('拒绝后总库存不变(30)', invM2b.qty === 30, String(invM2b.qty));
  // 全过期场景
  const w3 = await createWarehouse(db, owner, '报废仓', 'C区');
  await confirmPurchase(db, owner, await createPurchase(db, owner, { supplier_id: null, warehouse_id: w3 },
    [{ product_id: pM2, qty: 5, price: 1, unit: '袋', batch_no: 'ALLOLD', expire_at: expPast }]));
  const soM2c = await createSale(db, owner, { customer_id: null, warehouse_id: w3, pay_method: '', note: '' },
    [{ product_id: pM2, qty: 1, price: 3, unit: '袋' }]);
  const sM2c = await confirmSale(db, owner, soM2c);
  t('该仓全过期 → insufficient_expired', !sM2c.ok && sM2c.error === 'insufficient_expired', JSON.stringify(sM2c));

  // ---------- 历史库存初始化 ----------
  console.log('\n[5] 历史库存初始化 INIT 批次');
  const pOld = await createProduct(db, owner, { name: '陈年老货', unit: '箱', cost_price: 20, sale_price: 30, track_batch: 1 });
  await adjustInventory(db, owner, pOld, wh, 20, '历史遗留');
  await adjustInventory(db, owner, pWater, wh, 5, '历史遗留');
  const init = await initBatchesFromStock(db, owner, {});
  t('初始化建批 1 个（陈年老货）', init.created === 1, JSON.stringify(init));
  const initBs = (await listBatches(db, owner, { productId: pOld })).rows;
  t('INIT 批数量20 成本20', initBs.length === 1 && initBs[0].qty === 20 && initBs[0].cost === 20, JSON.stringify(initBs));
  t('未启用批次的商品不建批', (await listBatches(db, owner, { productId: pWater })).rows.length === 0);
  const init2 = await initBatchesFromStock(db, owner, {});
  t('二次初始化幂等(created=0)', init2.created === 0, JSON.stringify(init2));

  // ---------- 未启用批次：行为不变（回归） ----------
  console.log('\n[6] 未启用批次商品的回归');
  const poW = await createPurchase(db, owner, { supplier_id: null, warehouse_id: wh },
    [{ product_id: pWater, qty: 100, price: 1.2, unit: '瓶' }]);
  const cw = await confirmPurchase(db, owner, poW);
  t('不建批', cw.batches === 0);
  const soW = await createSale(db, owner, { customer_id: null, warehouse_id: wh, pay_method: '', note: '' },
    [{ product_id: pWater, qty: 30, price: 2, unit: '瓶' }]);
  const sw = await confirmSale(db, owner, soW);
  t('出库不扣批', Array.isArray(sw.batches) && sw.batches.length === 0);
  const invW = db.q('SELECT qty FROM inventory WHERE owner=? AND product_id=?', owner, pWater)[0];
  t('库存正确 5+100-30=75', invW.qty === 75, String(invW.qty));

  // ---------- 库存健康度 ----------
  console.log('\n[7] 库存健康度（库龄/呆滞/周转）');
  const hp = await reportInventoryHealth(db, owner, { slowDays: 90, windowDays: 90 });
  // 期望值：Σ 正库存数量 × 商品当前成本价（与库内实际一致，避免手算漂移）
  const expectValue = db.q(`SELECT COALESCE(SUM(i.qty*p.cost_price),0) AS v FROM inventory i JOIN products p ON p.id=i.product_id
                            WHERE i.owner=? AND i.qty>0`, owner)[0].v;
  t('总货值=Σ库存×成本价', Math.abs(hp.total_value - r2(expectValue)) < 0.5, `${hp.total_value} vs ${expectValue}`);
  const expectSku = db.q(`SELECT COUNT(DISTINCT product_id) AS c FROM inventory WHERE owner=? AND qty>0`, owner)[0].c;
  t('SKU 数=正库存商品数', hp.sku_count === expectSku, `${hp.sku_count} vs ${expectSku}`);
  t('库龄分桶4档', hp.aging.length === 4);
  const sumAging = hp.aging.reduce((s, a) => s + a.value, 0);
  t('分桶货值合计≈总货值', Math.abs(sumAging - hp.total_value) < 1, `${sumAging} vs ${hp.total_value}`);
  t('牛奶近期有动销→30天内桶', hp.aging[0].count >= 1, JSON.stringify(hp.aging[0]));
  t('周转天数已算出', hp.turnover.days !== null && hp.turnover.days > 0, JSON.stringify(hp.turnover));
  t('窗口出库成本>0', hp.turnover.cogs_window > 0, String(hp.turnover.cogs_window));
  t('呆滞统计存在', typeof hp.slow.value === 'number', JSON.stringify(hp.slow));
  t('top_slow 按货值降序', hp.top_slow.length > 0 && hp.top_slow[0].value >= (hp.top_slow[1]?.value ?? 0));

  // 跨租户隔离
  console.log('\n[8] 跨账套隔离');
  const other = await listBatches(db, 9999, {});
  t('他账套看不到批次', other.rows.length === 0);
  const hpOther = await reportInventoryHealth(db, 9999, {});
  t('他账套健康度为空', hpOther.total_value === 0 && hpOther.sku_count === 0);

  console.log(`\n===== 批次/健康度单测：${pass} 通过 / ${fail} 失败 =====`);
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error('FATAL', e); process.exit(1); });
