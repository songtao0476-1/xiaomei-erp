// v3.16b 综合冒烟：
//  [A] 电子签字角色开关：setShareRoles / getShareRoles / status 按启用角色计
//  [B] 盘点过账自动固化差异报告：completeStockTake 写 stock_take_reports，可查/可列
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
  const O = 21;

  // ===== [A] 签字角色开关 =====
  let roles = await S.getShareRoles(db, O);
  t('默认启用三方', roles.length === 3 && roles.includes('customer') && roles.includes('reviewer'), JSON.stringify(roles));
  // 只留 客户+复核（关掉经手人）
  let setR = await S.setShareRoles(db, O, ['customer', 'reviewer']);
  t('setShareRoles 收敛为 [customer,reviewer]', setR.roles.length === 2 && !setR.roles.includes('handler'), JSON.stringify(setR.roles));
  // 不允许全关
  let set0 = await S.setShareRoles(db, O, []);
  t('全关被拒', !!set0.error && set0.error === 'at_least_one', JSON.stringify(set0));
  // getShareByToken 应带 needed_roles
  const now = Date.now();
  db.prepare(`INSERT INTO customers(owner,name) VALUES(?,?)`).bind(O, '建筑商').run();
  const cust = Number(db.prepare(`SELECT last_insert_rowid() AS id`).first().id);
  db.prepare(`INSERT INTO warehouses(owner,name) VALUES(?,?)`).bind(O, '中心库').run();
  const wid = Number(db.prepare(`SELECT last_insert_rowid() AS id`).first().id);
  db.prepare(`INSERT INTO products(owner,name,cost_price,unit,created_at) VALUES(?,?,?,?,?)`).bind(O, '滤芯X', 10, '个', now).run();
  const pid = Number(db.prepare(`SELECT last_insert_rowid() AS id`).first().id);
  const sid = await S.createSale(db, O, { customer_id: cust, warehouse_id: wid, remark: 't', kind: '出库', date: now, code: 'XS-' + now },
    [{ product_id: pid, qty: 2, price: 20, unit: '个' }]);
  const cr = await S.createOrReuseShare(db, { owner: O, orderKind: 'sales', orderId: sid, createdBy: 1, ip: '' });
  t('创建 share 拿到 url', !!cr.token);
  // 客户签字
  const sigOk = await S.signShare(db, cr.token, { role: 'customer', signerName: '王工', imageData: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', ip: '' });
  t('客户可签', sigOk.ok === true, JSON.stringify(sigOk));
  // 此时启用角色=2（customer已签）→ partial（还差 reviewer）
  let lst = await S.listShareForOrder(db, O, 'sales', sid);
  t('客户签后 status=partial', lst.rows[0].status === 'partial', JSON.stringify({ status: lst.rows[0].status, needed: lst.rows[0].needed_roles }));
  t('needed_roles=[customer,reviewer]', JSON.stringify(lst.rows[0].needed_roles) === JSON.stringify(['customer', 'reviewer']), JSON.stringify(lst.rows[0].needed_roles));
  // 经手人(被关)再签 → 仍 partial（不计入启用角色）
  await S.signShare(db, cr.token, { role: 'handler', signerName: '经手', imageData: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', ip: '' });
  lst = await S.listShareForOrder(db, O, 'sales', sid);
  t('handler(被关)签字后仍 partial', lst.rows[0].status === 'partial', JSON.stringify(lst.rows[0].status));
  // reviewer 签 → signed
  const sigR = await S.signShare(db, cr.token, { role: 'reviewer', signerName: '复核', imageData: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', ip: '' });
  t('reviewer 可签', sigR.ok === true, JSON.stringify(sigR));
  lst = await S.listShareForOrder(db, O, 'sales', sid);
  t('两方签完 → signed', lst.rows[0].status === 'signed', JSON.stringify({ status: lst.rows[0].status, needed: lst.rows[0].needed_roles }));
  // v3.35：签名页取消二次输入姓名 —— 未传 signerName 时以角色名兜底（不再报 name_required），空签名图仍拒
  const IMG1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const sid2 = await S.createSale(db, O, { customer_id: cust, warehouse_id: wid, remark: 't2', kind: '出库', date: now, code: 'XS2-' + now },
    [{ product_id: pid, qty: 1, price: 20, unit: '个' }]);
  const cr2 = await S.createOrReuseShare(db, { owner: O, orderKind: 'sales', orderId: sid2, createdBy: 1, ip: '' });
  const sigNoName = await S.signShare(db, cr2.token, { role: 'customer', imageData: IMG1, ip: '' });
  t('v3.35 未传姓名可签（角色名兜底）', sigNoName.ok === true, JSON.stringify(sigNoName));
  const sigBadImg = await S.signShare(db, cr2.token, { role: 'reviewer', imageData: '', ip: '' });
  t('v3.35 空签名图仍被拒 bad_signature', sigBadImg.error === 'bad_signature', JSON.stringify(sigBadImg));
  // 恢复默认
  await S.setShareRoles(db, O, ['customer', 'handler', 'reviewer']);

  // ===== [B] 盘点过账固化差异报告 =====
  // 独立建一仓一商品，避免依赖 [A] 残留
  db.prepare(`INSERT INTO warehouses(owner,name) VALUES(?,?)`).bind(O, '盘点仓B').run();
  const w2 = Number(db.prepare(`SELECT last_insert_rowid() AS id`).first().id);
  db.prepare(`INSERT INTO products(owner,name,cost_price,unit,created_at) VALUES(?,?,?,?,?)`).bind(O, '盘点商品', 15, '个', Date.now()).run();
  const pA = Number(db.prepare(`SELECT last_insert_rowid() AS id`).first().id);
  db.prepare(`INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,100)`).bind(O, pA, w2).run();
  const full = await S.createStockTake(db, O, { warehouse_ids: [w2], kind: 'full' });
  const fullId = full.ids[0];
  let its = await S.getStockTakeItems(db, fullId, O);
  const it = its[0];
  // 盘亏 100→80
  await S.setStockTakeItemCount(db, O, it.id, { counted: 80, loss_reason: '破损' });
  await S.submitStockTakeForReview(db, O, fullId);
  const comp = await S.completeStockTake(db, O, fullId, { reviewer: '复核员' });
  t('过账成功', comp.ok === true, JSON.stringify(comp));
  // 报告已固化
  const rep = await S.getStockTakeReport(db, O, fullId);
  t('固化报告生成', !!rep && rep.diff_items === 1, JSON.stringify(rep && { diff: rep.diff_items, loss: rep.loss_qty }));
  t('盘亏数量=20', rep && Number(rep.loss_qty) === 20, JSON.stringify(rep && rep.loss_qty));
  t('report_no 带 -R', rep && String(rep.report_no).endsWith('-R'), JSON.stringify(rep && rep.report_no));
  const rb = rep.reason_breakdown || [];
  t('报损原因=破损 含数量', rb.some(x => x.reason === '破损' && x.qty === 20), JSON.stringify(rb));
  // 列表查询
  const list = await S.listStockTakeReports(db, O, {});
  t('listStockTakeReports 返回该报告', list.total === 1 && list.rows[0].stock_take_id === fullId, JSON.stringify({ total: list.total }));
  t('列表带 take_code/warehouse', !!list.rows[0].take_code, JSON.stringify(list.rows[0] && list.rows[0].take_code));
  // 已完成盘点单 GET 应带 report
  const st = await S.getStockTake(db, fullId, O);

  console.log(`\nresult: ${pass} passed, ${fail} failed`);
  process.exit(fail > 0 ? 1 : 0);
}
main().catch(e => { console.error('FATAL', e); process.exit(2); });
