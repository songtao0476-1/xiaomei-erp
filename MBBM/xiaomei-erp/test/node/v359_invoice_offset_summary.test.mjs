// v3.59 发票列表「offset 分页 + 命中集 summary + 容差单一真源」自测
// 运行： node test/node/v359_invoice_offset_summary.test.mjs
// 背景（承接 v3.58 遗留）：
//   ① 看板 summary 原先以「返回行」为分母：账套命中 5000 张、limit=800 时，
//      列表头写「命中 5000 张」而 summary 金额/张数只覆盖最近 800 张，两个数字自相矛盾。
//      v3.59 起 summary 统一为「命中集全量」口径并标注 scope='hit_total'。
//   ② 原先没有 offset，被 limit 截断的更早数据只能靠筛选翻找；v3.59 新增 offset，
//      两端（http://web / 小程序）的「加载更早」按 offset 续取。
//   ③ 详情 / 列表接口回传 inv_eps，前端容差不再各自硬编码（原先 0.005 ≠ worker 1e-6）。
import { readFileSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import { listInvoices, getInvoice, invoiceSummary, INV_EPS } from '../../worker/src/store.js';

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
  const add = (owner, status, amt, settled, code, dir = 'out') => {
    seq++;
    ins(`INSERT INTO invoices(owner,code,order_kind,order_id,order_code,party_id,customer_name,invoice_type,amount,status,note,created_at,direction,party_kind,settled_amt)
         VALUES(${owner},'${code}','manual',0,'',NULL,'客户${seq}','普通发票',${amt},'${status}','',${now + seq},'${dir}','customer',${settled})`);
  };
  // 账套 A：20 张已结清 + 8 张未核销 + 2 张作废 = 30 张（金额均为 1000）
  for (let i = 0; i < 20; i++) add(A, 'issued', 1000, 1000, `INV-OF-SET-${i + 1}`);
  for (let i = 0; i < 8; i++) add(A, 'issued', 1000, 0, `INV-OF-UNS-${i + 1}`);
  for (let i = 0; i < 2; i++) add(A, 'void', 1000, 0, `INV-OF-VOID-${i + 1}`);
  // 账套 B：1 张未核销，金额 500（跨账套隔离）
  add(B, 'issued', 500, 0, 'INV-OF-B-1');
  return db;
}

async function main() {
  const db = freshDb();

  /* ---------- 1. offset 续取：不重不漏 ---------- */
  const p1 = await listInvoices(db, A, { limit: 10, offset: 0 });
  const p2 = await listInvoices(db, A, { limit: 10, offset: 10 });
  const p3 = await listInvoices(db, A, { limit: 10, offset: 20 });
  const merged = [...p1.rows, ...p2.rows, ...p3.rows];
  t('① offset 三段各返回 10 条', p1.rows.length === 10 && p2.rows.length === 10 && p3.rows.length === 10,
    `${p1.rows.length}/${p2.rows.length}/${p3.rows.length}`);
  t('② 三段合并 30 条且无重复（id 唯一）',
    merged.length === 30 && new Set(merged.map((r) => r.id)).size === 30);
  t('③ 顺序按 id 倒序严格递减（分页稳定）',
    merged.every((r, i) => i === 0 || merged[i - 1].id > r.id));
  t('④ 三段合并等于一次全量取（limit=100）',
    merged.map((r) => r.id).join(',') === (await listInvoices(db, A, { limit: 100 })).rows.map((r) => r.id).join(','));

  /* ---------- 2. loaded / remaining / truncated 递推 ---------- */
  t('⑤ 首屏 loaded=10 / remaining=20 / truncated=true',
    p1.loaded === 10 && p1.remaining === 20 && p1.truncated === true,
    `loaded=${p1.loaded} remaining=${p1.remaining} truncated=${p1.truncated}`);
  t('⑥ 第二屏 offset 回显 10 / loaded=20 / remaining=10',
    p2.offset === 10 && p2.loaded === 20 && p2.remaining === 10,
    JSON.stringify({ offset: p2.offset, loaded: p2.loaded, remaining: p2.remaining }));
  t('⑦ 末屏 loaded=30 / remaining=0 / truncated=false',
    p3.loaded === 30 && p3.remaining === 0 && p3.truncated === false,
    JSON.stringify({ loaded: p3.loaded, remaining: p3.remaining, truncated: p3.truncated }));

  /* ---------- 3. summary 为命中集全量口径（不受 limit/offset 影响） ---------- */
  const big = await listInvoices(db, A, { limit: 5, offset: 25 });
  t('⑧ 末 5 条时 summary.count 仍是命中全量 30（不是 5）',
    big.summary.scope === 'hit_total' && big.summary.count === 30 && big.summary.returned === 5,
    JSON.stringify(big.summary));
  t('⑨ summary 金额口径：作废票不计 amount（28×1000=28000）',
    big.summary.amount === 28000 && big.summary.settled === 20000 && big.summary.remain === 8000,
    JSON.stringify({ amount: big.summary.amount, settled: big.summary.settled, remain: big.summary.remain }));
  t('⑩ summary 分状态张数：未核销 8 / 部分 0 / 已核销 20 / 作废 2',
    big.summary.unsettled === 8 && big.summary.partial === 0
      && big.summary.settled_cnt === 20 && big.summary.void_cnt === 2,
    JSON.stringify({ u: big.summary.unsettled, p: big.summary.partial, s: big.summary.settled_cnt, v: big.summary.void_cnt }));
  t('⑪ 与看板接口 invoiceSummary 同分母（全量口径对齐）',
    big.summary.count === (await invoiceSummary(db, A)).all.count
      && big.summary.settled_cnt === (await invoiceSummary(db, A)).settled_cnt,
    JSON.stringify({ list: big.summary.count, kb: (await invoiceSummary(db, A)).all.count }));

  /* ---------- 4. 边界：越界 offset、limit 上限 ---------- */
  const beyond = await listInvoices(db, A, { limit: 10, offset: 30 });
  t('⑫ offset 越界返回空行 / remaining=0 / truncated=false',
    beyond.rows.length === 0 && beyond.remaining === 0 && beyond.truncated === false && beyond.hit_total === 30,
    JSON.stringify({ rows: beyond.rows.length, remaining: beyond.remaining, truncated: beyond.truncated }));
  const neg = await listInvoices(db, A, { limit: 10, offset: -5 });
  t('⑬ 负 offset 收敛为 0（不抛错、不重复返回首页）',
    neg.offset === 0 && neg.rows.length === 10, `offset=${neg.offset}`);
  const cap = await listInvoices(db, A, { limit: 99999 });
  t('⑭ limit 上限收敛为 2000', cap.limit === 2000, `limit=${cap.limit}`);

  /* ---------- 5. 筛选 × offset 组合（筛选后分页仍正确） ---------- */
  const u1 = await listInvoices(db, A, { settle: 'unsettled', limit: 5, offset: 0 });
  const u2 = await listInvoices(db, A, { settle: 'unsettled', limit: 5, offset: 5 });
  t('⑮ 未核销筛选下 hit_total=8、第二页 3 条',
    u1.hit_total === 8 && u1.rows.length === 5 && u2.rows.length === 3,
    `${u1.hit_total}/${u1.rows.length}/${u2.rows.length}`);
  t('⑯ 筛选后分页不重不漏（8 条唯一）',
    new Set([...u1.rows, ...u2.rows].map((r) => r.id)).size === 8);
  t('⑰ 筛选下 summary 同步收窄（count=8、未核销金额 8000）',
    u1.summary.count === 8 && u1.summary.unsettled === 8 && u1.summary.remain === 8000,
    JSON.stringify(u1.summary));

  /* ---------- 6. 跨账套隔离 ---------- */
  const other = await listInvoices(db, B, { limit: 10 });
  t('⑱ 账套隔离：B 只见 1 张、hit_total=1、summary.count=1',
    other.rows.length === 1 && other.hit_total === 1 && other.summary.count === 1,
    JSON.stringify({ rows: other.rows.length, hit: other.hit_total }));

  /* ---------- 7. 容差单一真源 ---------- */
  t('⑲ INV_EPS 导出且为 1e-6（前后端同源常量）', INV_EPS === 1e-6);
  t('⑳ 列表回传 inv_eps 与 INV_EPS 一致', p1.inv_eps === INV_EPS);
  const det = await getInvoice(db, A, p1.rows[0].id);
  t('㉑ 详情接口回传 inv_eps（列表未加载也能拿到容差）', det.inv_eps === INV_EPS, JSON.stringify(det.inv_eps));

  console.log(`\n通过 ${pass} / 失败 ${fail}`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
