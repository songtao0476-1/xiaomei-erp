// v3.28 行业模块硬门禁 + 跨账套引用校验：后端核心单测
// 运行：node --experimental-sqlite test/node/v328_module_gate_isolation.test.mjs
import { readFileSync, readdirSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import {
  createWarehouse, createProduct, createParty,
  createPurchase, createSale, createTransfer, createMachine, createMachineModel,
  createServiceOrder, createSaleReturn, createPurchaseReturn,
  assertOwnedRefs, assertItemRefs,
  MODULES, MODULE_IDS, featuresForIndustry, disabledForIndustry,
  getWorkspaceFeatures, setWorkspaceFeatures, parseFeatures,
} from '../../worker/src/store.js';
import { moduleOfPath, gateModule, isModuleDisabled } from '../../worker/src/moduleGate.js';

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
  for (const f of readdirSync(migDir).filter(x => x.endsWith('.sql')).sort()) applySql(db, readFileSync(new URL(f, migDir), 'utf8'));

  const now = Date.now();
  // 两个账套：A=101，B=202
  for (const [id, name] of [[101, '甲账套'], [202, '乙账套']]) {
    db.exec(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(${id},'u${id}@t','老板${id}','${name}','x',${now})`);
    db.exec(`INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,industry,created_at) VALUES(${id},'${name}','company',${id},'opened',${now},'批发零售',${now})`);
    db.exec(`INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(${id},${id},'owner',${now})`);
  }

  /* ============ [1] 模块门禁：路径映射 ============ */
  console.log('\n[1] moduleOfPath 路径映射');
  t('machines → machines', moduleOfPath('/api/machines').module === 'machines');
  t('products → products', moduleOfPath('/api/products').module === 'products');
  t('products/fits → products(适配归商品)', moduleOfPath('/api/products/fits').module === 'products');
  t('machine-models → models', moduleOfPath('/api/machine-models').module === 'models');
  t('reports/warehouse → wreport', moduleOfPath('/api/reports/warehouse').module === 'wreport');
  t('reports/trial-balance → balances', moduleOfPath('/api/reports/trial-balance').module === 'balances');
  t('vouchers/auto → vouchers', moduleOfPath('/api/vouchers/auto').module === 'vouchers');
  t('hr → employees', moduleOfPath('/api/hr/employees').module === 'employees');
  t('auth → 放行(null)', moduleOfPath('/api/auth/login').module === null);
  t('settings → 放行(null)', moduleOfPath('/api/settings/modules').module === null);
  t('share → 放行(null)', moduleOfPath('/api/share/x').module === null);
  t('ai → 放行(null)', moduleOfPath('/api/ai/ask').module === null);
  t('未知路径 → 未登记', moduleOfPath('/api/whatever/else').matched === false);

  /* ============ [2] 模块门禁：gateModule 拦截 ============ */
  console.log('\n[2] gateModule 硬门禁拦截');
  const featsOff = { all: false, enabled: ['products', 'purchase', 'sale', 'inventory', 'crm', 'parties'] }; // 未开 machines/service/财务等
  const featsAll = { all: true, enabled: [...MODULE_IDS] };
  t('禁用 machines → /api/machines 拦截', gateModule(featsOff, '/api/machines')?.error === 'module_disabled');
  t('禁用 service → /api/service-orders 拦截', gateModule(featsOff, '/api/service-orders')?.error === 'module_disabled');
  t('禁用 accounts → /api/accounts 拦截', gateModule(featsOff, '/api/accounts')?.error === 'module_disabled');
  t('启用 sale → /api/sales 放行', gateModule(featsOff, '/api/sales') === null);
  t('全开 → /api/machines 放行', gateModule(featsAll, '/api/machines') === null);
  t('settings 恒放行(防自锁)', gateModule(featsOff, '/api/settings/features') === null);
  t('dash/ai 恒放行', isModuleDisabled(featsOff, 'dash') === false && isModuleDisabled(featsOff, 'ai') === false);

  /* ============ [3] parseFeatures 幂等 ============ */
  console.log('\n[3] parseFeatures');
  t('null → null(全开)', parseFeatures(null) === null);
  t('空串 → null', parseFeatures('') === null);
  t('空数组 → null', parseFeatures('[]') === null);
  t('正常数组 → 过滤后列表', JSON.stringify(parseFeatures('["sale","inventory","垃圾"]')) === JSON.stringify(['sale', 'inventory']));

  /* ============ [4] 跨账套引用校验 ============ */
  console.log('\n[4] assertOwnedRefs / assertItemRefs 归属校验');
  // 甲账套：仓库 A1、商品 P1、客户 C1、供应商 S1、机型 M1
  const whA = await createWarehouse(db, 101, '甲仓', '', { kind: 'plain', code: 'WA' });
  const whB = await createWarehouse(db, 202, '乙仓', '', { kind: 'plain', code: 'WB' });
  const widA = typeof whA === 'object' ? whA.id : whA;
  const widB = typeof whB === 'object' ? whB.id : whB;
  const pA = await createProduct(db, 101, { sku: 'P1', name: '甲商品', unit: '件', sale_price: 10 });
  const pB = await createProduct(db, 202, { sku: 'P2', name: '乙商品', unit: '件', sale_price: 10 });
  const cA = await createParty(db, 'customers', 101, { name: '甲客户' });
  const cB = await createParty(db, 'customers', 202, { name: '乙客户' });
  const sB = await createParty(db, 'suppliers', 202, { name: '乙供应商' });
  const mA = await createMachineModel(db, 101, { name: '甲机型', code: 'M1' });
  const midA = typeof mA === 'object' ? mA.id : mA;

  t('甲引甲仓 → 放行', (await assertOwnedRefs(db, 101, [['warehouses', widA, '仓库']])) === null);
  t('甲引乙仓 → 拦截', (await assertOwnedRefs(db, 101, [['warehouses', widB, '仓库']]))?.error === 'cross_workspace_ref');
  t('甲引乙供应商 → 拦截', (await assertOwnedRefs(db, 101, [['suppliers', sB, '供应商']]))?.error === 'cross_workspace_ref');
  t('甲引甲机型 → 放行', (await assertOwnedRefs(db, 101, [['machine_models', midA, '机型']])) === null);
  t('空引用(undefined/null) → 跳过', (await assertOwnedRefs(db, 101, [['warehouses', null, '仓库']])) === null);
  t('明细商品跨账套 → 拦截', (await assertItemRefs(db, 101, [{ product_id: pB }], [['products', 'product_id', '商品']]))?.error === 'cross_workspace_ref');
  t('明细商品同账套 → 放行', (await assertItemRefs(db, 101, [{ product_id: pA }], [['products', 'product_id', '商品']])) === null);

  /* ============ [5] 写入入口集成校验 ============ */
  console.log('\n[5] 写入入口拦截跨账套引用');
  // 采购：甲账套引用乙仓库 → 拒收
  const badPur = await createPurchase(db, 101, { warehouse_id: widB }, [{ product_id: pA, qty: 1, price: 10 }]);
  t('采购引乙仓 → 拒收', badPur?.error === 'cross_workspace_ref', JSON.stringify(badPur));
  // 销售：甲账套引用乙商品 → 拒收
  const badSale = await createSale(db, 101, { warehouse_id: widA }, [{ product_id: pB, qty: 1, price: 10 }]);
  t('销售引乙商品 → 拒收', badSale?.error === 'cross_workspace_ref', JSON.stringify(badSale));
  // 调拨：甲账套从甲仓调乙仓 → 拒收
  const badTr = await createTransfer(db, 101, { from_wh: widA, to_wh: widB }, [{ product_id: pA, qty: 1 }]);
  t('调拨引乙仓 → 拒收', badTr?.error === 'cross_workspace_ref', JSON.stringify(badTr));
  // 正例：甲账套内部采购/销售/调拨应正常返回 id
  const okPur = await createPurchase(db, 101, { warehouse_id: widA }, [{ product_id: pA, qty: 1, price: 10 }]);
  t('同账套采购 → 正常建单', typeof okPur === 'number' && okPur > 0, JSON.stringify(okPur));
  const okSale = await createSale(db, 101, { warehouse_id: widA }, [{ product_id: pA, qty: 1, price: 12 }]);
  t('同账套销售 → 正常建单', typeof okSale === 'number' && okSale > 0, JSON.stringify(okSale));
  const okTr = await createTransfer(db, 101, { from_wh: widA, to_wh: widA }, [{ product_id: pA, qty: 1 }]);
  t('同账套调拨 → 正常建单', typeof okTr === 'number' && okTr > 0, JSON.stringify(okTr));
  // 整机：甲账套引用乙仓库 → 拒收
  const badMachine = await createMachine(db, 101, { machine_no: 'X01', warehouse_id: widB });
  t('整机引乙仓 → 拒收', badMachine?.error === 'cross_workspace_ref', JSON.stringify(badMachine));
  // 售后工单：甲账套引用乙客户 → 拒收
  const badSvc = await createServiceOrder(db, 101, { customer_id: cB, warehouse_id: widA, stype: 'repair' }, []);
  t('工单引乙客户 → 拒收', badSvc?.error === 'cross_workspace_ref', JSON.stringify(badSvc));
  // 退货：甲账套引用乙商品 → 拒收
  const badRet = await createSaleReturn(db, 101, { warehouse_id: widA, customer_id: cA }, [{ product_id: pB, qty: 1, price: 10 }]);
  t('销售退货引乙商品 → 拒收', badRet?.error === 'cross_workspace_ref', JSON.stringify(badRet));

  console.log(`\n===== v3.28 模块门禁与隔离：通过 ${pass} / 失败 ${fail} =====`);
  if (fail) process.exit(1);
}
main().catch(e => { console.error(e); process.exit(1); });
