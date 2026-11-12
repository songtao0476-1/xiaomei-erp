// v3.113 销售报价单（新增高价值模块）：建/查/改/删/转销售单 + 客户价自动套用 + 校验拦截
// 运行： node --experimental-sqlite test/node/v3113_sales_quote.test.mjs
//
// 覆盖：
//   ① 散客报价未给价 → 落默认售价 + price_source='sale_price'
//   ② 客户有专属价 → 自动套 customer_price（复用 v3.112 customerEffectivePriceMap，闭环前两轮定价工作）
//   ③ 显式价≠默认价 → price_source='manual'
//   ④ 折扣计算（amount / percent）
//   ⑤ 引用校验拦截（空明细 / 无效仓库 / 无效商品）
//   ⑥ 状态机推进 + converted 锁（不可改/删/重复转）
//   ⑦ 转销售单：生成 draft 销售单、带客户/仓库/明细、回填 result_sale_id
//   ⑧ 草稿删除 + 删后查不到
import { readFileSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import {
  createWarehouse, createProduct, createParty,
  createSalesQuote, getSalesQuote, listSalesQuotes, updateSalesQuote, deleteSalesQuote,
  setSalesQuoteStatus, convertSalesQuoteToSale,
  getSale, getSaleItems,
} from '../../worker/src/store.js';

const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');

let pass = 0, fail = 0;
function t(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} ${String(extra).slice(0, 220)}`); }
}

async function seed(db, owner) {
  const wh = await createWarehouse(db, owner, '主仓', 'A');
  const pA = await createProduct(db, owner, { name: 'A商品', unit: '个', cost_price: 5, sale_price: 10 });
  const pB = await createProduct(db, owner, { name: 'B商品', unit: '个', cost_price: 3, sale_price: 20 });
  const cust = await createParty(db, 'customers', owner, { name: '测试客户' });
  return { wh, pA, pB, cust };
}

async function main() {
  const db = makeD1();
  applySql(db, schema);  // 自动展开为 完整安装路径（含 044 迁移），同步验证升级脚本
  const owner = 1001;
  db.exec(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(1001,'t@t','测试','商户','x',${Date.now()})`);
  const { wh, pA, pB, cust } = await seed(db, owner);

  // [1] 散客报价：未给价 → 默认售价 + source=sale_price；显式价≠默认 → manual
  console.log('\n[1] 散客报价（默认售价 / 手工价）');
  const q1 = await createSalesQuote(db, owner, { warehouse_id: wh }, [
    { product_id: pA, qty: 2 },
    { product_id: pB, qty: 1, price: 18 },
  ]);
  t('创建返回 id', typeof q1 === 'number' && q1 > 0, q1);
  const d1 = await getSalesQuote(db, owner, q1);
  t('明细行数=2', d1.items.length === 2, d1.items.length);
  const itA = d1.items.find(i => i.product_id === pA);
  const itB = d1.items.find(i => i.product_id === pB);
  t('A 行价=默认售价10', Math.abs(itA.price - 10) < 1e-6, itA.price);
  t('A 行 price_source=sale_price', itA.price_source === 'sale_price', itA.price_source);
  t('B 行显式价=18', Math.abs(itB.price - 18) < 1e-6, itB.price);
  t('B 行 price_source=manual（≠默认20）', itB.price_source === 'manual', itB.price_source);
  t('合计=2*10+18=38', Math.abs(d1.total - 38) < 1e-6, d1.total);
  t('状态=draft', d1.status === 'draft', d1.status);
  t('code 以 QT- 开头', /^QT-/.test(d1.code), d1.code);

  // [2] 列表 / 详情字段
  console.log('\n[2] 列表');
  const lst = await listSalesQuotes(db, owner, {});
  t('列表 total>=1', lst.total >= 1, lst.total);
  t('列表行含 customer_name（LEFT JOIN）', 'customer_name' in lst.rows[0], lst.rows[0]);
  const byCust = await listSalesQuotes(db, owner, { customer_id: cust });
  t('按客户过滤生效（散客不在内）', byCust.total === 0, byCust.total);

  // [3] 客户专属价自动套用（复用 v3.112 customerEffectivePriceMap）
  console.log('\n[3] 客户专属价自动套用');
  db.prepare(`INSERT INTO customer_prices(owner,customer_id,product_id,price,updated_at,created_at) VALUES(?,?,?,?,?,?)`)
    .bind(owner, cust, pA, 8, Date.now(), Date.now()).run();
  const q2 = await createSalesQuote(db, owner, { warehouse_id: wh, customer_id: cust }, [{ product_id: pA, qty: 3 }]);
  const d2 = await getSalesQuote(db, owner, q2);
  const it2 = d2.items[0];
  t('A 行价=客户专属价8', Math.abs(it2.price - 8) < 1e-6, it2.price);
  t('price_source=customer_price', it2.price_source === 'customer_price', it2.price_source);
  t('合计=3*8=24', Math.abs(d2.total - 24) < 1e-6, d2.total);
  const byCust2 = await listSalesQuotes(db, owner, { customer_id: cust });
  t('按客户过滤命中 q2', byCust2.total === 1, byCust2.total);

  // [4] 折扣
  console.log('\n[4] 折扣计算');
  const q3 = await createSalesQuote(db, owner, { warehouse_id: wh, discount_type: 'amount', discount_value: 5 }, [{ product_id: pA, qty: 1 }]);
  const d3 = await getSalesQuote(db, owner, q3);
  t('折扣额5 → 合计=10-5=5', Math.abs(d3.total - 5) < 1e-6, d3.total);
  const q3b = await createSalesQuote(db, owner, { warehouse_id: wh, discount_type: 'percent', discount_value: 10 }, [{ product_id: pA, qty: 2, price: 10 }]);
  const d3b = await getSalesQuote(db, owner, q3b);
  t('折扣率10% → 合计=20*0.9=18', Math.abs(d3b.total - 18) < 1e-6, d3b.total);

  // [5] 校验拦截
  console.log('\n[5] 校验拦截');
  t('空明细被拒', (await createSalesQuote(db, owner, { warehouse_id: wh }, [])).error != null);
  t('无效仓库被拒', (await createSalesQuote(db, owner, { warehouse_id: 99999 }, [{ product_id: pA, qty: 1 }])).error != null);
  t('无效商品被拒', (await createSalesQuote(db, owner, { warehouse_id: wh }, [{ product_id: 99999, qty: 1 }])).error != null);

  // [6] 状态机
  console.log('\n[6] 状态机');
  const s1 = await setSalesQuoteStatus(db, owner, q1, 'sent');
  t('sent 成功', s1.ok === true && s1.status === 'sent', JSON.stringify(s1));
  t('非法状态被拒', (await setSalesQuoteStatus(db, owner, q1, 'bogus')).error != null);

  // [7] 转销售单
  console.log('\n[7] 转销售单');
  const conv = await convertSalesQuoteToSale(db, owner, q2, {});
  t('转单成功', conv.ok === true && typeof conv.sale_id === 'number', JSON.stringify(conv));
  const sale = await getSale(db, conv.sale_id, owner);
  t('销售单 customer_id 正确', sale.customer_id === cust, sale.customer_id);
  const saleItems = await getSaleItems(db, conv.sale_id);
  t('销售单明细行数=1', saleItems.length === 1, saleItems.length);
  t('销售单 A 行价=8（沿用报价专属价）', Math.abs(saleItems[0].price - 8) < 1e-6, saleItems[0].price);
  const d2b = await getSalesQuote(db, owner, q2);
  t('报价单状态→converted', d2b.status === 'converted', d2b.status);
  t('result_sale_id 回填', d2b.result_sale_id === conv.sale_id, d2b.result_sale_id);
  t('重复转单被拒', (await convertSalesQuoteToSale(db, owner, q2, {})).error === 'already_converted');
  t('converted 不可改', (await updateSalesQuote(db, owner, q2, { warehouse_id: wh }, [{ product_id: pA, qty: 1 }])).error != null);
  t('converted 不可删', (await deleteSalesQuote(db, owner, q2)).error != null);
  t('converted 不可再改状态', (await setSalesQuoteStatus(db, owner, q2, 'sent')).error != null);

  // [8] 删除草稿 + 删后查不到
  console.log('\n[8] 删除草稿');
  const q4 = await createSalesQuote(db, owner, { warehouse_id: wh }, [{ product_id: pA, qty: 1 }]);
  t('草稿可删', (await deleteSalesQuote(db, owner, q4)).ok === true);
  t('删后查不到', (await getSalesQuote(db, owner, q4)) === null);

  // [9] 改单重算
  console.log('\n[9] 改单重算');
  const q5 = await createSalesQuote(db, owner, { warehouse_id: wh }, [{ product_id: pA, qty: 1 }]);
  const upd = await updateSalesQuote(db, owner, q5, { warehouse_id: wh }, [{ product_id: pA, qty: 5 }, { product_id: pB, qty: 2, price: 18 }]);
  t('改单成功', upd.ok === true, JSON.stringify(upd));
  const d5 = await getSalesQuote(db, owner, q5);
  t('改后明细=2 行', d5.items.length === 2, d5.items.length);
  t('改后合计=5*10+2*18=86', Math.abs(d5.total - 86) < 1e-6, d5.total);

  console.log(`\n=== v3.113 销售报价单：通过 ${pass} / 失败 ${fail} ===`);
  if (fail) process.exit(1);
}
main().catch(e => { console.error('FATAL', e); process.exit(2); });
