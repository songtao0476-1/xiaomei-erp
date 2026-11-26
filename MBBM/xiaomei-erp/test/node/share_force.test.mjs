// 分享电子单据 v3.16 后端冒烟：force=true 自动 revoke 旧链 + 拿到新 url
// 复现 bug：销售单已分享过（active share 存在），再次打开弹窗时 token 不可恢复
// → url 字段为空 → 二维码不渲染。修复后强制 force=true 触发 revoke+create 新链。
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
  const O = 17;
  // 准备：客户、销售出库单（已确认）
  db.prepare(`INSERT INTO customers(owner,name) VALUES(?,?)`).bind(O, '上海建机').run();
  const cust = Number(db.prepare(`SELECT last_insert_rowid() AS id`).first().id);
  db.prepare(`INSERT INTO warehouses(owner,name) VALUES(?,?)`).bind(O, '中心库').run();
  const wid = Number(db.prepare(`SELECT last_insert_rowid() AS id`).first().id);
  db.prepare(`INSERT INTO products(owner,name,cost_price,unit,created_at) VALUES(?,?,?,?,?)`).bind(O, '柴油滤芯', 30, '个', Date.now()).run();
  const pid = Number(db.prepare(`SELECT last_insert_rowid() AS id`).first().id);
  db.prepare(`INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)`).bind(O, pid, wid, 50).run();
  const now = Date.now();
  const sid = await S.createSale(db, O, { customer_id: cust, warehouse_id: wid, remark: '分享测试', kind: '出库', date: now, code: 'XS-' + now },
    [{ product_id: pid, qty: 5, price: 80, unit: '个' }]);
  t('销售单建单', !!sid);

  // === 复现：首次创建 share 拿到 url ===
  let cr = await S.createOrReuseShare(db, { owner: O, orderKind: 'sales', orderId: sid, createdBy: 1, ip: '127.0.0.1' });
  t('首次创建 share 拿 url', !!cr.token && !cr.reused, JSON.stringify({ reused: cr.reused, hasToken: !!cr.token }));

  // === 模拟「打开弹窗但 token 不可恢复」：listShareForOrder 不返回 token/url
  let lst = await S.listShareForOrder(db, O, 'sales', sid);
  t('listShareForOrder 返回 rows（1 条，未撤销）', lst.rows.length === 1 && !lst.rows[0].revoked);
  t('rows 里没有 url/token 字段（token 不可恢复）', lst.rows[0].url === undefined && lst.rows[0].token === undefined);

  // === 修复点：force=true 应先 revoke 旧链再创建新链，新链拿 url ===
  // 这里直接模拟后端 force 行为：revokeAllActiveShares + createOrReuseShare
  let r = await S.revokeAllActiveShares(db, O, 'sales', sid, '测试');
  t('revokeAllActiveShares 撤销 1 条', r.revoked === 1, JSON.stringify(r));
  let cr2 = await S.createOrReuseShare(db, { owner: O, orderKind: 'sales', orderId: sid, createdBy: 1, ip: '127.0.0.1' });
  t('force 后创建新链并拿到 url', !!cr2.token && !cr2.reused, JSON.stringify({ reused: cr2.reused, hasToken: !!cr2.token }));

  // 验证：现在 list 应有 2 条（1 active + 1 revoked）
  lst = await S.listShareForOrder(db, O, 'sales', sid);
  const active = lst.rows.filter(r => !r.revoked);
  const revoked = lst.rows.filter(r => r.revoked);
  t('listShareForOrder 现在 1 active + 1 revoked', active.length === 1 && revoked.length === 1, JSON.stringify({ active: active.length, revoked: revoked.length }));
  t('新 active 链是 force 后的最新一条', active[0].id !== revoked[0].id, JSON.stringify({ activeId: active[0].id, revokedId: revoked[0].id }));

  // 验证：流转事件应有 revoke + create（listShareForOrder 已内联 events）
  const allEvents = [...active[0].events, ...revoked[0].events];
  const kinds = allEvents.map(e => e.event).sort();
  t('事件含 create + revoke', kinds.includes('create') && kinds.includes('revoke'), JSON.stringify(kinds));

  // === 边界：再次 force 应撤销当前 active（前面 force 后又重建的那条），旧撤销的跳过
  const r2 = await S.revokeAllActiveShares(db, O, 'sales', sid, '再测');
  t('再次 force 撤销当前 active（1 条）', r2.revoked === 1, JSON.stringify(r2));

  // === 边界：从未分享过的订单 → force=true 应直接创建
  const sid2 = await S.createSale(db, O, { customer_id: cust, warehouse_id: wid, remark: '新单', kind: '出库', date: now + 1, code: 'XS-' + (now + 1) },
    [{ product_id: pid, qty: 2, price: 80, unit: '个' }]);
  const cr3 = await S.createOrReuseShare(db, { owner: O, orderKind: 'sales', orderId: sid2, createdBy: 1, ip: '127.0.0.1' });
  t('全新订单 create 拿到 url', !!cr3.token && !cr3.reused, JSON.stringify(cr3));

  console.log(`\nresult: ${pass} passed, ${fail} failed`);
  process.exit(fail > 0 ? 1 : 0);
}
main().catch(e => { console.error('FATAL', e); process.exit(2); });
