// v3.48 序列号（一物一码）全生命周期追溯验收
// ---------------------------------------------------------------------------
// 覆盖八层：
//   ① 迁移 029 的两性质：老库可重复执行（幂等）+ products.serial_tracked 默认 0
//   ② 规范化 normSn（去空白/大写）与质保到期 warrantyUntil（月末对齐）
//   ③ 批量登记（清单 / 区间生成 / 去重跳过 / 无商品拒绝 / 上限保护）
//   ④ 状态机跃迁（合法走通、非法拦截、未找到拦截）
//   ⑤ 质保起算（首次离库才起算，重复出库不改写）
//   ⑥ 全链路追溯（流水时序 / 同批兄弟件 / 质保过期判定）
//   ⑦ 列表筛选与统计（状态/关键词/质保窗口）+ 质保看板
//   ⑧ 多账套隔离（owner 互不可见、互不可改）
// 运行：node test/node/v348_serial_tracking.test.mjs
import { readFileSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import {
  normSn, warrantyUntil, SERIAL_STATUS,
  registerSerials, listSerials, serialStats, traceSerial, serialTransit, serialWarranty,
} from '../../worker/src/store.js';

const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
const MIG029 = readFileSync(new URL('../../worker/schema_migrations/029_serial_tracking.sql', import.meta.url), 'utf8');

let pass = 0, fail = 0;
function t(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name}${extra ? '  → ' + extra : ''}`); }
}
const now = Date.now();
const ymd = (ts) => new Date(ts).toISOString().slice(0, 10);

function freshDb() {
  const db = makeD1();
  applySql(db, schema);
  const ins = (sql) => db.exec(sql);
  for (const id of [101, 202]) {
    ins(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(${id},'u${id}@t','老板${id}','账套${id}','x',${now})`);
    ins(`INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,industry,created_at) VALUES(${id},'账套${id}','company',${id},'opened',${now},'工程机械',${now})`);
    ins(`INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(${id},${id},'owner',${now})`);
  }
  ins(`INSERT INTO customers(id,owner,name,phone) VALUES(1,101,'内蒙古一机','13800000001')`);
  ins(`INSERT INTO suppliers(id,owner,name,phone) VALUES(1,101,'潍柴动力','13900000001')`);
  ins(`INSERT INTO warehouses(id,owner,name) VALUES(1,101,'主仓')`);
  ins(`INSERT INTO warehouses(id,owner,name) VALUES(2,101,'服务站仓')`);
  ins(`INSERT INTO warehouses(id,owner,name) VALUES(3,202,'乙账仓')`);
  ins(`INSERT INTO machine_models(id,owner,name,created_at) VALUES(1,101,'SY215C',${now})`);
  ins(`INSERT INTO machines(id,owner,machine_no,model_id,status,created_at) VALUES(1,101,'JX-2025-001',1,'sold',${now})`);
  ins(`INSERT INTO products(id,owner,name,material_code,sku,spec,unit,sale_price,serial_tracked,created_at) VALUES(1,101,'液压主泵','HP-200','HP-200','A8VO200','台',32000,1,${now})`);
  ins(`INSERT INTO products(id,owner,name,material_code,sku,spec,unit,sale_price,serial_tracked,created_at) VALUES(2,101,'液压滤芯','FL-01','FL-01','通用','个',120,0,${now})`);
  ins(`INSERT INTO products(id,owner,name,material_code,sku,spec,unit,sale_price,serial_tracked,created_at) VALUES(3,202,'乙账泵','BP-1','BP-1','X','台',100,1,${now})`);
  ins(`INSERT INTO product_batches(id,owner,product_id,warehouse_id,batch_no,qty,cost,created_at,updated_at) VALUES(1,101,1,1,'B2025-01',10,20000,${now},${now})`);
  return db;
}

console.log('\n===== v3.48 序列号（一物一码）追溯 =====\n');
const db = freshDb();

/* ---------------- ① 迁移幂等 + 默认关闭 ---------------- */
{
  console.log('① 迁移 029：幂等 + 老库兼容');
  let e1 = null, e2 = null;
  try { applySql(db, MIG029); } catch (e) { e1 = e; }
  try { applySql(db, MIG029); } catch (e) { e2 = e; }
  t('迁移首次执行无异常', !e1, e1 && e1.message);
  t('迁移重复执行仍无异常（幂等）', !e2, e2 && e2.message);
  const cols = db.q(`SELECT serial_tracked FROM products WHERE id=2`);
  t('products.serial_tracked 默认 0（存量商品不受影响）', Number(cols[0].serial_tracked) === 0, String(cols[0].serial_tracked));
}

/* ---------------- ② 纯函数：规范化与质保推算 ---------------- */
{
  console.log('\n② 规范化与质保推算');
  t('normSn 去空白 + 转大写', normSn(' sn-2025-001a ') === 'SN-2025-001A', normSn(' sn-2025-001a '));
  t('normSn 连续空白折叠', normSn('SN  2025  001') === 'SN2025001', normSn('SN  2025  001'));
  t('normSn 空值返回空串', normSn(null) === '' && normSn(undefined) === '');
  t('warrantyUntil：0 个月 = 不限（null）', warrantyUntil(now, 0) === null);
  const d = new Date(Date.UTC(2025, 0, 31));   // 2025-01-31
  t('warrantyUntil 月末对齐（1/31 + 1 月 = 2/28）', warrantyUntil(d.getTime(), 1) === '2025-02-28', warrantyUntil(d.getTime(), 1));
  t('warrantyUntil 跨年（2025-11-30 + 3 月 = 2026-02-28）',
    warrantyUntil(Date.UTC(2025, 10, 30), 3) === '2026-02-28', warrantyUntil(Date.UTC(2025, 10, 30), 3));
  // v3.96 lent → 7；v3.97 lost → 8；v3.100 consumed（BOM 耗用）→ 9。
  // 用显式集合断言，避免「数字对上但状态写错」
  const stKeys = Object.keys(SERIAL_STATUS).sort().join(',');
  t('状态字典含全部 9 个状态（含借出/盘亏/已耗用）',
    stKeys === ['instock', 'lent', 'sold', 'installed', 'service', 'returned', 'lost', 'consumed', 'scrap'].sort().join(','), stKeys);
}

/* ---------------- ③ 批量登记 ---------------- */
{
  console.log('\n③ 批量登记');
  const r1 = await registerSerials(db, 101, { productId: 1, warehouseId: 1, batchId: 1, warrantyMonths: 12, cost: 20000, snList: ['P20250001', 'P20250002', 'P20250003'] }, '张师傅');
  t('清单登记成功 3 件', r1.created === 3, JSON.stringify(r1));
  t('返回商品名便于提示', r1.productName === '液压主泵', String(r1.productName));

  const r2 = await registerSerials(db, 101, { productId: 1, warehouseId: 1, snList: ['P20250001', 'P20250003', 'P20250009'] });
  t('重复 SN 被跳过而非报错', r2.created === 1 && r2.skipped.length === 2, JSON.stringify(r2));

  const r3 = await registerSerials(db, 101, { productId: 1, warehouseId: 1, range: { prefix: 'PN', start: 1, end: 5, pad: 3 } });
  t('区间生成 5 件（PN001…PN005）', r3.created === 5, JSON.stringify(r3));
  const has = (sn) => db.q(`SELECT COUNT(*) AS c FROM product_serials WHERE owner=101 AND sn='${sn}'`)[0].c;
  t('区间首件 PN001 已落库', Number(has('PN001')) === 1);
  t('区间末件 PN005 已落库', Number(has('PN005')) === 1);

  const r4 = await registerSerials(db, 101, { productId: 0, snList: ['X1'] });
  t('缺商品被拒绝', !!r4.error, String(r4.error));
  const r5 = await registerSerials(db, 101, { productId: 999, snList: ['X1'] });
  t('商品不存在被拒绝', !!r5.error, String(r5.error));
  const r6 = await registerSerials(db, 101, { productId: 1, range: { prefix: 'BIG', start: 1, end: 5000 } });
  t('单次超 2000 件被拒绝', !!r6.error, String(r6.error));
  const r7 = await registerSerials(db, 101, { productId: 1, snList: ['  ', ''] });
  t('全空清单被拒绝', !!r7.error, String(r7.error));

  const raw = db.q(`SELECT sn, sn_raw FROM product_serials WHERE owner=101 AND sn='P20250001'`)[0];
  t('sn 存规范化值、sn_raw 保留原始串', raw.sn === 'P20250001' && raw.sn_raw === 'P20250001');
}

/* ---------------- ④ 状态机跃迁 ---------------- */
{
  console.log('\n④ 状态机跃迁');
  const ok1 = await serialTransit(db, 101, { sn: 'P20250001', to: 'sold', ref: 'SA-20250915-001', partyId: 1, partyKind: 'customer' });
  t('在库 → 已售 成功', ok1.ok === 1 && ok1.to === 'sold', JSON.stringify(ok1));

  // v3.49 起 sold→instock 是**合法**跃迁：销售单作废要把货直接退回自己仓（可再售），
  // 若强制走「已退回」中间态，每次作废都要再手工归位一次，反而制造脏数据。
  const back1 = await serialTransit(db, 101, { sn: 'P20250001', to: 'instock', etype: 'return', ref: 'SA-20250915-001' });
  t('已售 → 在库 放行（销售作废回退）', back1.ok === 1 && back1.to === 'instock', JSON.stringify(back1));
  // 回到已售，供后续断言继续沿用
  await serialTransit(db, 101, { sn: 'P20250001', to: 'sold', ref: 'SA-20250915-001', partyId: 1, partyKind: 'customer' });

  const bad1b = await serialTransit(db, 101, { sn: 'P20250001', to: 'nonsense' });
  t('非法状态被拦截', !!bad1b.error, String(bad1b.error));

  const bad2 = await serialTransit(db, 101, { sn: 'NOPE-000', to: 'sold' });
  t('不存在的 SN 被拦截', !!bad2.error, String(bad2.error));

  const bad3 = await serialTransit(db, 101, { sn: 'P20250001', to: '不存在的状态' });
  t('非法目标状态被拦截', !!bad3.error, String(bad3.error));

  const ok2 = await serialTransit(db, 101, { sn: 'P20250002', to: 'installed', machineId: 1, etype: 'install', ref: 'WO-001' });
  t('在库 → 已装机 成功（绑定整机）', ok2.ok === 1 && ok2.to === 'installed', JSON.stringify(ok2));
  const row = db.q(`SELECT machine_id, status FROM product_serials WHERE owner=101 AND sn='P20250002'`)[0];
  t('装机后 machine_id 正确落库', Number(row.machine_id) === 1, String(row.machine_id));

  const ok3 = await serialTransit(db, 101, { sn: 'P20250003', to: 'scrap', etype: 'scrap', note: '运输损坏' });
  t('在库 → 报废 成功', ok3.ok === 1, JSON.stringify(ok3));
  const bad4 = await serialTransit(db, 101, { sn: 'P20250003', to: 'sold' });
  t('报废是终态，不可再出库', !!bad4.error, String(bad4.error));

  const ok4 = await serialTransit(db, 101, { sn: 'P20250001', to: 'returned', etype: 'return', ref: 'RT-001' });
  t('已售 → 已退回 成功', ok4.ok === 1, JSON.stringify(ok4));
  const ok5 = await serialTransit(db, 101, { sn: 'P20250001', to: 'instock', etype: 'inbound' });
  t('已退回 → 在库 成功（可二次销售）', ok5.ok === 1, JSON.stringify(ok5));
}

/* ---------------- ⑤ 质保起算 ---------------- */
{
  console.log('\n⑤ 质保起算');
  await registerSerials(db, 101, { productId: 1, warehouseId: 1, warrantyMonths: 12, snList: ['W20250001'] });
  const before = db.q(`SELECT warranty_until FROM product_serials WHERE owner=101 AND sn='W20250001'`)[0];
  t('在库未售时不算质保（warranty_until 为空）', !before.warranty_until, String(before.warranty_until));
  const r = await serialTransit(db, 101, { sn: 'W20250001', to: 'sold', ref: 'SA-W1' });
  t('首次售出即起算质保（返回到期日）', !!r.warrantyUntil, String(r.warrantyUntil));
  const expect = warrantyUntil(Date.now(), 12);
  t('到期日 = 今天 + 12 个月', r.warrantyUntil === expect, `${r.warrantyUntil} vs ${expect}`);
  const after = db.q(`SELECT warranty_until FROM product_serials WHERE owner=101 AND sn='W20250001'`)[0];
  t('到期日已落库', after.warranty_until === expect, String(after.warranty_until));
  // 无质保期的件
  await registerSerials(db, 101, { productId: 1, warehouseId: 2, snList: ['W20250002'] });
  const r2 = await serialTransit(db, 101, { sn: 'W20250002', to: 'sold', ref: 'SA-W2' });
  t('未设质保期的件售出后仍无到期日', !r2.warrantyUntil, String(r2.warrantyUntil));
}

/* ---------------- ⑥ 全链路追溯 ---------------- */
{
  console.log('\n⑥ 全链路追溯');
  const tr = await traceSerial(db, 101, '  p20250002  ');   // 故意带空白小写
  t('追溯支持带空白/小写的 SN（先规范化）', !tr.error, String(tr.error));
  t('追溯带出商品名', tr.serial.product_name === '液压主泵', String(tr.serial.product_name));
  t('追溯带出装机机号', tr.serial.machine_no === 'JX-2025-001', String(tr.serial.machine_no));
  t('状态标签为中文', tr.statusLabel === '已装机', String(tr.statusLabel));
  t('流水至少含登记与装机 2 条', (tr.events || []).length >= 2, String((tr.events || []).length));
  const etypes = (tr.events || []).map((e) => e.etype);
  t('流水首条为登记', etypes[0] === 'register', JSON.stringify(etypes));
  t('流水含装机事件', etypes.includes('install'), JSON.stringify(etypes));
  const asc = (tr.events || []).every((e, i, a) => i === 0 || a[i - 1].created_at <= e.created_at);
  t('流水按时间正序', asc);
  t('同批次兄弟件可列出（召回场景）', (tr.siblings || []).length > 0, String((tr.siblings || []).length));
  const notFound = await traceSerial(db, 101, 'NOT-EXIST');
  t('不存在的 SN 追溯返回错误', !!notFound.error);
  const empty = await traceSerial(db, 101, '');
  t('空 SN 被拒绝', !!empty.error);
}

/* ---------------- ⑦ 列表筛选与统计 ---------------- */
{
  console.log('\n⑦ 列表筛选与统计');
  const all = await listSerials(db, 101, { pageSize: 100 });
  t('列表返回全部（分页前）', all.total >= 11, String(all.total));
  t('列表带商品名', all.rows.every((r) => r.product_name), '');
  const instock = await listSerials(db, 101, { status: 'instock', pageSize: 100 });
  t('按状态筛选只返回在库', instock.rows.every((r) => r.status === 'instock') && instock.rows.length > 0, String(instock.rows.length));
  const kw = await listSerials(db, 101, { q: 'PN00', pageSize: 100 });
  t('按 SN 关键词模糊检索', kw.rows.length >= 5, String(kw.rows.length));
  const byWh = await listSerials(db, 101, { warehouseId: 2, pageSize: 100 });
  t('按仓库筛选', byWh.rows.every((r) => r.warehouse_id === 2), '');
  const st = await serialStats(db, 101, { dueDays: 30 });
  t('统计总数与列表一致', st.total === all.total, `${st.total} vs ${all.total}`);
  t('统计覆盖全部 9 个状态分布（含借出/盘亏/已耗用）', Object.keys(st.dist).length === 9, String(Object.keys(st.dist).length));
  t('已启用序列号的商品数 = 1', st.trackedProducts === 1, String(st.trackedProducts));
  const wq = await serialWarranty(db, 101, { days: 400 });
  t('质保看板能查到 12 个月到期的件', (wq.rows || []).length >= 1, String((wq.rows || []).length));
  const wexp = await serialWarranty(db, 101, { days: 1, onlyExpired: true });
  t('已过保清单当前为空', (wexp.rows || []).length === 0, String((wexp.rows || []).length));
  const w2 = await serialWarranty(db, 101, { days: 30 });
  t('30 天内到期为空（质保 12 个月）', (w2.rows || []).length === 0, String((w2.rows || []).length));
}

/* ---------------- ⑧ 多账套隔离 ---------------- */
{
  console.log('\n⑧ 多账套隔离');
  await registerSerials(db, 202, { productId: 3, warehouseId: 3, snList: ['BPM-001'] });
  const mine = await listSerials(db, 101, { pageSize: 200 });
  t('甲账套看不到乙账套的 SN', !mine.rows.some((r) => r.sn === 'BPM-001'));
  const theirs = await listSerials(db, 202, { pageSize: 200 });
  t('乙账套只看得到自己的 1 件', theirs.rows.length === 1 && theirs.rows[0].sn === 'BPM-001', String(theirs.rows.length));
  const cross = await traceSerial(db, 101, 'BPM-001');
  t('跨账套追溯查不到（不被泄漏）', !!cross.error, JSON.stringify(cross).slice(0, 80));
  const crossT = await serialTransit(db, 101, { sn: 'BPM-001', to: 'sold' });
  t('跨账套改状态被拦截', !!crossT.error, String(crossT.error));
  const st2 = await serialStats(db, 202, {});
  t('乙账套统计只算自己', st2.total === 1, String(st2.total));
}

console.log(`\n===== v3.48 序列号追溯：通过 ${pass} / 失败 ${fail} =====\n`);
if (fail) process.exit(1);
