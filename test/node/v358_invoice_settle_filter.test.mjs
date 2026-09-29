// v3.58 发票列表「核销进度筛选」正确性自测
// 运行： node test/node/v358_invoice_settle_filter.test.mjs
// 背景：listInvoices 的 settle 筛选原实现为「SQL 取 limit 条 → 内存 filter」，
//       账套发票数超过 limit 时会先按 id 倒序截断再筛选：未核销/部分/已核销列表
//       既漏较早命中行、条数也偏少（网页端发票核销页与小程序发票页均传 settle 参数）。
// 本测试锁死：①筛选下推 SQL 后 limit 作用于命中集；②与 settleStatusOf 同口径（含 1e-6 容差）；
//           ③未知筛选值返回空集而非全部；④跨账套隔离不回归。
import { readFileSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import { listInvoices, settleStatusOf } from '../../worker/src/store.js';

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
  // 账套 A：20 张已结清（较早 id） + 8 张未核销 + 3 张部分 + 2 张作废（较晚 id）
  let seq = 0;
  const add = (owner, status, amt, settled, code) => {
    seq++;
    ins(`INSERT INTO invoices(owner,code,order_kind,order_id,order_code,party_id,customer_name,invoice_type,amount,status,note,created_at,direction,party_kind,settled_amt)
         VALUES(${owner},'${code}','manual',0,'',NULL,'客户${seq}','普通发票',${amt},'${status}','',${now + seq},'out','customer',${settled})`);
  };
  for (let i = 0; i < 20; i++) add(A, 'issued', 1000, 1000, `INV-SET-${String(i + 1).padStart(2, '0')}`);        // settled
  for (let i = 0; i < 8; i++) add(A, 'issued', 1000, 0, `INV-UNS-${String(i + 1).padStart(2, '0')}`);         // unsettled
  for (let i = 0; i < 3; i++) add(A, 'issued', 1000, 400, `INV-PAR-${i + 1}`);                                 // partial
  for (let i = 0; i < 2; i++) add(A, 'void', 1000, 0, `INV-VOID-${i + 1}`);                                    // void
  // 账套 B：1 张未核销（用于隔离校验）
  add(B, 'issued', 500, 0, 'INV-B-UNS-1');
  return db;
}

async function main() {
  const db = freshDb();

  /* ---------- [1] limit 必须作用于命中集，而不是截断后再筛 ---------- */
  console.log('\n[1] settle 筛选 × limit');
  const uns5 = await listInvoices(db, A, { settle: 'unsettled', limit: 5 });
  t('① 未核销筛选 limit=5 返回满 5 条（修复前为 3 条）', uns5.rows.length === 5, `实际 ${uns5.rows.length}`);
  t('② 返回行全部为未核销状态', uns5.rows.every((r) => r.settle_status === 'unsettled'));
  t('③ 命中集按 id 倒序取前 5（不跳行）',
    uns5.rows.map((r) => r.code).join(',') === ['INV-UNS-08', 'INV-UNS-07', 'INV-UNS-06', 'INV-UNS-05', 'INV-UNS-04'].join(','),
    uns5.rows.map((r) => r.code).join(','));

  const unsAll = await listInvoices(db, A, { settle: 'unsettled', limit: 500 });
  t('④ 未核销共 8 张，limit 足够时全量召回', unsAll.rows.length === 8, `实际 ${unsAll.rows.length}`);

  /* ---------- [2] 与 settleStatusOf 同口径 ---------- */
  console.log('\n[2] 与派生状态函数同口径（含 1e-6 容差）');
  for (const s of ['unsettled', 'partial', 'settled', 'void']) {
    const r = await listInvoices(db, A, { settle: s, limit: 500 });
    t(`⑤ settle=${s} 返回行逐条经 settleStatusOf 复核一致`,
      r.rows.length > 0 && r.rows.every((x) => settleStatusOf(x) === s),
      `n=${r.rows.length}`);
  }
  {
    const p = await listInvoices(db, A, { settle: 'partial', limit: 500 });
    t('⑥ partial 命中 3 张（400/1000）', p.rows.length === 3, `实际 ${p.rows.length}`);
    const st = await listInvoices(db, A, { settle: 'settled', limit: 500 });
    t('⑦ settled 命中 20 张', st.rows.length === 20, `实际 ${st.rows.length}`);
    const vd = await listInvoices(db, A, { settle: 'void', limit: 500 });
    t('⑧ void 命中 2 张', vd.rows.length === 2, `实际 ${vd.rows.length}`);
  }
  // 容差边界：settled_amt 与 amount 相差 ≤1e-6 视为结清；差额 1e-5 视为部分
  {
    db.exec(`INSERT INTO invoices(owner,code,order_kind,order_id,amount,status,created_at,direction,settled_amt)
             VALUES(${A},'INV-EPS-1','manual',0,1000,'issued',${now + 999},'out',999.9999995)`);
    db.exec(`INSERT INTO invoices(owner,code,order_kind,order_id,amount,status,created_at,direction,settled_amt)
             VALUES(${A},'INV-EPS-2','manual',0,1000,'issued',${now + 998},'out',999.99999)`);
    const st2 = await listInvoices(db, A, { settle: 'settled', limit: 500 });
    const pa2 = await listInvoices(db, A, { settle: 'partial', limit: 500 });
    t('⑨ 容差内（差 5e-7）计为已结清', st2.rows.some((r) => r.code === 'INV-EPS-1'));
    t('⑩ 容差外（差 1e-5）计为部分核销', pa2.rows.some((r) => r.code === 'INV-EPS-2'));
    t('⑪ 边界行互斥（EPS-1 不在 partial、EPS-2 不在 settled）',
      !pa2.rows.some((r) => r.code === 'INV-EPS-1') && !st2.rows.some((r) => r.code === 'INV-EPS-2'));
  }

  /* ---------- [3] 非法筛选值 / 组合筛选 / 隔离 ---------- */
  console.log('\n[3] 非法值、组合筛选与账套隔离');
  const bad = await listInvoices(db, A, { settle: 'whatever', limit: 500 });
  t('⑫ 未知 settle 值返回空集（不静默退化为全部）', bad.rows.length === 0, `实际 ${bad.rows.length}`);

  const combo = await listInvoices(db, A, { settle: 'unsettled', direction: 'in', limit: 500 });
  t('⑬ settle × direction 组合筛选正确（无进项票 → 空）', combo.rows.length === 0, `实际 ${combo.rows.length}`);

  const other = await listInvoices(db, B, { settle: 'unsettled', limit: 500 });
  t('⑭ 跨账套隔离：B 账套只见自己的 1 张未核销', other.rows.length === 1 && other.rows[0].code === 'INV-B-UNS-1',
    other.rows.map((r) => r.code).join(','));

  const noFilter = await listInvoices(db, A, { limit: 10 });
  t('⑮ 不传 settle 时行为不变（按 id 倒序取前 10）', noFilter.rows.length === 10, `实际 ${noFilter.rows.length}`);
  t('⑯ 列表附带的 summary 为「命中集」口径（v3.59：不再以返回行为分母）',
    uns5.summary.scope === 'hit_total' && uns5.summary.count === 8 && uns5.summary.returned === 5
      && uns5.summary.unsettled === 8 && uns5.summary.settled_cnt === 0,
    JSON.stringify(uns5.summary));

  console.log(`\n通过 ${pass} / 失败 ${fail}`);
  process.exit(fail === 0 ? 0 : 1);
}

main();
