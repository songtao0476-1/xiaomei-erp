// 回归测试：商品新建「备注」落库 + 往来单位「地址」落库（v3.11 bug 修复验证）
// 运行：node --experimental-sqlite test/node/product_note_party_addr.test.mjs
import { readFileSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import {
  createProduct, updateProduct,
  createParty, updateParty, listParties,
} from '../../worker/src/store.js';

const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
const MIG011 = readFileSync(new URL('../../worker/schema_migrations/011_party_address.sql', import.meta.url), 'utf8');

let pass = 0, fail = 0;
function t(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} ${extra}`); }
}
async function first(db, sql, p = []) {
  const stmt = db.prepare(sql);
  if (p.length) stmt.bind(...p);
  const rows = stmt.all();
  return rows.results[0];
}

async function main() {
  const db = makeD1();
  applySql(db, schema);
  applySql(db, MIG011);

  console.log('\n[1] 商品新建带备注（BUG-1 回归）');
  const pid = await createProduct(db, 1, {
    name: 'UT-备注测试商品', sku: 'UT-NOTE-001', unit: '个',
    cost_price: 5, sale_price: 10, note: '新建时备注',
  });
  const p1 = await first(db, 'SELECT * FROM products WHERE id=?', [pid]);
  t('新建商品 note 落库', p1 && p1.note === '新建时备注', JSON.stringify(p1 && p1.note));
  await updateProduct(db, 1, pid, { note: '编辑后更新' });
  const p2 = await first(db, 'SELECT note FROM products WHERE id=?', [pid]);
  t('编辑 note 仍可更新', p2.note === '编辑后更新');
  const pNoNote = await createProduct(db, 1, { name: 'UT-无备注', sku: 'UT-NONE-001' });
  const p3 = await first(db, 'SELECT note FROM products WHERE id=?', [pNoNote]);
  t('不传备注时 note 为空(:空白兜底)', p3.note === '' || p3.note === null, 'note=' + JSON.stringify(p3.note));

  console.log('\n[2] 客户地址落库（BUG-3 回归）');
  const cid = await createParty(db, 'customers', 1, {
    name: 'UT-地址客户', contact: '李四', phone: '13800000001',
    note: '客户备注', address: '湖南省长沙市麓谷工业园8栋',
  });
  const c1 = await first(db, 'SELECT * FROM customers WHERE id=?', [cid]);
  t('新建客户 address 落库', c1 && c1.address === '湖南省长沙市麓谷工业园8栋', JSON.stringify(c1 && c1.address));
  t('新建客户 note 仍落库（回归）', c1 && c1.note === '客户备注');
  await updateParty(db, 'customers', 1, cid, {
    name: 'UT-地址客户', contact: '李四', phone: '13800000001',
    note: '客户备注', address: '湖南省株洲市天元区', tier_id: null,
  });
  const c2 = await first(db, 'SELECT address,note FROM customers WHERE id=?', [cid]);
  t('编辑客户 address 落库', c2.address === '湖南省株洲市天元区', JSON.stringify(c2));
  t('编辑客户 note 保留', c2.note === '客户备注');

  console.log('\n[3] 供应商地址落库（BUG-3 回归）');
  const sid = await createParty(db, 'suppliers', 1, {
    name: 'UT-地址供应商', contact: '王五', phone: '13900000002',
    note: '供方备注', address: '山东省青岛市城阳区',
  });
  const s1 = await first(db, 'SELECT * FROM suppliers WHERE id=?', [sid]);
  t('新建供应商 address 落库', s1 && s1.address === '山东省青岛市城阳区', JSON.stringify(s1 && s1.address));
  await updateParty(db, 'suppliers', 1, sid, {
    name: 'UT-地址供应商', contact: '王五', phone: '13900000002', note: '供方备注', address: '青岛西海岸新区',
  });
  const s2 = await first(db, 'SELECT address FROM suppliers WHERE id=?', [sid]);
  t('编辑供应商 address 落库', s2.address === '青岛西海岸新区');

  console.log('\n[4] 列表透出 + 跨 owner 隔离（回归）');
  const cusList = await listParties(db, 'customers', 1);
  t('客户列表含 address 字段', cusList[0] && 'address' in cusList[0]);
  const supList = await listParties(db, 'suppliers', 2);
  t('owner=2 看不到 owner=1 的供应商', supList.length === 0, 'len=' + supList.length);

  console.log(`\n===== 商品备注/往来地址回归：通过 ${pass} / 失败 ${fail} =====`);
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error('❌ 异常', e); process.exit(1); });
