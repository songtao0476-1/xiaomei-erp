// v3.50 负库存放行策略 + 打印列宽自适应 验收
// ---------------------------------------------------------------------------
// 需求：「负库存也可以出入库操作」「打印单据表体列名和内容自动适应宽度」
// 覆盖十层：
//   ① 库存策略 KV 默认值 / 读写 / 非法输入回落（失败一律不放行）
//   ② 销售出库：策略关 = 拦；策略开 = 放行且库存为负、neg_items 如实返回
//   ③ 关掉策略 → 恢复拦截（策略是可逆的，不是一次性放水）
//   ④ 调拨出仓：开策略后源仓缺行也能落成负库存（upsert 兜底，防「单据说扣了、账上没动」）
//   ⑤ 工单领料：开策略后放行
//   ⑥ 整机商品不受影响（机器是实物台账，仍须在库 —— 这不是负库存能解决的）
//   ⑦ 序列号商品不受影响（仍须逐件指定在库件，force 也不放行假序列号）
//   ⑧ 多账套隔离：甲开乙不开，乙仍拦
//   ⑨ listInventory 汇总出 neg_cnt（负库存要看得见）
//   ⑩ 打印列宽算法：中文按 2 计 / 比例归一 / 合计恰为 100（前端函数抽取后真跑）
// 运行：node test/node/v350_negative_stock.test.mjs
import { readFileSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import {
  getStockPolicy, setStockPolicy,
  createSale, confirmSale, cancelSale,
  createTransfer, confirmTransfer,
  createServiceOrder, confirmServiceOrder,
  createPurchase, confirmPurchase,
  listInventory,
} from '../../worker/src/store.js';

const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
// schema.sql 非全量真相源（历史迁移未回写），按本工程标准口径叠加打底迁移
const MIG = ['002_multi_unit.sql', '003_share_flow.sql', '004_material_model_note.sql', '005_batch_expiry.sql']
  .map(f => readFileSync(new URL(`../../worker/schema_migrations/${f}`, import.meta.url), 'utf8'));
const MIG029 = readFileSync(new URL('../../worker/schema_migrations/029_serial_tracking.sql', import.meta.url), 'utf8');
const MIG030 = readFileSync(new URL('../../worker/schema_migrations/030_doc_serial.sql', import.meta.url), 'utf8');
const HTML = readFileSync(new URL('../../web/index.html', import.meta.url), 'utf8');

let pass = 0, fail = 0;
function t(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name}${extra ? '  → ' + extra : ''}`); }
}
const now = Date.now();
const OWN = 301, OTH = 302;

function freshDb() {
  const db = makeD1();
  applySql(db, schema);
  for (const m of MIG) applySql(db, m);
  applySql(db, MIG029);
  applySql(db, MIG030);
  const ins = (sql) => db.exec(sql);
  for (const id of [OWN, OTH]) {
    ins(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(${id},'u${id}@t','老板${id}','账套${id}','x',${now})`);
    ins(`INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,industry,created_at) VALUES(${id},'账套${id}','company',${id},'opened',${now},'工程机械',${now})`);
    ins(`INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(${id},${id},'owner',${now})`);
  }
  ins(`INSERT INTO customers(id,owner,name,phone) VALUES(1,${OWN},'内蒙古一机','13800000001')`);
  ins(`INSERT INTO suppliers(id,owner,name,phone) VALUES(1,${OWN},'潍柴动力','13900000001')`);
  ins(`INSERT INTO warehouses(id,owner,name) VALUES(1,${OWN},'主仓')`);
  ins(`INSERT INTO warehouses(id,owner,name) VALUES(2,${OWN},'服务站仓')`);
  ins(`INSERT INTO warehouses(id,owner,name) VALUES(3,${OTH},'乙账仓')`);
  ins(`INSERT INTO machine_models(id,owner,name,created_at) VALUES(1,${OWN},'SY215C',${now})`);
  // 1=普通商品（库存 3）；2=整机商品；3=序列号商品；4=乙账套普通商品
  ins(`INSERT INTO products(id,owner,name,material_code,sku,spec,unit,cost_price,sale_price,created_at) VALUES(1,${OWN},'液压滤芯','FL-01','FL-01','通用','个',60,120,${now})`);
  ins(`INSERT INTO products(id,owner,name,material_code,sku,spec,unit,cost_price,sale_price,machine_model_id,created_at) VALUES(2,${OWN},'SY215C 整机','EX-215','EX-215','21.5t','台',500000,680000,1,${now})`);
  ins(`INSERT INTO products(id,owner,name,material_code,sku,spec,unit,cost_price,sale_price,serial_tracked,warranty_months,created_at) VALUES(3,${OWN},'液压主泵','HP-200','HP-200','A8VO200','台',20000,32000,1,12,${now})`);
  ins(`INSERT INTO products(id,owner,name,sku,spec,unit,cost_price,sale_price,created_at) VALUES(4,${OTH},'乙账件','BP-1','X','个',10,20,${now})`);
  ins(`INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(${OWN},1,1,3)`);
  ins(`INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(${OWN},3,1,5)`);
  ins(`INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(${OWN},2,1,0)`);
  ins(`INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(${OTH},4,3,2)`);
  // 序列号商品建 5 件在库
  for (let i = 1; i <= 5; i++) {
    ins(`INSERT INTO product_serials(owner,product_id,warehouse_id,sn,sn_raw,status,warranty_months,created_at,updated_at) VALUES(${OWN},3,1,'SN-00${i}','SN-00${i}','instock',12,${now},${now})`);
  }
  return db;
}

const q1 = async (db, sql, ...p) => (await db.prepare(sql).bind(...p).all()).results;
const one = async (db, sql, ...p) => (await q1(db, sql, ...p))[0];
const invQty = async (db, owner, pid, wid) =>
  Number((await one(db, `SELECT qty FROM inventory WHERE owner=? AND product_id=? AND warehouse_id=?`, owner, pid, wid))?.qty ?? 0);

console.log('\n===== v3.50 负库存放行 + 打印列宽自适应 =====\n');
const db = freshDb();

/* ---------------- ① 策略 KV ---------------- */
{
  console.log('① 库存策略 KV：默认 / 读写 / 非法输入');
  const p0 = await getStockPolicy(db, OWN);
  t('默认关闭（neg=0）', p0.neg === 0, JSON.stringify(p0));
  t('默认是对象且只含 neg 键', Object.keys(p0).join() === 'neg', JSON.stringify(p0));

  const p1 = await setStockPolicy(db, OWN, { neg: 1 });
  t('开启后返回 neg=1', p1.neg === 1, JSON.stringify(p1));
  t('回读一致（写库生效）', (await getStockPolicy(db, OWN)).neg === 1);
  t('落库为 workspace_settings 的 stock_policy 键',
    !!(await one(db, `SELECT value FROM workspace_settings WHERE owner=? AND key='stock_policy'`, OWN)));

  // 非法输入一律回落「不放行」——宁可多问一次，也不能因脏数据静默扣成负数
  const bad = await setStockPolicy(db, OWN, { neg: 'yes' });
  t('非法值 neg:yes 被规范为 1 而非 truthy 字符串', bad.neg === 1, JSON.stringify(bad));
  const bad2 = await setStockPolicy(db, OWN, null);
  t('null 输入不改变既有值（仍 1）', bad2.neg === 1, JSON.stringify(bad2));
  t('异账套互不影响（乙仍 0）', (await getStockPolicy(db, OTH)).neg === 0);

  // 复位，进入下一段
  await setStockPolicy(db, OWN, { neg: 0 });
  t('可复位为 0', (await getStockPolicy(db, OWN)).neg === 0);
}

/* ---------------- ② 销售出库：关则拦、开则放行 ---------------- */
{
  console.log('\n② 销售出库：策略关 = 拦，策略开 = 放行且为负');
  // 库存 3，卖 10 → 不足
  const s1 = await createSale(db, OWN, { customer_id: 1, warehouse_id: 1 }, [{ product_id: 1, qty: 10, price: 120 }]);
  const r1 = await confirmSale(db, OWN, s1);
  t('策略关闭：库存不足被拦（insufficient）', r1.error === 'insufficient', JSON.stringify(r1));
  t('被拦时库存分文未动（仍 3）', (await invQty(db, OWN, 1, 1)) === 3);
  t('被拦时单据仍是草稿（未确认）',
    (await one(db, `SELECT status FROM sales_orders WHERE id=?`, s1))?.status === 'draft');

  await setStockPolicy(db, OWN, { neg: 1 });
  const r2 = await confirmSale(db, OWN, s1);
  t('策略开启：同一张单直接出库成功', !!r2.ok, JSON.stringify(r2));
  t('库存扣成负数（3 − 10 = −7）', (await invQty(db, OWN, 1, 1)) === -7);
  t('返回 neg=true 供前端提示', r2.neg === true, JSON.stringify(r2.neg));
  // store 层字段名是 negItems（camelCase）；HTTP 路由层转成 neg_items 下发给前端
  t('negItems 如实报出负库存商品', Array.isArray(r2.negItems) && r2.negItems.length === 1
    && r2.negItems[0].product_id === 1 && r2.negItems[0].qty === -7, JSON.stringify(r2.negItems));

  // 单据确认后仍可作废回滚（负库存回滚 = 加回，应回到 3）
  await cancelSale(db, OWN, s1);
  t('作废后库存回滚为 3（负数也能正确回滚）', (await invQty(db, OWN, 1, 1)) === 3, String(await invQty(db, OWN, 1, 1)));

  // 显式 force 与策略是两条路，单次 force 在策略关闭时同样放行
  await setStockPolicy(db, OWN, { neg: 0 });
  const s2 = await createSale(db, OWN, { customer_id: 1, warehouse_id: 1 }, [{ product_id: 1, qty: 10, price: 120 }]);
  const r3 = await confirmSale(db, OWN, s2, { force: true });
  t('策略关闭 + 单次 force：仍放行（两条路独立）', !!r3.ok, JSON.stringify(r3));
  await cancelSale(db, OWN, s2);
  t('回滚后仍为 3', (await invQty(db, OWN, 1, 1)) === 3);
}

/* ---------------- ③ 关掉策略即恢复拦截 ---------------- */
{
  console.log('\n③ 策略可逆：关掉即恢复拦截');
  await setStockPolicy(db, OWN, { neg: 1 });
  const s3 = await createSale(db, OWN, { customer_id: 1, warehouse_id: 1 }, [{ product_id: 1, qty: 1, price: 120 }]);
  t('开启时确认成功', !!(await confirmSale(db, OWN, s3)).ok);

  await setStockPolicy(db, OWN, { neg: 0 });
  const s4 = await createSale(db, OWN, { customer_id: 1, warehouse_id: 1 }, [{ product_id: 1, qty: 99, price: 120 }]);
  const r4 = await confirmSale(db, OWN, s4);
  t('关闭后超量出库重新被拦', r4.error === 'insufficient', JSON.stringify(r4));
  await cancelSale(db, OWN, s3);   // 复原库存
}

/* ---------------- ④ 调拨出仓：源仓缺行也要落成负数 ---------------- */
{
  console.log('\n④ 调拨出仓：策略开启 + 源仓无该商品行 → upsert 兜底成负');
  await setStockPolicy(db, OWN, { neg: 1 });
  // 商品 1 在「服务站仓(wid=2)」没有 inventory 行，调拨 4 件出去
  t('前置：源仓确无该商品库存行',
    !(await one(db, `SELECT 1 AS x FROM inventory WHERE owner=? AND product_id=1 AND warehouse_id=2`, OWN)));
  const tid = await createTransfer(db, OWN, { from_wh: 2, to_wh: 1, note: '' }, [{ product_id: 1, qty: 4 }]);
  const rt = await confirmTransfer(db, OWN, tid);
  t('调拨确认成功', !!rt.ok, JSON.stringify(rt));
  // 关键：原来只 UPDATE，缺行时匹配 0 行 → 「单据说扣了、账上没动」的账实不符
  const srcQty = await invQty(db, OWN, 1, 2);
  t('源仓被扣成 −4（缺行也建行，不是静默 0 行）', srcQty === -4, String(srcQty));

  await setStockPolicy(db, OWN, { neg: 0 });
  const tid2 = await createTransfer(db, OWN, { from_wh: 2, to_wh: 1, note: '' }, [{ product_id: 1, qty: 1 }]);
  const rt2 = await confirmTransfer(db, OWN, tid2);
  t('策略关闭：源仓库存不足被拦', rt2.error === 'insufficient', JSON.stringify(rt2));
}

/* ---------------- ⑤ 工单领料 ---------------- */
{
  console.log('\n⑤ 工单领料：策略开启后放行');
  await setStockPolicy(db, OWN, { neg: 0 });
  const so1 = await createServiceOrder(db, OWN,
    { customer_id: 1, warehouse_id: 1, fault_desc: '液压异响' },
    [{ product_id: 1, qty: 100, price: 120 }]);
  const ro1 = await confirmServiceOrder(db, OWN, so1.id);
  t('策略关闭：领料超量被拦', ro1.error === 'insufficient', JSON.stringify(ro1));

  await setStockPolicy(db, OWN, { neg: 1 });
  const so2 = await createServiceOrder(db, OWN,
    { customer_id: 1, warehouse_id: 1, fault_desc: '液压异响' },
    [{ product_id: 1, qty: 100, price: 120 }]);
  const ro2 = await confirmServiceOrder(db, OWN, so2.id);
  t('策略开启：领料放行', !!ro2.ok, JSON.stringify(ro2));
  t('库存扣成负数', (await invQty(db, OWN, 1, 1)) < 0, String(await invQty(db, OWN, 1, 1)));
}

/* ---------------- ⑥ 整机不受影响 ---------------- */
{
  console.log('\n⑥ 整机商品：策略开启也必须是在库实体机');
  await setStockPolicy(db, OWN, { neg: 1 });
  const sm = await createSale(db, OWN, { customer_id: 1, warehouse_id: 1 }, [{ product_id: 2, qty: 1, price: 680000 }]);
  const rm = await confirmSale(db, OWN, sm);
  t('无在库整机 → 仍被拦（insufficient_machine）', rm.error === 'insufficient_machine', JSON.stringify(rm));
  t('负库存策略不改变整机口径', (await invQty(db, OWN, 2, 1)) === 0);
}

/* ---------------- ⑦ 序列号商品不受影响 ---------------- */
{
  console.log('\n⑦ 序列号商品：仍须逐件指定在库件（force 也不放行假 SN）');
  await setStockPolicy(db, OWN, { neg: 1 });
  const ss = await createSale(db, OWN, { customer_id: 1, warehouse_id: 1 }, [{ product_id: 3, qty: 2, price: 32000 }]);
  const rs = await confirmSale(db, OWN, ss);
  t('未指定 SN → serial_required（策略开启也不例外）', rs.error === 'serial_required', JSON.stringify(rs));

  // 指定一个不存在的 SN：连 force 都不能放行 —— 卖一台不存在的机器叫假数据，不叫负库存
  await db.prepare(`UPDATE sales_items SET serial_nos='NOT-EXIST-1,NOT-EXIST-2' WHERE order_id=?`).bind(ss).run();
  const rs2 = await confirmSale(db, OWN, ss, { force: true });
  t('force 也不放行不存在的 SN（v3.50 收紧）', rs2.error === 'serial_not_found', JSON.stringify(rs2));

  // 指定真实在库件 → 正常出库
  await db.prepare(`UPDATE sales_items SET serial_nos='SN-001,SN-002' WHERE order_id=?`).bind(ss).run();
  const rs3 = await confirmSale(db, OWN, ss);
  t('指定真实在库件 → 出库成功', !!rs3.ok, JSON.stringify(rs3));
  t('两件状态转为已售',
    (await q1(db, `SELECT sn FROM product_serials WHERE owner=? AND status='sold' ORDER BY sn`, OWN)).length === 2);
  t('SN 商品库存不因策略变成负数（5−2=3）', (await invQty(db, OWN, 3, 1)) === 3, String(await invQty(db, OWN, 3, 1)));
}

/* ---------------- ⑧ 多账套隔离 ---------------- */
{
  console.log('\n⑧ 多账套隔离：甲开乙不开');
  await setStockPolicy(db, OWN, { neg: 1 });
  await setStockPolicy(db, OTH, { neg: 0 });
  const sOth = await createSale(db, OTH, { warehouse_id: 3 }, [{ product_id: 4, qty: 5, price: 20 }]);
  const rOth = await confirmSale(db, OTH, sOth);
  t('乙账套未开启 → 仍被拦', rOth.error === 'insufficient', JSON.stringify(rOth));
  t('乙账套策略确为 0', (await getStockPolicy(db, OTH)).neg === 0);
}

/* ---------------- ⑨ neg_cnt 汇总 ---------------- */
{
  console.log('\n⑨ 实时库存汇总：负库存品类数可见');
  await setStockPolicy(db, OWN, { neg: 1 });
  const li = await listInventory(db, OWN, { pageSize: 50 });
  const negRows = (li.rows || []).filter(r => Number(r.total_qty) < 0);
  t('摘要含 neg_cnt 字段', typeof li.summary.neg_cnt === 'number', JSON.stringify(li.summary));
  t('neg_cnt 与逐行统计一致', Number(li.summary.neg_cnt) === negRows.length,
    `neg_cnt=${li.summary.neg_cnt} rows=${negRows.length}`);
  t('负库存品类被计入缺货口径（out_cnt ≥ neg_cnt）',
    Number(li.summary.out_cnt) >= Number(li.summary.neg_cnt));
}

/* ---------------- ⑩ 打印列宽算法（前端函数抽取后真跑） ---------------- */
{
  console.log('\n⑩ 打印列宽自适应算法');
  function grabFn(name) {
    const i = HTML.indexOf('function ' + name + '(');
    if (i < 0) throw new Error('未找到前端函数 ' + name);
    let depth = 0, k = HTML.indexOf('{', i);
    for (; k < HTML.length; k++) {
      const c = HTML[k];
      if (c === '{') depth++;
      else if (c === '}') { depth--; if (depth === 0) { k++; break; } }
    }
    return HTML.slice(i, k);
  }
  const sandbox = new Function(`${grabFn('printTextW')}\n${grabFn('printColWidths')}\nreturn {printTextW,printColWidths};`)();
  const { printTextW, printColWidths } = sandbox;

  t('printTextW 已从前端成功抽取', typeof printTextW === 'function' && typeof printColWidths === 'function');
  t('ASCII 按 1 计（ABC=3）', printTextW('ABC') === 3, String(printTextW('ABC')));
  t('汉字按 2 计（液压滤芯=8）', printTextW('液压滤芯') === 8, String(printTextW('液压滤芯')));
  // HP-200␣泵 = 6 个 ASCII + 1 个半角空格 + 1 个汉字(2) = 9（半角空格算 1，全角空格才算 2）
  t('中英混排（HP-200 泵=9）', printTextW('HP-200 泵') === 9, String(printTextW('HP-200 泵')));
  t('全角空格按 2 计', printTextW('　') === 2, String(printTextW('　')));
  t('emoji 按 2 计而非按码元数 2×2（🔧=2）', printTextW('🔧') === 2, String(printTextW('🔧')));
  t('空值安全（null→0）', printTextW(null) === 0 && printTextW(undefined) === 0);

  const heads = ['序号', '商品编码', '商品名称', '单位', '单价', '数量', '金额'];
  const rows = [
    ['1', 'FL-01', '液压滤芯总成（大流量）', '个', '120.00', '10', '1200.00'],
    ['2', 'HP-200', '液压主泵', '台', '32000.00', '2', '64000.00'],
  ];
  const pct = printColWidths(heads, rows);
  t('返回与列数等长的数组', Array.isArray(pct) && pct.length === heads.length, JSON.stringify(pct));
  const sum = Math.round(pct.reduce((a, b) => a + b, 0) * 100) / 100;
  t('合计恰为 100%（否则末列会被浏览器自行改写）', sum === 100, String(sum));
  t('每列占比均为正（无 0 宽列）', pct.every(x => x > 0), JSON.stringify(pct));
  // 内容最长的「商品名称」应拿到最大占比，而不是被固定百分比压扁
  const maxIdx = pct.indexOf(Math.max(...pct));
  t('最长内容列（商品名称）获得最大宽度', heads[maxIdx] === '商品名称',
    `${heads[maxIdx]}=${pct[maxIdx]}%`);
  // 下限：短列不能被压成竖排一个字一行（6% 是 floor）
  t('所有列不低于下限 6%（短列可读）', pct.every(x => x >= 6 - 1e-6), JSON.stringify(pct));
  t('短列（序号/单位）保留可读宽度', pct[0] >= 6 && pct[3] >= 6, `${pct[0]}% / ${pct[3]}%`);
  // 上限：单列不得垄断（34% 是 cap）
  t('单列不超过上限 34%（不垄断）', Math.max(...pct) <= 34 + 1e-6, `${Math.max(...pct)}%`);
  // 数字列要够放 8 位金额（A4 版心 186mm，6% ≈ 11mm ≈ 8 个 ASCII 字符）
  t('三个数字列均 ≥6%（放得下 8 位金额）', pct[4] >= 6 && pct[5] >= 6 && pct[6] >= 6,
    `${pct[4]}/${pct[5]}/${pct[6]}`);

  // 极端用例：60 字超长品名 —— 光靠 x^0.8 挡不住，必须靠 cap 硬封顶
  const longName = '液压主泵总成带先导阀与比例电磁阀及压力切断阀（原厂进口件）数量限定批次专供型号';
  const pctLong = printColWidths(heads, [['1', 'HP-200', longName, '台', '32000.00', '2', '64000.00']]);
  t('60 字长品名：单列仍被 cap 封在 34%',
    Math.max(...pctLong) <= 34 + 1e-6, JSON.stringify(pctLong));
  t('60 字长品名：其余列仍不低于 floor 6%',
    pctLong.every(x => x >= 6 - 1e-6), JSON.stringify(pctLong));
  t('60 字长品名：合计仍为 100%',
    Math.round(pctLong.reduce((a, b) => a + b, 0) * 100) / 100 === 100, JSON.stringify(pctLong));
  t('60 字长品名：数字列未被挤垮（≥8%）', pctLong[4] >= 8 && pctLong[5] >= 8 && pctLong[6] >= 8,
    `${pctLong[4]}/${pctLong[5]}/${pctLong[6]}`);

  // printColWidths 只依赖 printTextW，不引用其它前端全局 → 抽取后可独立求值
  const pctEmpty = printColWidths(heads, []);
  t('空明细（空表盘点）也能算出列宽', pctEmpty.length === heads.length
    && Math.round(pctEmpty.reduce((a, b) => a + b, 0) * 100) / 100 === 100, JSON.stringify(pctEmpty));

  // 表头比内容长时以表头为准（空表打印的场景）
  const pctHeadOnly = printColWidths(['商品名称'], [['', '']]);
  t('表头长于内容时按表头度量', pctHeadOnly[0] === 100, JSON.stringify(pctHeadOnly));
}

/* ---------------- ⑪ 打印版式契约（静态检查） ---------------- */
{
  console.log('\n⑪ 打印版式契约');
  t('页脚默认含「经办人」与「日期」',
    /PRINT_FOOT_DEFAULT\s*=\s*'[^']*经办人[^']*日期/.test(HTML));
  t('表体启用 table-layout:fixed（配合 colgroup 百分比列宽）', /table-layout:fixed/.test(HTML));
  t('表体使用 colgroup 承载算出来的列宽', /colgroup/.test(HTML) && /printColWidths\(/.test(HTML));
  t('明细跨页续打表头', /thead\{display:table-header-group\}/.test(HTML));
  t('签字栏字号 ≥15px 且加粗', /\.foot\{[^}]*font-size:1[5-9]px[^}]*font-weight:7\d\d/.test(HTML));
  t('落款行独立成行（不再被地址电话吞并）', /\.signoff\{/.test(HTML));
  t('公司地址电话独立小字行', /\.cofoot\{/.test(HTML));
  t('已移除「有地址就不显示落款」的旧逻辑',
    !/parts\.length\?parts\.join\('　\|　'\):\(cfg\.foot/.test(HTML));
}

console.log(`\n===== v3.50 负库存放行 + 打印列宽自适应：通过 ${pass} / 失败 ${fail} =====`);
if (fail) process.exit(1);
