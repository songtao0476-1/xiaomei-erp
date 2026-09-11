// ============================================================================
// 富掌柜接入模块 · 数据访问层（D1）
// ----------------------------------------------------------------------------
// 约定（与 store.js 一致）：所有写操作结束调用 bumpRevision 触发多端实时同步；
// 所有查询必须带 owner=?（workspace_id 多账套隔离）。
// 在线收款成功后的账务核销复用既有 createPayment()，保证与手工登记同一口径。
// ============================================================================

import { createPayment, bumpRevision } from '../store.js';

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

/** 渠道 → 既有 payments.method 标签（保持线下统计口径可读） */
export function methodLabel(orderType) {
  const t = String(orderType || '').toUpperCase();
  if (t === 'WECHAT' || t === 'WXAPP' || t === 'WXH5' || t === 'WXXS') return '微信';
  if (t === 'ALIPAY') return '支付宝';
  if (t === 'UNIONPAY') return '银联';
  if (t === 'BESTPAY') return '翼支付';
  return '在线收款';
}

/** 元 → 分 */
export function toFen(yuan) {
  return Math.round(Number(yuan || 0) * 100);
}

// ---------------------------------------------------------------- 收款单

export async function createFpqOrder(db, owner, data) {
  const now = Date.now();
  const r = await run(db,
    `INSERT INTO fpq_orders(owner,out_order_no,order_type,pay_mode,amount,amount_fen,status,
        order_kind,order_id,party_id,note,expire_at,source,created_by,created_at,updated_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [owner, data.out_order_no, data.order_type || 'WECHAT', data.pay_mode || 'native',
      Number(data.amount || 0), toFen(data.amount), data.status || 'pending',
      data.order_kind || null, data.order_id || null, data.party_id || null,
      data.note || '', data.expire_at || null, data.source || 'web',
      data.created_by || null, now, now]);
  return { id: lid(r) };
}

export async function getFpqOrder(db, owner, id) {
  return await first(db, `SELECT * FROM fpq_orders WHERE id=? AND owner=?`, [id, owner]);
}

/** 免 owner 全局查（仅供收款账单公开页使用，返回字段经 fpqShareView 收敛） */
export async function getFpqOrderById(db, id) {
  return await first(db, `SELECT * FROM fpq_orders WHERE id=?`, [id]);
}

/**
 * 收款账单公开视图：把一条收款单收敛为客户面可见的最小字段。
 * 刻意剔除 transaction_id / fy_order_no / channel_order_id / buyer_id / party_id / payment_id
 * 等敏感或内部字段，仅保留支付二维码、金额、渠道、状态等「本就该对付款人展示」的信息。
 * @param {object|null} o
 */
export function fpqShareView(o) {
  if (!o) return null;
  return {
    id: o.id,
    out_order_no: o.out_order_no || '',
    amount: Number(o.amount || 0),
    order_type: o.order_type || 'WECHAT',
    order_kind: o.order_kind || null,     // 仅 'sale' | 'service' 字样，不暴露具体单据 id
    pay_mode: o.pay_mode || 'native',
    status: o.status || 'pending',
    trans_stat: o.trans_stat || null,
    expire_at: o.expire_at || null,
    note: o.note || '',
    created_at: o.created_at || null,
    qr_code: o.qr_code || '',
  };
}

export async function getFpqOrderByOutNo(db, outOrderNo) {
  return await first(db, `SELECT * FROM fpq_orders WHERE out_order_no=?`, [String(outOrderNo || '')]);
}

export async function updateFpqOrder(db, owner, id, patch) {
  const cols = [], args = [];
  for (const [k, v] of Object.entries(patch || {})) {
    cols.push(`${k}=?`); args.push(v);
  }
  if (!cols.length) return { ok: true };
  cols.push('updated_at=?'); args.push(Date.now());
  args.push(id, owner);
  await run(db, `UPDATE fpq_orders SET ${cols.join(',')} WHERE id=? AND owner=?`, args);
  await bumpRevision(db, owner);
  return { ok: true };
}

export async function listFpqOrders(db, owner, { status = '', pay_mode = '', from = 0, to = 0, limit = 100 } = {}) {
  let sql = `SELECT * FROM fpq_orders WHERE owner=?`;
  const args = [owner];
  if (status) { sql += ` AND status=?`; args.push(status); }
  if (pay_mode) { sql += ` AND pay_mode=?`; args.push(pay_mode); }
  if (from) { sql += ` AND created_at>=?`; args.push(from); }
  if (to) { sql += ` AND created_at<=?`; args.push(to); }
  sql += ` ORDER BY id DESC LIMIT ?`;
  args.push(Math.min(Number(limit) || 100, 500));
  return await all(db, sql, args);
}

/**
 * 标记收款单已支付并完成账务核销（幂等）
 * 核销策略：有本地单据挂账(order_kind/order_id) → 调 createPayment 累加单据 settle；
 *          无挂账对象（纯扫码收款）→ 仅落在线收款流水，不动既有表。
 * @returns {{ok:boolean, already?:boolean, skipped?:string}}
 */
export async function settleFpqOrder(db, owner, order, rsp) {
  const now = Date.now();
  const trans = {
    transaction_id: rsp && rsp.transaction_id || order.transaction_id || '',
    fy_order_no: rsp && rsp.reserved_fy_order_no || order.fy_order_no || '',
    channel_order_id: rsp && rsp.reserved_channel_order_id || order.channel_order_id || '',
    buyer_id: rsp && (rsp.buyer_id || rsp.user_id) || order.buyer_id || '',
    trans_stat: 'SUCCESS',
    txn_fin_ts: rsp && rsp.txn_fin_ts || order.txn_fin_ts || '',
  };
  const settleAmt = (rsp && (rsp.settle_order_amt || rsp.reserved_settlement_amt)) != null
    ? Number(rsp.settle_order_amt || rsp.reserved_settlement_amt) / 100
    : Number(order.amount || 0);

  if (order.status === 'paid') return { ok: true, already: true };

  let paymentId = order.payment_id || null;
  let skipped = '';
  if (order.order_kind && order.order_id) {
    const r = await createPayment(db, owner, {
      dir: 'receive',
      order_kind: order.order_kind,
      order_id: order.order_id,
      party_id: order.party_id || null,
      amount: Number(order.amount || 0),
      method: methodLabel(order.order_type),
      note: `富掌柜在线收款 ${order.out_order_no}${trans.transaction_id ? ' / ' + trans.transaction_id : ''}`,
    });
    if (r && r.ok) {
      // 回填核销流水 id（按本次写入的 note 精确匹配，避免并发下取到他人流水）
      const row = await first(db,
        `SELECT id FROM payments WHERE owner=? AND note LIKE ? ORDER BY id DESC LIMIT 1`,
        [owner, `富掌柜在线收款 ${order.out_order_no}%`]);
      if (row) paymentId = row.id;
    } else {
      skipped = (r && r.error) || 'settle_failed';
    }
  } else {
    skipped = 'no_local_order';
  }

  await run(db,
    `UPDATE fpq_orders SET status='paid',trans_stat='SUCCESS',transaction_id=?,fy_order_no=?,
        channel_order_id=?,buyer_id=?,txn_fin_ts=?,settle_amount=?,payment_id=?,paid_at=?,updated_at=?
     WHERE id=? AND owner=?`,
    [trans.transaction_id, trans.fy_order_no, trans.channel_order_id, trans.buyer_id,
      trans.txn_fin_ts, settleAmt, paymentId, now, now, order.id, owner]);
  await bumpRevision(db, owner);
  return { ok: true, payment_id: paymentId, settle_skipped: skipped };
}

// ---------------------------------------------------------------- 退款单

export async function createFpqRefund(db, owner, data) {
  const now = Date.now();
  const r = await run(db,
    `INSERT INTO fpq_refunds(owner,order_id,out_order_no,refund_order_no,amount,amount_fen,
        total_amt_fen,status,reason,operator,created_by,created_at,updated_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [owner, data.order_id, data.out_order_no, data.refund_order_no, Number(data.amount || 0),
      toFen(data.amount), data.total_amt_fen || null, data.status || 'pending',
      data.reason || '', data.operator || '', data.created_by || null, now, now]);
  return { id: lid(r) };
}

export async function getFpqRefund(db, owner, id) {
  return await first(db, `SELECT * FROM fpq_refunds WHERE id=? AND owner=?`, [id, owner]);
}

export async function updateFpqRefund(db, owner, id, patch) {
  const cols = [], args = [];
  for (const [k, v] of Object.entries(patch || {})) { cols.push(`${k}=?`); args.push(v); }
  if (!cols.length) return { ok: true };
  cols.push('updated_at=?'); args.push(Date.now());
  args.push(id, owner);
  await run(db, `UPDATE fpq_refunds SET ${cols.join(',')} WHERE id=? AND owner=?`, args);
  await bumpRevision(db, owner);
  return { ok: true };
}

export async function listFpqRefunds(db, owner, { order_id = 0, limit = 100 } = {}) {
  let sql = `SELECT * FROM fpq_refunds WHERE owner=?`;
  const args = [owner];
  if (order_id) { sql += ` AND order_id=?`; args.push(order_id); }
  sql += ` ORDER BY id DESC LIMIT ?`;
  args.push(Math.min(Number(limit) || 100, 500));
  return await all(db, sql, args);
}

/** 某在线收款单已成功退款总额（元） */
export async function refundedTotal(db, owner, orderId) {
  const row = await first(db,
    `SELECT COALESCE(SUM(amount),0) AS s FROM fpq_refunds WHERE owner=? AND order_id=? AND status='success'`,
    [owner, orderId]);
  return Number((row && row.s) || 0);
}

// ---------------------------------------------------------------- 日志

export async function addFpqLog(db, { owner = null, order_id = null, kind, payload = '', verified = null }) {
  try {
    await run(db,
      `INSERT INTO fpq_logs(owner,order_id,kind,payload,verified,created_at) VALUES(?,?,?,?,?,?)`,
      [owner, order_id, kind, String(payload || '').slice(0, 4000), verified, Date.now()]);
  } catch (e) { /* 日志失败不影响主流程 */ }
}

// ---------------------------------------------------------------- 统计

export async function fpqStats(db, owner, { from = 0 } = {}) {
  const row = await first(db,
    `SELECT
       COUNT(*) AS total,
       SUM(CASE WHEN status='paid' THEN 1 ELSE 0 END) AS paid_count,
       COALESCE(SUM(CASE WHEN status='paid' THEN settle_amount ELSE 0 END),0) AS paid_amount,
       SUM(CASE WHEN status='pending' THEN 1 ELSE 0 END) AS pending_count,
       SUM(CASE WHEN status='closed' THEN 1 ELSE 0 END) AS closed_count
     FROM fpq_orders WHERE owner=?${from ? ' AND created_at>=?' : ''}`,
    from ? [owner, from] : [owner]);
  const refund = await first(db,
    `SELECT COALESCE(SUM(amount),0) AS s FROM fpq_refunds WHERE owner=? AND status='success'`,
    [owner]);
  return {
    total: Number((row && row.total) || 0),
    paid_count: Number((row && row.paid_count) || 0),
    paid_amount: Number((row && row.paid_amount) || 0),
    pending_count: Number((row && row.pending_count) || 0),
    closed_count: Number((row && row.closed_count) || 0),
    refund_amount: Number((refund && refund.s) || 0),
  };
}
