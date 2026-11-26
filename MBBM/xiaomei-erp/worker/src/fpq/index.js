// ============================================================================
// 富掌柜接入模块 · HTTP 路由与业务编排
// ----------------------------------------------------------------------------
// 挂载方式（worker/src/index.js）：
//   1) 免鉴权区：POST /api/fpq/notify  → handleFpqNotify(request, env)
//   2) 鉴权区  ：其余 /api/fpq/*      → handleFpqRoutes({...})，未命中返回 null
// 设计原则：对既有逻辑零侵入——在线收款是「独立模块 + 独立表」，只有支付成功后的
//          账务核销复用既有 createPayment()（订单 settle 口径与手工登记完全一致）。
// 凭据：全部由环境变量注入（见 fpq/config.js），代码内不出现任何密钥。
// ============================================================================

import { json, fail } from '../util.js';
// v3.61：退款/超额收款的容差统一取 eps.js 的 MONEY_EPS（原先本文件 4 处硬编码 0.005）
import { MONEY_EPS } from '../eps.js';
import { FPQ_PATHS, fpqConfig, fpqEnabled, fpqMissing, fpqPrivateKey, fpqPublicKey } from './config.js';
import { fpqRequest, isSuccess, decodeBody } from './client.js';
import { parseXml } from './xml.js';
import { percentDecodeGbk } from './gbk.js';
import { verifyParams, verifyVariants } from './sign.js';
import {
  createFpqOrder, getFpqOrder, getFpqOrderByOutNo, updateFpqOrder, listFpqOrders,
  settleFpqOrder, createFpqRefund, getFpqRefund, updateFpqRefund, listFpqRefunds,
  refundedTotal, addFpqLog, fpqStats, toFen, methodLabel,
} from './store.js';

const OK_TYPES = ['WECHAT', 'ALIPAY', 'UNIONPAY', 'BESTPAY'];

// ---------------------------------------------------------------- 小工具

async function readJson(req) {
  try { return await req.json(); } catch (e) { return {}; }
}

function clientIp(req) {
  return req.headers.get('cf-connecting-ip')
    || (req.headers.get('x-forwarded-for') || '').split(',')[0].trim()
    || '127.0.0.1';
}

/** 北京时间 yyyyMMddHHmmss（富友 txn_begin_ts 格式） */
function bjTs(d = new Date()) {
  const t = new Date(d.getTime() + 8 * 3600000).toISOString();
  return t.replace(/[-:T]/g, '').slice(0, 14);
}

function randDigits(n) {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  let s = '';
  for (const x of b) s += String(x % 10);
  return s;
}

/** 商户订单号：XM + 账套 + 时间戳 + 随机（长度 ≤30，富友要求 5-30 位字母数字） */
export function genOutOrderNo(wsid) {
  return `XM${wsid}${bjTs()}${randDigits(4)}`.slice(0, 30);
}

/** 退款/撤销单号：带原单前缀（富友要求），长度 ≤30 */
function childNo(outOrderNo, tag, seq) {
  return `${String(outOrderNo).slice(0, 26)}_${tag}${seq}`.slice(0, 30);
}

/** 本地单据校验（在线收款可挂账到销售单 / 售后工单） */
async function checkLocalOrder(db, owner, kind, id) {
  const tbl = kind === 'sale' ? 'sales_orders' : (kind === 'service' ? 'service_orders' : '');
  if (!tbl) return { error: 'bad_order_kind' };
  const row = await db.prepare(
    `SELECT id, code, total, settle, status, customer_id FROM ${tbl} WHERE id=? AND owner=?`
  ).bind(id, owner).first();
  if (!row) return { error: 'not_found' };
  const due = Math.max(0, +(Number(row.total || 0) - Number(row.settle || 0)).toFixed(2));
  return { row, due };
}

/** 富友返回码 → 中文提示 */
function rspMsg(rsp, fallback = '网关调用失败') {
  const code = String((rsp && rsp.result_code) || '');
  if (code === '000000') return '成功';
  return (rsp && rsp.result_msg) || fallback;
}

function broadcast(env, owner, table) {
  try {
    const id = env.REALTIME.idFromName(String(owner));
    const hub = env.REALTIME.get(id);
    hub.fetch(new Request('https://do/broadcast', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-owner': String(owner) },
      body: JSON.stringify({ type: 'update', table, ts: Date.now() }),
    })).catch(() => {});
  } catch (e) { /* 广播失败不影响主流程 */ }
}

// ---------------------------------------------------------------- 异步通知（免鉴权）

/** 通知账单一致性校验（仅对成功通知生效）：返回不一致原因，null 表示一致 */
function billMismatch(cfg, order, p) {
  if (String(p.result_code || '') !== '000000') return null;
  if (p.mchnt_cd && cfg.mchnt_cd && String(p.mchnt_cd) !== String(cfg.mchnt_cd)) {
    return 'mchnt_cd 与本地配置不一致（报文 ' + String(p.mchnt_cd) + ' / 本地 ' + cfg.mchnt_cd + '）';
  }
  const amt = p.order_amt;
  if (amt !== undefined && amt !== null && String(amt) !== '' && Number(amt) !== Number(order.amount_fen)) {
    return 'order_amt 与本地应收金额不一致（报文 ' + String(amt) + ' 分 / 本地 ' + order.amount_fen + ' 分）';
  }
  return null;
}

/**
 * 富友支付结果异步通知处理（3.5）
 * 应答约定：处理成功往响应流写数字 "1"，否则富友按 30s 间隔重推 5-6 次。
 * 处理顺序：解码解析 → 关联本地单 → 验签 → 账单一致性 → 核销。
 * 安全约定：验签不通过绝不应答 "1"；商户号/金额与本地不一致时不核销，留痕后交人工核对。
 */
export async function handleFpqNotify(request, env) {
  const db = env.DB;
  const cfg = fpqConfig(env);
  const contentType = request.headers.get('content-type') || '';
  const plain = (text, status = 200) => new Response(text, {
    status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  });

  // 按报文声明的 charset 解码（富友通知为 GBK）：此前无条件按 UTF-8 读取，
  // 通知中出现中文（如 goods_des/store_name）时会产生替换字符，导致验签必然失败。
  let raw = '';
  let enc = '';
  try {
    const dec = decodeBody(new Uint8Array(await request.arrayBuffer()), contentType);
    raw = dec.text;
    enc = dec.encoding;
  } catch (e) { raw = ''; enc = ''; }
  if (!raw.trim()) return plain('1'); // 空报文直接应答，避免无意义重推

  let xmlStr = '';
  const m = raw.match(/(?:^|[&\s])req=([\s\S]*)$/i);
  xmlStr = m ? percentDecodeGbk(m[1]) : raw;
  const p = parseXml(xmlStr);

  const order = p.mchnt_order_no ? await getFpqOrderByOutNo(db, p.mchnt_order_no) : null;
  const pub = fpqPublicKey(env).key;
  const verified = pub ? verifyParams(p, pub) : false;
  await addFpqLog(db, {
    owner: order ? order.owner : null, order_id: order ? order.id : null,
    kind: 'notify', payload: xmlStr, verified: verified ? 1 : 0,
  });
  if (!verified) {
    // 验签失败留一条独立诊断：解码方式 + 命中的签名口径变体，沙箱首轮据此反推富友真实口径
    await addFpqLog(db, {
      owner: order ? order.owner : null, order_id: order ? order.id : null,
      kind: 'sign_diag',
      payload: JSON.stringify({
        stage: 'notify', encoding: enc, charset: contentType,
        has_sign: !!p.sign, variants: pub ? verifyVariants(p, pub) : [],
        mchnt_cd: p.mchnt_cd || '', result_code: p.result_code || '',
      }).slice(0, 2000),
      verified: 0,
    });
  }

  if (!order) return plain('1');          // 无法关联本地单（非本系统/重复推送）→ 应答止损
  if (!verified) return plain('0');       // 验签失败 → 让富友重推，同时留痕待排查

  const bad = billMismatch(cfg, order, p);
  if (bad) {
    // 验签已通过但账单对不上：不核销、留痕，应答 "1" 止损（避免与「验签失败」混淆）
    await addFpqLog(db, {
      owner: order.owner, order_id: order.id, kind: 'notify_mismatch',
      payload: JSON.stringify({ reason: bad, order_amt: p.order_amt || '', local_fen: order.amount_fen, trans_stat: p.trans_stat || '' }).slice(0, 2000),
      verified: 1,
    });
    return plain('1');
  }

  if (String(p.result_code) === '000000') {
    const r = await settleFpqOrder(db, order.owner, order, p);
    broadcast(env, order.owner, 'fpq-orders');
    broadcast(env, order.owner, 'payments');
    await addFpqLog(db, { owner: order.owner, order_id: order.id, kind: 'settle', payload: JSON.stringify(r), verified: 1 });
  } else {
    await updateFpqOrder(db, order.owner, order.id, { trans_stat: 'FAIL', updated_at: Date.now() });
  }
  return plain('1');
}

// ---------------------------------------------------------------- 业务路由（鉴权后）

/**
 * /api/fpq/* 路由处理
 * @returns {Promise<Response|null>} null 表示未命中，交回主路由继续
 */
export async function handleFpqRoutes({ request, env, db, url, p, method, wsid, uid, may }) {
  if (!p.startsWith('/api/fpq/')) return null;
  const cfg = fpqConfig(env);
  const keysReady = () => {
    const priv = fpqPrivateKey(env).key;
    const pub = fpqPublicKey(env).key;
    return priv && pub ? { priv, pub } : null;
  };
  const guardReady = () => {
    if (!fpqEnabled(env)) return fail('在线收款未开启（请配置 FPQ_ENABLED=1）', 503);
    const miss = fpqMissing(cfg);
    if (miss.length) return fail('在线收款凭据未配置完整：缺少 ' + miss.join('、'), 503);
    const keys = keysReady();
    if (!keys) return fail('在线收款密钥解析失败，请检查 FPQ_PRIVATE_KEY / FPQ_PUBLIC_KEY', 503);
    if (!cfg.notifyUrl) return fail('缺少异步通知地址 FPQ_NOTIFY_URL', 503);
    return null;
  };
  const need = async (action) => !(await may('finance', action));

  // ---- 配置状态（始终可访问，供前端判断是否展示收款入口）----
  if (p === '/api/fpq/config' && method === 'GET') {
    return json({
      enabled: fpqEnabled(env),
      ready: guardReady() === null,
      missing: fpqMissing(cfg),
      notify_url: cfg.notifyUrl ? cfg.notifyUrl.replace(/(\/\/[^/]+).*/, '$1/api/fpq/notify') : '',
      gateway: cfg.gateway,
      mchnt_cd: cfg.mchnt_cd ? cfg.mchnt_cd.slice(0, 4) + '****' : '',
      ins_cd: cfg.ins_cd ? cfg.ins_cd.slice(0, 4) + '****' : '',
      order_types: OK_TYPES,
    });
  }

  // ---- 统计 ----
  if (p === '/api/fpq/stats' && method === 'GET') {
    return json(await fpqStats(db, wsid, {}));
  }

  // ---- 在线收款单列表 / 详情 ----
  if (p === '/api/fpq/orders' && method === 'GET') {
    const q = url.searchParams;
    const rows = await listFpqOrders(db, wsid, {
      status: q.get('status') || '', pay_mode: q.get('pay_mode') || '',
      from: +(q.get('from') || 0), to: +(q.get('to') || 0),
      limit: +(q.get('limit') || 100),
    });
    return json({ rows: rows.map(o => ({ ...o, method_label: methodLabel(o.order_type) })) });
  }

  {
    const m = p.match(/^\/api\/fpq\/orders\/(\d+)$/);
    if (m && method === 'GET') {
      const o = await getFpqOrder(db, wsid, +m[1]);
      if (!o) return fail('not_found', 404);
      return json({ order: o, refunds: await listFpqRefunds(db, wsid, { order_id: o.id }) });
    }
  }

  // ---- 主扫统一下单：生成收款二维码（3.2）----
  if (p === '/api/fpq/native' && method === 'POST') {
    if (await need('create')) return fail('no_permission', 403);
    const g = guardReady(); if (g) return g;
    const b = await readJson(request);
    const amount = Number(b.amount);
    if (!(amount > 0)) return fail('金额必须大于 0');
    const orderType = OK_TYPES.includes(String(b.order_type || '').toUpperCase()) ? String(b.order_type).toUpperCase() : 'WECHAT';

    // 可选：挂账到本地销售单/工单（校验未结金额）
    let orderKind = null, orderId = null, partyId = b.party_id ? +b.party_id : null;
    if (b.order_id) {
      orderKind = b.order_kind === 'service' ? 'service' : 'sale';
      const ck = await checkLocalOrder(db, wsid, orderKind, +b.order_id);
      if (ck.error) return fail(ck.error === 'not_found' ? '本地单据不存在' : '单据类型无效', 400);
      orderId = +b.order_id;
      if (ck.due + MONEY_EPS < amount) return fail(`收款金额超过该单据未结余额 ${ck.due}`, 400);
      if (!partyId) partyId = ck.row.customer_id || null;
    }

    const expireMin = Math.min(Math.max(+(b.expire_minute || 120), 1), 1440);
    const outOrderNo = genOutOrderNo(wsid);
    const rsp = await fpqRequest(cfg, FPQ_PATHS.preCreate, {
      order_type: orderType,
      goods_des: String(b.goods_des || '小莓ERP收款').slice(0, 128),
      mchnt_order_no: outOrderNo,
      order_amt: String(toFen(amount)),
      term_ip: clientIp(request),
      txn_begin_ts: bjTs(),
      notify_url: cfg.notifyUrl,
      reserved_expire_minute: String(expireMin),
    }, keysReady());

    await addFpqLog(db, { owner: wsid, order_id: null, kind: 'response', payload: JSON.stringify(rsp).slice(0, 2000), verified: rsp._verified ? 1 : 0 });

    if (!isSuccess(rsp)) {
      return json({ error: 'gateway_error', result_code: rsp.result_code, msg: rspMsg(rsp), raw: rsp._raw || '' }, 400);
    }
    const r = await createFpqOrder(db, wsid, {
      out_order_no: outOrderNo, order_type: orderType, pay_mode: 'native',
      amount, order_kind: orderKind, order_id: orderId, party_id: partyId,
      note: b.note || '', expire_at: Date.now() + expireMin * 60000,
      source: b.source || 'web', created_by: uid,
    });
    await updateFpqOrder(db, wsid, r.id, {
      qr_code: rsp.qr_code || '', session_id: rsp.session_id || '',
      fy_order_no: rsp.reserved_fy_order_no || '', channel_order_id: rsp.reserved_channel_order_id || '',
      trans_stat: 'NOTPAY',
    });
    broadcast(env, wsid, 'fpq-orders');
    return json({
      ok: true, id: r.id, out_order_no: outOrderNo, order_type: orderType,
      amount, amount_fen: toFen(amount), qr_code: rsp.qr_code || '', session_id: rsp.session_id || '',
      expire_at: Date.now() + expireMin * 60000, verified: !!rsp._verified,
    });
  }

  // ---- 被扫条码支付（3.1）：收银员扫用户付款码 ----
  if (p === '/api/fpq/barcode' && method === 'POST') {
    if (await need('create')) return fail('no_permission', 403);
    const g = guardReady(); if (g) return g;
    const b = await readJson(request);
    const authCode = String(b.auth_code || '').trim();
    if (!authCode) return fail('请提供用户付款码 auth_code');
    const amount = Number(b.amount);
    if (!(amount > 0)) return fail('金额必须大于 0');
    const orderType = OK_TYPES.includes(String(b.order_type || '').toUpperCase()) ? String(b.order_type).toUpperCase() : 'WECHAT';

    let orderKind = null, orderId = null, partyId = b.party_id ? +b.party_id : null;
    if (b.order_id) {
      orderKind = b.order_kind === 'service' ? 'service' : 'sale';
      const ck = await checkLocalOrder(db, wsid, orderKind, +b.order_id);
      if (ck.error) return fail(ck.error === 'not_found' ? '本地单据不存在' : '单据类型无效', 400);
      orderId = +b.order_id;
      if (ck.due + MONEY_EPS < amount) return fail(`收款金额超过该单据未结余额 ${ck.due}`, 400);
      if (!partyId) partyId = ck.row.customer_id || null;
    }

    const outOrderNo = genOutOrderNo(wsid);
    const rsp = await fpqRequest(cfg, FPQ_PATHS.micropay, {
      order_type: orderType,
      goods_des: String(b.goods_des || '小莓ERP收款').slice(0, 128),
      mchnt_order_no: outOrderNo,
      order_amt: String(toFen(amount)),
      term_ip: clientIp(request),
      txn_begin_ts: bjTs(),
      auth_code: authCode,
      sence: String(b.sence || '1'),
    }, keysReady());
    await addFpqLog(db, { owner: wsid, order_id: null, kind: 'response', payload: JSON.stringify(rsp).slice(0, 2000), verified: rsp._verified ? 1 : 0 });

    const code = String(rsp.result_code || '');
    const paidNow = code === '000000';
    const waiting = code === '030010'; // 等待用户支付中（非失败）
    const r = await createFpqOrder(db, wsid, {
      out_order_no: outOrderNo, order_type: orderType, pay_mode: 'barcode',
      amount, order_kind: orderKind, order_id: orderId, party_id: partyId,
      note: b.note || '', status: paidNow ? 'paid' : (waiting ? 'pending' : 'failed'),
      source: b.source || 'web', created_by: uid,
    });
    await updateFpqOrder(db, wsid, r.id, {
      trans_stat: paidNow ? 'SUCCESS' : (waiting ? 'USERPAYING' : 'PAYERROR'),
      fy_order_no: rsp.reserved_fy_order_no || '', channel_order_id: rsp.reserved_channel_order_id || '',
      transaction_id: rsp.transaction_id || '', buyer_id: rsp.buyer_id || '',
    });

    if (paidNow) {
      const order = await getFpqOrder(db, wsid, r.id);
      await settleFpqOrder(db, wsid, order, rsp);
    }
    broadcast(env, wsid, 'fpq-orders');
    if (paidNow) broadcast(env, wsid, 'payments');

    if (!paidNow && !waiting) {
      return json({ error: 'gateway_error', result_code: code, msg: rspMsg(rsp, '条码支付失败'), id: r.id, out_order_no: outOrderNo }, 400);
    }
    return json({
      ok: true, id: r.id, out_order_no: outOrderNo, status: paidNow ? 'paid' : 'pending',
      paid: paidNow, waiting, result_code: code, msg: rspMsg(rsp, waiting ? '等待用户支付，请稍后查询确认' : '成功'),
      total_amount: rsp.total_amount || '', transaction_id: rsp.transaction_id || '', verified: !!rsp._verified,
    });
  }

  // ---- 订单查询（3.4，仅前 3 日；交易结果以查询为准）----
  {
    const m = p.match(/^\/api\/fpq\/orders\/(\d+)\/query$/);
    if (m && method === 'POST') {
      const g = guardReady(); if (g) return g;
      const o = await getFpqOrder(db, wsid, +m[1]);
      if (!o) return fail('not_found', 404);
      const rsp = await fpqRequest(cfg, FPQ_PATHS.commonQuery, {
        order_type: o.order_type, mchnt_order_no: o.out_order_no,
      }, keysReady());
      await addFpqLog(db, { owner: wsid, order_id: o.id, kind: 'response', payload: JSON.stringify(rsp).slice(0, 2000), verified: rsp._verified ? 1 : 0 });
      if (!isSuccess(rsp) && !rsp.trans_stat) {
        return json({ error: 'gateway_error', result_code: rsp.result_code, msg: rspMsg(rsp, '查询失败'), order: o }, 400);
      }
      const st = String(rsp.trans_stat || '');
      let order = o;
      if (st === 'SUCCESS' && o.status !== 'paid') {
        await settleFpqOrder(db, wsid, o, rsp);
        broadcast(env, wsid, 'payments');
        order = await getFpqOrder(db, wsid, o.id);
      } else {
        await updateFpqOrder(db, wsid, o.id, {
          trans_stat: st || o.trans_stat,
          status: st === 'CLOSED' ? 'closed' : (st === 'REVOKED' ? 'closed' : o.status),
          last_query_at: Date.now(),
        });
        order = await getFpqOrder(db, wsid, o.id);
      }
      broadcast(env, wsid, 'fpq-orders');
      return json({ ok: true, order, trans_stat: st, verified: !!rsp._verified });
    }
  }

  // ---- 关闭订单（3.7，仅未支付单）----
  {
    const m = p.match(/^\/api\/fpq\/orders\/(\d+)\/close$/);
    if (m && method === 'POST') {
      if (await need('edit')) return fail('no_permission', 403);
      const g = guardReady(); if (g) return g;
      const o = await getFpqOrder(db, wsid, +m[1]);
      if (!o) return fail('not_found', 404);
      if (o.status === 'paid') return fail('该收款单已支付，不能关闭（如需退回请使用退款）', 400);
      const rsp = await fpqRequest(cfg, FPQ_PATHS.closeorder, {
        order_type: o.order_type, mchnt_order_no: o.out_order_no,
      }, keysReady());
      await addFpqLog(db, { owner: wsid, order_id: o.id, kind: 'response', payload: JSON.stringify(rsp).slice(0, 2000), verified: rsp._verified ? 1 : 0 });
      if (!isSuccess(rsp)) return json({ error: 'gateway_error', result_code: rsp.result_code, msg: rspMsg(rsp, '关单失败') }, 400);
      await updateFpqOrder(db, wsid, o.id, { status: 'closed', trans_stat: 'CLOSED' });
      broadcast(env, wsid, 'fpq-orders');
      return json({ ok: true, order: await getFpqOrder(db, wsid, o.id) });
    }
  }

  // ---- 退款（3.6，支持多次部分退款）----
  {
    const m = p.match(/^\/api\/fpq\/orders\/(\d+)\/refund$/);
    if (m && method === 'POST') {
      if (await need('create')) return fail('no_permission', 403);
      const g = guardReady(); if (g) return g;
      const o = await getFpqOrder(db, wsid, +m[1]);
      if (!o) return fail('not_found', 404);
      if (o.status !== 'paid' && o.status !== 'partial_refunded') return fail('该收款单未支付，不能退款', 400);
      const b = await readJson(request);
      const done = await refundedTotal(db, wsid, o.id);
      const left = +(Number(o.amount) - done).toFixed(2);
      const amount = b.amount === undefined || b.amount === '' ? left : Number(b.amount);
      if (!(amount > 0)) return fail('退款金额必须大于 0');
      if (amount > left + MONEY_EPS) return fail(`退款金额超过可退余额 ${left}`, 400);

      const seq = (await listFpqRefunds(db, wsid, { order_id: o.id, limit: 500 })).length + 1;
      const refundNo = childNo(o.out_order_no, 'R', seq);
      const rsp = await fpqRequest(cfg, FPQ_PATHS.commonRefund, {
        order_type: o.order_type,
        mchnt_order_no: o.out_order_no,
        refund_order_no: refundNo,
        total_amt: String(o.amount_fen),
        refund_amt: String(toFen(amount)),
        operator_id: String(uid || ''),
        reserved_refund_desc: String(b.reason || '小莓ERP退款').slice(0, 128),
      }, keysReady());
      await addFpqLog(db, { owner: wsid, order_id: o.id, kind: 'response', payload: JSON.stringify(rsp).slice(0, 2000), verified: rsp._verified ? 1 : 0 });

      const okRefund = isSuccess(rsp);
      const fr = await createFpqRefund(db, wsid, {
        order_id: o.id, out_order_no: o.out_order_no, refund_order_no: refundNo,
        amount, total_amt_fen: o.amount_fen, status: okRefund ? 'success' : 'failed',
        reason: b.reason || '', operator: String(uid || ''), created_by: uid,
      });
      await updateFpqRefund(db, wsid, fr.id, {
        fy_refund_id: rsp.refund_id || rsp.reserved_refund_id || '',
        transaction_id: rsp.transaction_id || '', trans_stat: rsp.trans_stat || '',
      });
      if (!okRefund) {
        return json({ error: 'gateway_error', result_code: rsp.result_code, msg: rspMsg(rsp, '退款失败'), refund_id: fr.id }, 400);
      }
      const newLeft = +(left - amount).toFixed(2);
      await updateFpqOrder(db, wsid, o.id, {
        status: newLeft <= MONEY_EPS ? 'refunded' : 'partial_refunded', trans_stat: 'REFUND',
      });
      broadcast(env, wsid, 'fpq-orders');
      broadcast(env, wsid, 'payments');
      return json({ ok: true, refund_id: fr.id, refund_order_no: refundNo, amount, left: newLeft, verified: !!rsp._verified });
    }
  }

  // ---- 撤销（3.8，仅被扫 + 仅当日）----
  {
    const m = p.match(/^\/api\/fpq\/orders\/(\d+)\/cancel$/);
    if (m && method === 'POST') {
      if (await need('delete')) return fail('no_permission', 403);
      const g = guardReady(); if (g) return g;
      const o = await getFpqOrder(db, wsid, +m[1]);
      if (!o) return fail('not_found', 404);
      if (o.pay_mode !== 'barcode') return fail('撤销仅支持被扫（条码支付）交易，主扫订单请使用退款', 400);
      const rsp = await fpqRequest(cfg, FPQ_PATHS.cancelorder, {
        order_type: o.order_type, mchnt_order_no: o.out_order_no,
        cancel_order_no: childNo(o.out_order_no, 'C', 1), operator_id: String(uid || ''),
      }, keysReady());
      await addFpqLog(db, { owner: wsid, order_id: o.id, kind: 'response', payload: JSON.stringify(rsp).slice(0, 2000), verified: rsp._verified ? 1 : 0 });
      if (!isSuccess(rsp)) return json({ error: 'gateway_error', result_code: rsp.result_code, msg: rspMsg(rsp, '撤销失败') }, 400);
      if (String(rsp.recall || '').toUpperCase() === 'Y') {
        return json({ error: 'need_recall', msg: '撤销需重新调用（recall=Y），请再次点击撤销', order: o }, 409);
      }
      await updateFpqOrder(db, wsid, o.id, { status: 'closed', trans_stat: 'REVOKED' });
      broadcast(env, wsid, 'fpq-orders');
      return json({ ok: true, order: await getFpqOrder(db, wsid, o.id) });
    }
  }

  // ---- 退款查询（3.9）----
  {
    const m = p.match(/^\/api\/fpq\/refunds\/(\d+)\/query$/);
    if (m && method === 'POST') {
      const g = guardReady(); if (g) return g;
      const fr = await getFpqRefund(db, wsid, +m[1]);
      if (!fr) return fail('not_found', 404);
      const rsp = await fpqRequest(cfg, FPQ_PATHS.refundQuery, {
        refund_order_no: fr.refund_order_no,
      }, keysReady());
      const st = String(rsp.trans_stat || '');
      await updateFpqRefund(db, wsid, fr.id, { trans_stat: st, status: st === 'SUCCESS' ? 'success' : (st === 'PAYERROR' ? 'failed' : fr.status) });
      return json({ ok: true, trans_stat: st, refund: await getFpqRefund(db, wsid, fr.id) });
    }
  }

  return null;
}
