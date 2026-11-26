// 小莓ERP系统 —— 会计凭证与总账模块（v3.25）
// 设计要点：
//  1. 三段式：accounts(科目) → vouchers(凭证) → voucher_entries(分录)。
//  2. 借贷必平：同一凭证 Σdebit === Σcredit，不平不许保存/过账（后端硬校验）。
//  3. 过账不可逆：posted 凭证禁止改删；作废走 voidVoucher 留痕。
//  4. 多账套隔离：accounts/vouchers 都带 owner，所有 SQL 必带 owner=?。
//  5. 报表口径：损益/成本类进利润表；资产/负债/权益进资产负债表。
//  6. v3.61：借贷平衡容差统一取 eps.js 的 MONEY_EPS（原先本文件内 6 处硬编码「半分钱」，
//     与前端凭证页各写一份，改一处即漂移）。
import { MONEY_EPS } from './eps.js';
import { monthOf, SITE_TZ_OFFSET_MIN } from './day.js';

async function all(db, sql, params = []) {
  return (await db.prepare(sql).bind(...params).all()).results;
}
async function first(db, sql, params = []) {
  return await db.prepare(sql).bind(...params).first();
}
async function run(db, sql, params = []) {
  return await db.prepare(sql).bind(...params).run();
}
function lid(r) {
  return (r && r.meta && (r.meta.lastRowId ?? r.meta.last_row_id)) ?? 0;
}

// ---------- 行业默认科目表（按工程机械/通用商贸设计）----------
export const DEFAULT_ACCOUNTS = [
  // 资产类
  { code: '1001', name: '库存现金',     category: 'asset',     dir: 'debit'  },
  { code: '1002', name: '银行存款',     category: 'asset',     dir: 'debit'  },
  { code: '1012', name: '其他货币资金', category: 'asset',     dir: 'debit'  },
  { code: '1122', name: '应收账款',     category: 'asset',     dir: 'debit'  },
  { code: '1123', name: '预付账款',     category: 'asset',     dir: 'debit'  },
  { code: '1221', name: '其他应收款',   category: 'asset',     dir: 'debit'  },
  { code: '1401', name: '材料采购',     category: 'asset',     dir: 'debit'  },
  { code: '1403', name: '原材料',       category: 'asset',     dir: 'debit'  },
  { code: '1405', name: '库存商品',     category: 'asset',     dir: 'debit'  },
  { code: '1408', name: '委托加工物资', category: 'asset',     dir: 'debit'  },
  { code: '1601', name: '固定资产',     category: 'asset',     dir: 'debit'  },
  { code: '1602', name: '累计折旧',     category: 'asset',     dir: 'credit' },
  { code: '1701', name: '无形资产',     category: 'asset',     dir: 'debit'  },
  // 负债类
  { code: '2001', name: '短期借款',     category: 'liability', dir: 'credit' },
  { code: '2202', name: '应付账款',     category: 'liability', dir: 'credit' },
  { code: '2203', name: '预收账款',     category: 'liability', dir: 'credit' },
  { code: '2211', name: '应付职工薪酬', category: 'liability', dir: 'credit' },
  { code: '2221', name: '应交税费',     category: 'liability', dir: 'credit' },
  { code: '2241', name: '其他应付款',   category: 'liability', dir: 'credit' },
  // 所有者权益类
  { code: '4001', name: '实收资本',     category: 'equity',    dir: 'credit' },
  { code: '4002', name: '资本公积',     category: 'equity',    dir: 'credit' },
  { code: '4103', name: '本年利润',     category: 'equity',    dir: 'credit' },
  { code: '4104', name: '利润分配',     category: 'equity',    dir: 'credit' },
  // 成本类
  { code: '5001', name: '生产成本',     category: 'cost',      dir: 'debit'  },
  { code: '5101', name: '制造费用',     category: 'cost',      dir: 'debit'  },
  { code: '5201', name: '劳务成本',     category: 'cost',      dir: 'debit'  },
  { code: '5401', name: '主营业务成本', category: 'cost',      dir: 'debit'  },
  { code: '5402', name: '其他业务成本', category: 'cost',      dir: 'debit'  },
  { code: '5403', name: '税金及附加',   category: 'cost',      dir: 'debit'  },
  // 损益类
  { code: '6001', name: '主营业务收入', category: 'profit',    dir: 'credit' },
  { code: '6051', name: '其他业务收入', category: 'profit',    dir: 'credit' },
  { code: '6301', name: '营业外收入',   category: 'profit',    dir: 'credit' },
  { code: '6401', name: '销售费用',     category: 'profit',    dir: 'debit'  },
  { code: '6402', name: '管理费用',     category: 'profit',    dir: 'debit'  },
  { code: '6403', name: '财务费用',     category: 'profit',    dir: 'debit'  },
  { code: '6601', name: '营业外支出',   category: 'profit',    dir: 'debit'  },
  { code: '6801', name: '所得税费用',   category: 'profit',    dir: 'debit'  },
];

// 常用科目编码常量（自动生成凭证时引用）
export const ACC = {
  CASH: '1001', BANK: '1002', AR: '1122', AP: '2202',
  INVENTORY: '1405', PREPAY: '1123', PRESALE: '2203',
  PAYROLL: '2211', TAX: '2221',
  REVENUE: '6001', COGS: '5401', SELL_EXP: '6401',
  ADMIN_EXP: '6402', FIN_EXP: '6403', OTHER_EXP: '6601',
};

// ---------- 科目：种子 / 列表 / 增改 ----------
/** 幂等播种默认科目：仅当该账套尚无任何科目时执行 */
export async function seedAccounts(db, owner) {
  const has = await first(db, 'SELECT COUNT(*) c FROM accounts WHERE owner=?', [owner]);
  if (has && Number(has.c) > 0) return { seeded: 0, existed: Number(has.c) };
  const now = Date.now();
  let n = 0;
  for (const a of DEFAULT_ACCOUNTS) {
    await run(db,
      'INSERT INTO accounts(owner,code,name,category,dir,parent_id,is_leaf,init_balance,remark,disabled,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
      [owner, a.code, a.name, a.category, a.dir, null, 1, 0, null, 0, now]);
    n++;
  }
  return { seeded: n, existed: 0 };
}
export async function listAccounts(db, owner, opts = {}) {
  const where = ['owner=?'];
  const ps = [owner];
  if (opts.category) { where.push('category=?'); ps.push(opts.category); }
  if (!opts.includeDisabled) { where.push('disabled=0'); }
  const rows = await all(db,
    'SELECT * FROM accounts WHERE ' + where.join(' AND ') + ' ORDER BY code', ps);
  return rows;
}
export async function createAccount(db, owner, b) {
  const code = String(b.code || '').trim();
  const name = String(b.name || '').trim();
  if (!code) return { error: 'code_required' };
  if (!name) return { error: 'name_required' };
  const dup = await first(db, 'SELECT id FROM accounts WHERE owner=? AND code=?', [owner, code]);
  if (dup) return { error: 'code_exists', id: dup.id };
  const cat = ['asset', 'liability', 'equity', 'cost', 'profit'].includes(b.category) ? b.category : 'asset';
  const dir = b.dir === 'credit' ? 'credit' : 'debit';
  const id = lid(await run(db,
    'INSERT INTO accounts(owner,code,name,category,dir,parent_id,is_leaf,init_balance,remark,disabled,created_at) VALUES(?,?,?,?,?,?,?,?,?,0,?)',
    [owner, code, name, cat, dir, b.parent_id || null, 1,
     Number(b.init_balance || 0), b.remark || null, Date.now()]));
  return { id, ok: true };
}
export async function updateAccount(db, owner, id, b) {
  const acc = await first(db, 'SELECT * FROM accounts WHERE id=? AND owner=?', [id, owner]);
  if (!acc) return { error: 'not_found' };
  const code = b.code !== undefined ? String(b.code).trim() : acc.code;
  if (code !== acc.code) {
    const dup = await first(db, 'SELECT id FROM accounts WHERE owner=? AND code=? AND id<>?', [owner, code, id]);
    if (dup) return { error: 'code_exists' };
  }
  const cat = b.category && ['asset', 'liability', 'equity', 'cost', 'profit'].includes(b.category) ? b.category : acc.category;
  const dir = b.dir === 'credit' || b.dir === 'debit' ? b.dir : acc.dir;
  await run(db,
    'UPDATE accounts SET code=?,name=?,category=?,dir=?,init_balance=?,remark=?,disabled=? WHERE id=? AND owner=?',
    [code, b.name !== undefined ? String(b.name).trim() : acc.name, cat, dir,
     b.init_balance !== undefined ? Number(b.init_balance || 0) : acc.init_balance,
     b.remark !== undefined ? b.remark : acc.remark,
     b.disabled !== undefined ? (Number(b.disabled) ? 1 : 0) : acc.disabled,
     id, owner]);
  return { ok: true };
}

// ---------- 凭证：号 / 增改 / 过账 / 作废 ----------
/**
 * 会计期间 'YYYY-MM'（v3.61：改按站点时区）。
 * 原先取本地字段，在 UTC 运行时下等于 UTC 月份 —— 北京时间每月 1 日 0:00–8:00 录的凭证
 * 会落到上一个期间，月末结账口径随之错位。
 */
function periodOf(ts) {
  return monthOf(Number(ts) || Date.now(), SITE_TZ_OFFSET_MIN);
}
async function nextVoucherCode(db, owner, period) {
  // v3.77（038）：优先按编号规则（doc_type='voucher'）生成，未配置回退 '记-YYYYMM-XXX'
  const r = await first(db, `SELECT prefix, date_format, seq_digits, include_wh FROM doc_number_rules WHERE owner=? AND doc_type='voucher'`, [owner]);
  if (r) {
    const now = Date.now();
    const fmt = r.date_format || 'YYYYMM';
    const tz = SITE_TZ_OFFSET_MIN * 60000;
    const d = new Date(now + tz);
    const y = d.getUTCFullYear(), mo = String(d.getUTCMonth() + 1).padStart(2, '0'), da = String(d.getUTCDate()).padStart(2, '0');
    let datePart = '';
    if (fmt === 'YYYYMM') datePart = period.replace('-', '');
    else if (fmt === 'YYYYMMDD') datePart = period.replace('-', '') + da;
    else if (fmt === 'YYMMDD') datePart = String(y).slice(2) + mo + da;
    const prefix = (r.prefix || '记-');
    const like = `${prefix}${datePart ? '-' + datePart : ''}-%`;
    const row = await first(db, 'SELECT COUNT(*) c FROM vouchers WHERE owner=? AND code LIKE ?', [owner, like]);
    const seq = (row ? row.c : 0) + 1;
    return `${prefix}${datePart ? '-' + datePart : ''}-${String(seq).padStart(Number(r.seq_digits) || 3, '0')}`;
  }
  const r2 = await first(db, 'SELECT COUNT(*) c FROM vouchers WHERE owner=? AND period=?', [owner, period]);
  const n = Number(r2 && r2.c ? r2.c : 0) + 1;
  return '记-' + period.replace('-', '') + '-' + String(n).padStart(3, '0');
}
/** 校验并规整分录：返回 { entries } 或 { error } */
function normEntries(entries) {
  if (!Array.isArray(entries) || !entries.length) return { error: 'no_entries' };
  const out = [];
  let sd = 0, sc = 0;
  for (const e of entries) {
    const aid = Number(e.account_id || 0);
    const d = Number(e.debit || 0), c = Number(e.credit || 0);
    if (!aid) return { error: 'account_required' };
    if (d < 0 || c < 0) return { error: 'negative_amount' };
    if (d > 0 && c > 0) return { error: 'both_sides' };
    if (d === 0 && c === 0) continue;
    sd += d; sc += c;
    out.push({ account_id: aid, summary: e.summary || null, debit: +d.toFixed(2), credit: +c.toFixed(2), party_id: e.party_id || null });
  }
  if (!out.length) return { error: 'all_zero' };
  if (Math.abs(sd - sc) > MONEY_EPS) return { error: 'not_balanced', debit: +sd.toFixed(2), credit: +sc.toFixed(2) };
  return { entries: out };
}
/** 校验分录引用的科目都属于该账套 */
async function checkAccountsOwned(db, owner, entries) {
  const ids = [...new Set(entries.map(e => e.account_id))];
  const ph = ids.map(() => '?').join(',');
  const rows = await all(db, 'SELECT id FROM accounts WHERE owner=? AND id IN (' + ph + ')', [owner, ...ids]);
  const okSet = new Set(rows.map(r => r.id));
  for (const id of ids) if (!okSet.has(id)) return { error: 'bad_account', account_id: id };
  return { ok: true };
}
export async function createVoucher(db, owner, b, user) {
  const entries = normEntries(b.entries);
  if (entries.error) return entries;
  const chk = await checkAccountsOwned(db, owner, entries.entries);
  if (chk.error) return chk;
  const vdate = Number(b.vdate || Date.now());
  const period = b.period || periodOf(vdate);
  const code = b.code || await nextVoucherCode(db, owner, period);
  const now = Date.now();
  const vid = lid(await run(db,
    "INSERT INTO vouchers(owner,code,vdate,period,summary,source,ref_kind,ref_id,attachments,status,maker_user_id,maker_name,created_at) VALUES(?,?,?,?,?,?,?,?,?,'draft',?,?,?)",
    [owner, code, vdate, period, b.summary || null,
     b.source || 'manual', b.ref_kind || null, b.ref_id || null,
     Number(b.attachments || 0), (user && user.id) || null, (user && user.name) || null, now]));
  let i = 0;
  for (const e of entries.entries) {
    await run(db,
      'INSERT INTO voucher_entries(voucher_id,account_id,summary,debit,credit,party_id,sort_no) VALUES(?,?,?,?,?,?,?)',
      [vid, e.account_id, e.summary, e.debit, e.credit, e.party_id, i++]);
  }
  return { id: vid, code, ok: true };
}
export async function updateVoucher(db, owner, id, b, user) {
  const v = await first(db, 'SELECT * FROM vouchers WHERE id=? AND owner=?', [id, owner]);
  if (!v) return { error: 'not_found' };
  if (v.status === 'posted') return { error: 'posted_locked' };
  if (v.status === 'void') return { error: 'void_locked' };
  if (b.entries) {
    const entries = normEntries(b.entries);
    if (entries.error) return entries;
    const chk = await checkAccountsOwned(db, owner, entries.entries);
    if (chk.error) return chk;
    await run(db, 'DELETE FROM voucher_entries WHERE voucher_id=?', [id]);
    let i = 0;
    for (const e of entries.entries) {
      await run(db,
        'INSERT INTO voucher_entries(voucher_id,account_id,summary,debit,credit,party_id,sort_no) VALUES(?,?,?,?,?,?,?)',
        [id, e.account_id, e.summary, e.debit, e.credit, e.party_id, i++]);
    }
  }
  const vdate = b.vdate !== undefined ? Number(b.vdate) : v.vdate;
  const period = b.period || periodOf(vdate);
  await run(db,
    'UPDATE vouchers SET vdate=?,period=?,summary=?,attachments=? WHERE id=? AND owner=?',
    [vdate, period, b.summary !== undefined ? b.summary : v.summary,
     b.attachments !== undefined ? Number(b.attachments || 0) : v.attachments, id, owner]);
  return { ok: true };
}
/** 过账：draft → posted。再次校验借贷平衡（防手工改库） */
export async function postVoucher(db, owner, id, user) {
  const v = await first(db, 'SELECT * FROM vouchers WHERE id=? AND owner=?', [id, owner]);
  if (!v) return { error: 'not_found' };
  if (v.status === 'posted') return { error: 'already_posted' };
  if (v.status === 'void') return { error: 'void_locked' };
  const s = await first(db,
    'SELECT COALESCE(SUM(debit),0) d, COALESCE(SUM(credit),0) c, COUNT(*) n FROM voucher_entries WHERE voucher_id=?', [id]);
  if (!s || Number(s.n) === 0) return { error: 'no_entries' };
  if (Math.abs(Number(s.d) - Number(s.c)) > MONEY_EPS) return { error: 'not_balanced', debit: Number(s.d), credit: Number(s.c) };
  await run(db,
    "UPDATE vouchers SET status='posted', poster_user_id=?, poster_name=?, posted_at=? WHERE id=? AND owner=?",
    [(user && user.id) || null, (user && user.name) || null, Date.now(), id, owner]);
  return { ok: true, status: 'posted' };
}
/** 作废：draft/posted → void（已过账也允许作废，但要求填理由，留痕） */
export async function voidVoucher(db, owner, id, reason, user) {
  const v = await first(db, 'SELECT * FROM vouchers WHERE id=? AND owner=?', [id, owner]);
  if (!v) return { error: 'not_found' };
  if (v.status === 'void') return { error: 'already_void' };
  const sum = reason ? (v.summary || '') + '｜作废：' + String(reason).slice(0, 120) : v.summary;
  await run(db,
    "UPDATE vouchers SET status='void', summary=?, voided_at=? WHERE id=? AND owner=?",
    [sum, Date.now(), id, owner]);
  return { ok: true, status: 'void' };
}
export async function getVoucher(db, owner, id) {
  const v = await first(db, 'SELECT * FROM vouchers WHERE id=? AND owner=?', [id, owner]);
  if (!v) return null;
  const entries = await all(db,
    'SELECT ve.*, a.code AS account_code, a.name AS account_name, a.category AS account_category FROM voucher_entries ve LEFT JOIN accounts a ON a.id=ve.account_id WHERE ve.voucher_id=? ORDER BY ve.sort_no, ve.id', [id]);
  return { ...v, entries };
}
export async function listVouchers(db, owner, opts = {}) {
  const where = ['v.owner=?'];
  const ps = [owner];
  if (opts.period) { where.push('v.period=?'); ps.push(opts.period); }
  if (opts.status) { where.push('v.status=?'); ps.push(opts.status); }
  if (opts.from) { where.push('v.vdate>=?'); ps.push(Number(opts.from)); }
  if (opts.to) { where.push('v.vdate<=?'); ps.push(Number(opts.to)); }
  if (opts.q) {
    where.push('(v.code LIKE ? OR v.summary LIKE ?)');
    const like = '%' + opts.q + '%'; ps.push(like, like);
  }
  const limit = Math.min(Number(opts.limit || 100), 500);
  const w = where.join(' AND ');
  const rows = await all(db,
    'SELECT v.*, (SELECT COALESCE(SUM(debit),0) FROM voucher_entries WHERE voucher_id=v.id) AS amount, (SELECT COUNT(*) FROM voucher_entries WHERE voucher_id=v.id) AS entry_count FROM vouchers v WHERE ' + w + ' ORDER BY v.vdate DESC, v.id DESC LIMIT ' + limit, ps);
  const tot = await first(db, 'SELECT COUNT(*) c FROM vouchers v WHERE ' + w, ps);
  return { rows, total: Number(tot && tot.c ? tot.c : 0) };
}
export async function deleteVoucher(db, owner, id) {
  const v = await first(db, 'SELECT status FROM vouchers WHERE id=? AND owner=?', [id, owner]);
  if (!v) return { error: 'not_found' };
  if (v.status === 'posted') return { error: 'posted_locked' };
  if (v.status === 'void') return { error: 'void_locked' }; // 作废凭证留痕，禁止物理删除
  await run(db, 'DELETE FROM voucher_entries WHERE voucher_id=?', [id]);
  await run(db, 'DELETE FROM vouchers WHERE id=? AND owner=?', [id, owner]);
  return { ok: true };
}

// ---------- 报表：试算平衡 / 科目余额 / 明细账 / 资产负债表 ----------
/** 科目发生额+余额汇总（内部核心）：按期间或全期 */
async function acctAgg(db, owner, opts = {}) {
  // 注意：不能用 LEFT JOIN + ON 条件过滤凭证（作废凭证的 ve 行仍会被保留并参与 SUM）。
  // 改为相关子查询 + CASE，只统计「状态=posted 且命中期间」的凭证。
  const conds = ["v.owner=?", "v.status='posted'"];
  const ps = [owner];
  if (opts.period) { conds.push('v.period=?'); ps.push(opts.period); }
  if (opts.from) { conds.push('v.vdate>=?'); ps.push(Number(opts.from)); }
  if (opts.to) { conds.push('v.vdate<=?'); ps.push(Number(opts.to)); }
  const onCond = conds.join(' AND ');
  const rows = await all(db,
    'SELECT a.id, a.code, a.name, a.category, a.dir, a.is_leaf, a.init_balance, ' +
    'COALESCE(SUM(CASE WHEN ' + onCond + ' THEN ve.debit  ELSE 0 END),0) AS period_debit, ' +
    'COALESCE(SUM(CASE WHEN ' + onCond + ' THEN ve.credit ELSE 0 END),0) AS period_credit ' +
    'FROM accounts a ' +
    'LEFT JOIN voucher_entries ve ON ve.account_id=a.id ' +
    'LEFT JOIN vouchers v ON v.id=ve.voucher_id ' +
    'WHERE a.owner=? AND a.disabled=0 GROUP BY a.id ORDER BY a.code',
    [...ps, ...ps, owner]);
  return rows.map(r => {
    const init = Number(r.init_balance || 0);
    const pd = +Number(r.period_debit).toFixed(2);
    const pc = +Number(r.period_credit).toFixed(2);
    const signed = r.dir === 'debit' ? (pd - pc) : (pc - pd);
    const balance = +(init + signed).toFixed(2);
    return {
      id: r.id, code: r.code, name: r.name, category: r.category, dir: r.dir,
      init_balance: init, period_debit: pd, period_credit: pc, balance,
      debit_balance: r.dir === 'debit' ? balance : 0,
      credit_balance: r.dir === 'debit' ? 0 : balance,
    };
  });
}
/** 试算平衡表：Σ借方余额 == Σ贷方余额（会计恒等式落地校验） */
export async function reportTrialBalance(db, owner, opts = {}) {
  const rows = await acctAgg(db, owner, opts);
  const withData = rows.filter(r => r.period_debit || r.period_credit || r.init_balance);
  let sd = 0, sc = 0;
  for (const r of withData) {
    if (r.dir === 'debit') { if (r.balance >= 0) sd += r.balance; else sc += -r.balance; }
    else { if (r.balance >= 0) sc += r.balance; else sd += -r.balance; }
  }
  sd = +sd.toFixed(2); sc = +sc.toFixed(2);
  return {
    period: opts.period || null,
    rows: withData,
    total_debit: sd, total_credit: sc,
    balanced: Math.abs(sd - sc) < MONEY_EPS,
    diff: +(sd - sc).toFixed(2),
  };
}
/** 科目余额表（含期初/本期借贷/期末） */
export async function reportAccountBalance(db, owner, opts = {}) {
  return { rows: await acctAgg(db, owner, opts), period: opts.period || null };
}
/** 明细账：某科目按凭证日期展开的借贷明细 + 逐行余额 */
export async function reportLedger(db, owner, accountId, opts = {}) {
  const acc = await first(db, 'SELECT * FROM accounts WHERE id=? AND owner=?', [accountId, owner]);
  if (!acc) return { error: 'not_found' };
  const conds = ["v.owner=?", "v.status='posted'", 've.account_id=?'];
  const ps = [owner, accountId];
  if (opts.from) { conds.push('v.vdate>=?'); ps.push(Number(opts.from)); }
  if (opts.to) { conds.push('v.vdate<=?'); ps.push(Number(opts.to)); }
  const rows = await all(db,
    'SELECT ve.id, ve.summary, ve.debit, ve.credit, ve.party_id, v.id AS voucher_id, v.code AS voucher_code, v.vdate, v.period, v.source ' +
    'FROM voucher_entries ve JOIN vouchers v ON v.id=ve.voucher_id WHERE ' + conds.join(' AND ') + ' ORDER BY v.vdate, v.id, ve.sort_no', ps);
  let bal = Number(opts.init_balance || 0);
  const list = rows.map(r => {
    const d = Number(r.debit), c = Number(r.credit);
    bal += acc.dir === 'debit' ? (d - c) : (c - d);
    return { ...r, debit: d, credit: c, balance: +bal.toFixed(2) };
  });
  const td = +list.reduce((s, r) => s + r.debit, 0).toFixed(2);
  const tc = +list.reduce((s, r) => s + r.credit, 0).toFixed(2);
  return {
    account: { id: acc.id, code: acc.code, name: acc.name, dir: acc.dir, category: acc.category },
    init_balance: Number(opts.init_balance || 0), rows: list, total_debit: td, total_credit: tc,
    end_balance: +bal.toFixed(2),
  };
}
/** 资产负债表：按科目 category 归集（简化版，含本年利润结转） */
export async function reportBalanceSheet(db, owner, opts = {}) {
  const rows = await acctAgg(db, owner, opts);
  const pick = (cat) => rows.filter(r => r.category === cat && Number(r.balance) !== 0);
  const sum = (arr) => +arr.reduce((s, r) => s + Number(r.balance || 0), 0).toFixed(2);
  const assets = pick('asset');
  const liabilities = pick('liability');
  const equity = pick('equity');
  // 本年利润 = 收入类净额 - 费用/成本类净额
  const profitRows = rows.filter(r => r.category === 'profit' || r.category === 'cost');
  let profit = 0;
  for (const r of profitRows) {
    const net = r.dir === 'credit' ? (Number(r.period_credit) - Number(r.period_debit))
                                   : (Number(r.period_debit) - Number(r.period_credit));
    profit += r.dir === 'credit' ? net : -net;
  }
  profit = +profit.toFixed(2);
  const totalAssets = sum(assets);
  const totalLiab = sum(liabilities);
  const totalEquity = +(sum(equity) + profit).toFixed(2);
  return {
    period: opts.period || null,
    assets: assets.map(r => ({ code: r.code, name: r.name, amount: +Number(r.balance).toFixed(2) })),
    liabilities: liabilities.map(r => ({ code: r.code, name: r.name, amount: +Number(r.balance).toFixed(2) })),
    equity: equity.map(r => ({ code: r.code, name: r.name, amount: +Number(r.balance).toFixed(2) })),
    current_profit: profit,
    total_assets: totalAssets,
    total_liabilities: totalLiab,
    total_equity: totalEquity,
    balanced: Math.abs(totalAssets - (totalLiab + totalEquity)) < 0.02,
    diff: +(totalAssets - (totalLiab + totalEquity)).toFixed(2),
  };
}
/** 科目编码 → id 映射（自动生凭证时按编码找科目） */
async function accMap(db, owner) {
  const rows = await all(db, 'SELECT id, code FROM accounts WHERE owner=?', [owner]);
  const m = {};
  for (const r of rows) m[r.code] = r.id;
  return m;
}
/** 业务单据 → 自动生成凭证。type: sale|purchase|receive|pay|expense */
export async function autoVoucherFromOrder(db, owner, type, refId, user) {
  await seedAccounts(db, owner); // 幂等，确保科目齐备
  const am = await accMap(db, owner);
  const need = (code) => am[code] || null;
  let entries = [], summary = '', vdate = Date.now(), refKind = type, refId2 = Number(refId) || null;
  if (type === 'sale') {
    // sales_orders 无 cost_total 列，只有 profit；成本 = total - profit（profit 由 confirmed 时结算写入）
    const o = await first(db,
      'SELECT so.*, c.name AS _cust_name FROM sales_orders so LEFT JOIN customers c ON c.id=so.customer_id WHERE so.id=? AND so.owner=?',
      [refId, owner]);
    if (!o) return { error: 'not_found' };
    const total = Number(o.total || 0);
    const profit = Number(o.profit || 0);
    const cost = +(total - profit).toFixed(2);
    summary = '销售出库 ' + (o.code || '') + ' ' + (o._cust_name || '');
    vdate = Number(o.created_at || Date.now());
    entries = [
      { account_id: need(ACC.AR), summary, debit: total, credit: 0, party_id: o.customer_id || null },
      { account_id: need(ACC.REVENUE), summary, debit: 0, credit: total, party_id: o.customer_id || null },
    ];
    if (cost > 0) {
      entries.push({ account_id: need(ACC.COGS), summary: '结转销售成本', debit: cost, credit: 0 });
      entries.push({ account_id: need(ACC.INVENTORY), summary: '结转销售成本', debit: 0, credit: cost });
    }
  } else if (type === 'purchase') {
    const o = await first(db,
      'SELECT po.*, s.name AS _sup_name FROM purchase_orders po LEFT JOIN suppliers s ON s.id=po.supplier_id WHERE po.id=? AND po.owner=?',
      [refId, owner]);
    if (!o) return { error: 'not_found' };
    const total = Number(o.total || 0);
    summary = '采购入库 ' + (o.code || '') + ' ' + (o._sup_name || '');
    vdate = Number(o.created_at || Date.now());
    entries = [
      { account_id: need(ACC.INVENTORY), summary, debit: total, credit: 0 },
      { account_id: need(ACC.AP), summary, debit: 0, credit: total, party_id: o.supplier_id || null },
    ];
  } else if (type === 'receive' || type === 'pay') {
    const p = await first(db, 'SELECT * FROM payments WHERE id=? AND owner=?', [refId, owner]);
    if (!p) return { error: 'not_found' };
    const amt = Number(p.amount || 0);
    const isRcv = p.dir === 'receive';
    summary = (isRcv ? '收到货款' : '支付货款') + ' ' + (p.note || '');
    vdate = Number(p.created_at || Date.now());
    entries = isRcv
      ? [{ account_id: need(ACC.CASH), summary, debit: amt, credit: 0 },
         { account_id: need(ACC.AR), summary, debit: 0, credit: amt, party_id: p.party_id || null }]
      : [{ account_id: need(ACC.AP), summary, debit: amt, credit: 0, party_id: p.party_id || null },
         { account_id: need(ACC.CASH), summary, debit: 0, credit: amt }];
    refKind = 'payment';
  } else if (type === 'expense') {
    const e = await first(db, 'SELECT * FROM expenses WHERE id=? AND owner=?', [refId, owner]);
    if (!e) return { error: 'not_found' };
    const amt = Number(e.amount || 0);
    summary = '费用支出 ' + (e.category || '') + ' ' + (e.note || '');
    vdate = Number(e.created_at || Date.now());
    entries = [
      { account_id: need(ACC.ADMIN_EXP), summary, debit: amt, credit: 0 },
      { account_id: need(ACC.CASH), summary, debit: 0, credit: amt },
    ];
    refKind = 'expense';
  } else {
    return { error: 'bad_type' };
  }
  if (!entries.length) return { error: 'no_entries' };
  for (const e of entries) if (!e.account_id) return { error: 'account_missing', hint: '请先到「会计→科目表」初始化科目' };
  const dup = await first(db,
    "SELECT id,code FROM vouchers WHERE owner=? AND ref_kind=? AND ref_id=? AND status<>'void'",
    [owner, refKind, refId2]);
  if (dup) return { error: 'already_exists', voucher_id: dup.id, code: dup.code };
  return await createVoucher(db, owner,
    { vdate, summary, source: refKind, ref_kind: refKind, ref_id: refId2, entries }, user);
}

/** 期末结转损益 → 本年利润（4103）。period: 'YYYY-MM'
 *  取该期间「已过账且未作废」凭证里损益类(profit)/成本类(cost)科目的净额：
 *  收入类(dir=credit) 借收入/贷本年利润；成本费用类(dir=debit) 借本年利润/贷该类科目。
 *  结转结果生成【草稿】凭证（人工核对后再过账），同期幂等只生成一张。 */
export async function closingVoucher(db, owner, period, user) {
  await seedAccounts(db, owner);
  const p = String(period || '').trim();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(p)) return { error: 'bad_period' };
  const am = await accMap(db, owner);
  const profitId = am['4103'] || null;
  if (!profitId) return { error: 'account_missing', hint: '缺少 4103 本年利润 科目' };
  const refId2 = Number(p.replace('-', ''));

  const rows = await all(db,
    `SELECT a.id, a.code, a.name, a.dir,
            COALESCE(SUM(e.debit),0) AS dr, COALESCE(SUM(e.credit),0) AS cr
       FROM voucher_entries e
       JOIN vouchers v ON v.id = e.voucher_id
       JOIN accounts a ON a.id = e.account_id
      WHERE v.owner=? AND v.period=? AND v.status='posted' AND a.category IN ('profit','cost')
      GROUP BY a.id, a.code, a.name, a.dir
      ORDER BY a.code`, [owner, p]);

  const entries = [];
  let income = 0, expense = 0;
  for (const r of rows) {
    const dr = Number(r.dr || 0), cr = Number(r.cr || 0);
    if (r.dir === 'credit') {
      const net = +(cr - dr).toFixed(2);
      if (net <= 0) continue;
      income = +(income + net).toFixed(2);
      entries.push({ account_id: r.id, summary: '结转' + r.name, debit: net, credit: 0 });
    } else {
      const net = +(dr - cr).toFixed(2);
      if (net <= 0) continue;
      expense = +(expense + net).toFixed(2);
      entries.push({ account_id: r.id, summary: '结转' + r.name, debit: 0, credit: net });
    }
  }
  if (!entries.length) return { error: 'nothing_to_close', period: p };
  const pl = +(income - expense).toFixed(2);
  if (Math.abs(pl) > MONEY_EPS) {
    if (pl > 0) entries.push({ account_id: profitId, summary: '本期利润结转', debit: 0, credit: pl });
    else entries.push({ account_id: profitId, summary: '本期亏损结转', debit: -pl, credit: 0 });
  }

  const dup = await first(db,
    "SELECT id,code FROM vouchers WHERE owner=? AND ref_kind='closing' AND ref_id=? AND status<>'void'",
    [owner, refId2]);
  if (dup) return { error: 'already_exists', voucher_id: dup.id, code: dup.code };

  const [yy, mm] = p.split('-').map(Number);
  // v3.78 时区修复：期间最后一刻按站点时区计算（原 new Date(yy,mm,1) 依赖运行时区，
  // Cloudflare UTC 下会落到上一期间，与 periodOf 的站点时区口径漂移）
  const nextMonthStart = Date.UTC(yy, mm, 1) - SITE_TZ_OFFSET_MIN * 60000;
  const vdate = nextMonthStart - 1; // 站点时区下该期间最后一刻
  const r = await createVoucher(db, owner, {
    vdate, summary: `${p} 期末结转损益`, source: 'closing',
    ref_kind: 'closing', ref_id: refId2, entries,
  }, user);
  if (r.error) return r;
  return { ...r, period: p, income, expense, profit: pl, draft: true };
}

// ==================== 期初开账（v3.30） ====================
// 设计要点：
//  1. 期初余额 = 建账时点各科目余额，落 accounts.init_balance（正数，按 dir 方向）。
//  2. 报表口径：reportTrialBalance/reportAccountBalance 已把 init_balance 计入 balance，
//     因此期初余额只写 init_balance，不再生成期初凭证，避免与凭证发生额重复计账。
//  3. 试算平衡：借方方向科目期初合计 == 贷方方向科目期初合计（会计恒等式）。
//  4. 差额一键平衡：差额计入 4001 实收资本（借贷方的净差额由资本补平/冲减）。
/** 期初开账常用科目（向导录入清单） */
export const OPENING_CORE = [
  { code: '1001', name: '库存现金',   category: 'asset',     dir: 'debit',  group: '资产' },
  { code: '1002', name: '银行存款',   category: 'asset',     dir: 'debit',  group: '资产' },
  { code: '1122', name: '应收账款',   category: 'asset',     dir: 'debit',  group: '资产' },
  { code: '1221', name: '其他应收款', category: 'asset',     dir: 'debit',  group: '资产' },
  { code: '1405', name: '库存商品',   category: 'asset',     dir: 'debit',  group: '资产' },
  { code: '1601', name: '固定资产',   category: 'asset',     dir: 'debit',  group: '资产' },
  { code: '2001', name: '短期借款',   category: 'liability', dir: 'credit', group: '负债' },
  { code: '2202', name: '应付账款',   category: 'liability', dir: 'credit', group: '负债' },
  { code: '2211', name: '应付职工薪酬', category: 'liability', dir: 'credit', group: '负债' },
  { code: '2221', name: '应交税费',   category: 'liability', dir: 'credit', group: '负债' },
  { code: '4001', name: '实收资本',   category: 'equity',    dir: 'credit', group: '权益' },
  { code: '4104', name: '利润分配',   category: 'equity',    dir: 'credit', group: '权益' },
];
/** 期初余额批量录入：balances=[{code,balance}]，按科目编码写 init_balance（覆盖语义） */
export async function saveOpeningBalances(db, owner, balances = []) {
  let saved = 0; const skipped = [];
  for (const b of (Array.isArray(balances) ? balances : [])) {
    const code = String((b && (b.code || b.account_code)) || '').trim();
    if (!code) continue;
    const amt = +(Number((b.balance !== undefined ? b.balance : b.amount) || 0)).toFixed(2);
    const acc = await first(db, 'SELECT id FROM accounts WHERE owner=? AND code=? LIMIT 1', [owner, code]);
    if (!acc) { skipped.push(code); continue; }
    await run(db, 'UPDATE accounts SET init_balance=? WHERE id=? AND owner=?', [amt, acc.id, owner]);
    saved++;
  }
  return { ok: true, saved, skipped };
}
/** 期初余额单科目读取 */
export async function getOpeningBalance(db, owner, code) {
  const r = await first(db, 'SELECT init_balance FROM accounts WHERE owner=? AND code=? LIMIT 1', [owner, String(code)]);
  return Number(r?.init_balance || 0);
}
/** 期初试算平衡（仅 init_balance 口径）：借方向合计 == 贷方向合计 */
export async function openingCheck(db, owner) {
  const rows = await all(db,
    'SELECT code, name, category, dir, init_balance FROM accounts WHERE owner=? AND disabled=0 ORDER BY code',
    [owner]);
  let dt = 0, ct = 0; const items = [];
  for (const r of rows) {
    const v = +(Number(r.init_balance || 0)).toFixed(2);
    if (!v) continue;
    if (r.dir === 'debit') dt += v; else ct += v;
    items.push({ code: r.code, name: r.name, category: r.category, dir: r.dir, balance: v });
  }
  dt = +dt.toFixed(2); ct = +ct.toFixed(2);
  const diff = +(dt - ct).toFixed(2);
  return {
    rows: items, debit_total: dt, credit_total: ct,
    balanced: Math.abs(diff) < MONEY_EPS, diff,
    asset_total: +items.filter(i => i.category === 'asset').reduce((s, i) => s + i.balance, 0).toFixed(2),
    liability_total: +items.filter(i => i.category === 'liability').reduce((s, i) => s + i.balance, 0).toFixed(2),
    equity_total: +items.filter(i => i.category === 'equity').reduce((s, i) => s + i.balance, 0).toFixed(2),
  };
}
/** 一键平衡：把差额计入 4001 实收资本（借贷净差额由资本补平/冲减），返回平衡后的检查结果 */
export async function autoBalanceOpening(db, owner) {
  const chk = await openingCheck(db, owner);
  if (chk.balanced) return chk;
  const acc = await first(db, "SELECT id, init_balance FROM accounts WHERE owner=? AND code='4001' LIMIT 1", [owner]);
  if (!acc) return { ...chk, error: 'no_capital_account' };
  const next = +(Number(acc.init_balance || 0) + chk.diff).toFixed(2);
  await run(db, 'UPDATE accounts SET init_balance=? WHERE id=? AND owner=?', [next, acc.id, owner]);
  return { ...(await openingCheck(db, owner)), adjusted: true, capital: next };
}
