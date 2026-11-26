// v3.58 发票列表「命中总数 / 截断标记」自测
// 运行： node test/node/v358_invoice_paging.test.mjs
// 背景：listInvoices 过去只返回截断后的行数（total = rows.length），网页端发票台账
//       固定请求 limit=800，账套超过 800 张时用户看到的就是「全部」，看板数字与列表
//       张数打架且没有任何提示，无从判断是否还有更多数据。
// 本测试锁死新增字段语义：
//   ① hit_total = 筛选命中的全量张数（不受 limit 影响）；
//   ② truncated = hit_total > 返回行数，供前端提示「仅显示最近 N 张」；
//   ③ limit 生效值与上限收敛（默认 500，最大 2000）；
//   ④ 未截断时 hit_total 与 summary.count 一致（看板口径不漂移）；
//   ⑤ 跨账套隔离下 hit_total 只统计本账套。
import { readFileSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import { listInvoices } from '../../worker/src/store.js';

const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');

let pass = 0, fail = 0;
const t = (n, c, extra = '') => { if (c) { pass++; console.log(`  ✅ ${n}`); } else { fail++; console.log(`  ❌ ${n} ${extra}`); } };

const now = Date.now();
const A = 101, B = 202;

function freshDb() {
  const db = makeD1();
  applySql(db, schema);
  const ins = (sql) => db.exec(sql);
  for (const id of [A, B]) {
    ins(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(${id},'u${id}@t','老板${id}','账套${id}','x',${now})`);
    ins(`INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,industry,created_at) VALUES(${id},'账套${id}','company',${id},'opened',${now},'批发零售',${now})`);
    ins(`INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(${id},${id},'owner',${now})`);
  }
  let seq = 0;
  const add = (owner, status, amt, settled, code) => {
    seq++;
    ins(`INSERT INTO invoices(owner,code,order_kind,order_id,order_code,party_id,customer_name,invoice_type,amount,status,note,created_at,direction,party_kind,settled_amt)
         VALUES(${owner},'${code}','manual',0,'',NULL,'客户${seq}','普通发票',${amt},'${status}','',${now + seq},'out','customer',${settled})`);
  };
  // 账套 A：20 张已结清（较早 id） + 8 张未核销 + 2 张作废 = 30 张
  for (let i = 0; i < 20; i++) add(A, 'issued', 1000, 1000, `INV-PG-SET-${i + 1}`);
  for (let i = 0; i < 8; i++) add(A, 'issued', 1000, 0, `INV-PG-UNS-${i + 1}`);
  for (let i = 0; i < 2; i++) add(A, 'void', 1000, 0, `INV-PG-VOID-${i + 1}`);
  // 账套 B：1 张未核销（隔离校验）
  add(B, 'issued', 500, 0, 'INV-PG-B-1');
  return db;
}

async function main() {
  const db = freshDb();

  /* ---------- 1. 截断场景：limit 小于命中数 ---------- */
  const r1 = await listInvoices(db, A, { limit: 10 });
  t('截断场景：只返回 limit 条', r1.rows.length === 10, `rows=${r1.rows.length}`);
  t('截断场景：hit_total 为全量命中数 30', r1.hit_total === 30, `hit_total=${r1.hit_total}`);
  t('截断场景：truncated=true', r1.truncated === true);
  t('截断场景：limit 回显生效值 10', r1.limit === 10, `limit=${r1.limit}`);
  t('截断场景：total 仍是返回行数（兼容旧字段语义）', r1.total === 10, `total=${r1.total}`);
  t('截断场景：summary 为「命中集」口径（count=命中全量 30，returned=本页 10）',
    r1.summary.scope === 'hit_total' && r1.summary.count === 30 && r1.summary.returned === 10,
    JSON.stringify(r1.summary));

  /* ---------- 2. 未截断场景 ---------- */
  const r2 = await listInvoices(db, A, { settle: 'unsettled', limit: 100 });
  t('未截断：命中 8 张未核销全部返回', r2.rows.length === 8 && r2.hit_total === 8, `${r2.rows.length}/${r2.hit_total}`);
  t('未截断：truncated=false', r2.truncated === false);
  t('未截断：hit_total 与 summary.count 一致', r2.hit_total === r2.summary.count);

  /* ---------- 3. 边界：limit 缺省与上限收敛 ---------- */
  const r3 = await listInvoices(db, A, {});
  t('缺省 limit=500 回显', r3.limit === 500, `limit=${r3.limit}`);
  t('缺省 limit 下 30 张全量返回且不截断', r3.rows.length === 30 && r3.truncated === false);
  const r4 = await listInvoices(db, A, { limit: 99999 });
  t('limit 上限收敛到 2000', r4.limit === 2000, `limit=${r4.limit}`);
  const r5 = await listInvoices(db, A, { limit: 0 });
  t('limit=0 视为缺省 500（不做 0 条查询）', r5.limit === 500 && r5.rows.length === 30, `limit=${r5.limit}`);

  /* ---------- 4. 与其他筛选条件叠加时 hit_total 同步收窄 ---------- */
  const r6 = await listInvoices(db, A, { settle: 'void', limit: 10 });
  t('作废筛选：hit_total=2 且未截断', r6.hit_total === 2 && r6.truncated === false, `${r6.hit_total}/${r6.truncated}`);
  const r7 = await listInvoices(db, A, { q: 'INV-PG-UNS', limit: 3 });
  t('关键词 + limit：hit_total=8、返回 3 条、truncated=true',
    r7.hit_total === 8 && r7.rows.length === 3 && r7.truncated === true, `${r7.hit_total}/${r7.rows.length}`);
  const r8 = await listInvoices(db, A, { settle: 'unknown-value' });
  t('未知筛选值：命中 0 且不误报截断', r8.hit_total === 0 && r8.rows.length === 0 && r8.truncated === false);

  /* ---------- 5. 跨账套隔离 ---------- */
  const rb = await listInvoices(db, B, { limit: 10 });
  t('账套隔离：B 的 hit_total 只统计本账套（1）', rb.hit_total === 1 && rb.rows.length === 1, `hit_total=${rb.hit_total}`);

  console.log(`\n通过 ${pass} / 失败 ${fail}`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
