// ============================================================================
// 小莓ERP · v3.42「AI 一句话开单」(aiorder.js)
// 定位：补齐 AI 全链路闭环最后一环 —— 问经营(ai.js ask) → 销售预测 → 智能补货 → 开单(本模块)
// 分层：
//   ① 解析层 parseOrderText / cnNum —— 纯函数，零 IO，可脱离网络与 DB 单测
//   ② 匹配层 matchEntities      —— 把自然语言实体与 D1 里真实的客户/供应商/商品/仓库对齐
//   ③ 落库层 buildDraft/commit  —— 复用成熟写路径 createSale / createPurchase，不另起一套写库逻辑
// 设计取舍：规则解析先行（快、免费、离线可用），仅当规则完全解不出明细时才调用 Workers AI 兜底，
//          避免每句话都烧一次模型推理；AI 失败时静默回落规则结果，绝不因模型不可用而阻断开单。
// ============================================================================
import {
  listProducts, listParties, listWarehouses, customerEffectivePriceMap,
  createSale, createPurchase, getProduct,
  loadAliases, normAlias, setAlias, createProduct, createParty,
} from './store.js';

/* ============================ 基础 helper ============================ */
const all = async (db, sql, params = []) => { const r = await db.prepare(sql).bind(...params).all(); return r.results || []; };
const first = async (db, sql, params = []) => { const r = await db.prepare(sql).bind(...params).first(); return r || null; };

/* ============================ ① 解析层（纯函数） ============================ */
const CN_DIGITS = { 零:0, 〇:0, 一:1, 壹:1, 二:2, 两:2, 贰:2, 三:3, 叁:3, 四:4, 肆:4, 五:5, 伍:5, 六:6, 陆:6, 七:7, 柒:7, 八:8, 捌:8, 九:9, 玖:9 };
const CN_UNITS = { 十:10, 百:100, 千:1000 };

/** 中文数字 → 阿拉伯数字。支持「两/十五/二十/一百二」等写法；无法识别返回 null。 */
export function cnNum(input) {
  if (input == null) return null;
  const s = String(input).trim();
  if (!s) return null;
  if (/^\d+(?:\.\d+)?$/.test(s)) return Number(s);
  if (/^[零〇一壹二两贰三叁四肆五伍六陆七柒八捌九玖十百千]+$/.test(s)) {
    let section = 0, num = 0;
    for (const ch of s) {
      if (ch in CN_DIGITS) num = CN_DIGITS[ch];
      else if (ch in CN_UNITS) { section += (num || 1) * CN_UNITS[ch]; num = 0; }
    }
    return section + num;
  }
  return null;
}

/** 文本规范化：全角数字转半角、压缩空白。 */
function normalize(text) {
  return String(text || '')
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/[ \t\u3000]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

const UNIT_ALT = '公斤|千克|吨|个|件|台|套|箱|包|桶|只|支|瓶|片|组|对|根|条|卷|块|把|副|米|斤|张|枚';
const QTY_RE = new RegExp(`([0-9]+(?:\\.[0-9]+)?|[零〇一壹二两贰三叁四肆五伍六陆七柒八捌九玖十百千]+)\\s*(${UNIT_ALT})`);
const PRICE_PRE_RE = /(?:单价|每单位|每[个件台套箱只支瓶片组根条块把]|@|¥|￥)\s*([0-9]+(?:\.[0-9]+)?)/;
const PRICE_SUF_RE = /([0-9]+(?:\.[0-9]+)?)\s*元/;
const MUL_RE = /(?:x|X|×|\*)\s*([0-9]+(?:\.[0-9]+)?)/;
// 价格数字被吃掉后的残留词（「每箱 380元」会剩「每箱」「元」），不清掉会污染商品名
const PRICE_RESIDUE_RE = /(?:单价|每单位|每(?:个|件|台|套|箱|只|支|瓶|片|组|根|条|块|把)|@|¥|￥|元)/g;

/** 单据类型识别：默认销售出库；命中采购语义则判为采购入库。 */
export function detectOrderType(text) {
  const s = String(text || '');
  if (/采购|进货|进一批|补货入库|入库单/.test(s)) return 'purchase';
  if (/供应商|供货商|厂家/.test(s)) return 'purchase';
  if (/向[^\s,，。;；]{0,14}(买|采购|进|订购|订)/.test(s)) return 'purchase';
  return 'sale';
}

/** 抽取往来单位（客户 / 供应商）名称。 */
export function extractPartyName(text, type) {
  const s = String(text || '');
  const hit = type === 'purchase'
    ? s.match(/向\s*([^\s,，。;；:：]{1,24}?)\s*(?:采购|购买|买|进|订购|订|下单|要)/)
    : s.match(/(?:给|帮|为|客户)\s*([^\s,，。;；:：]{1,24}?)\s*(?:开|下|来|要|买|发|出|提|订|拿|走|销)/);
  if (hit) return hit[1];
  const tail = type === 'purchase'
    ? s.match(/([^\s,，。;；:：]{2,24}?)\s*(?:供货|供应|发货过来)/)
    : s.match(/([^\s,，。;；:：]{2,24}?)\s*(?:要货|拿货|提货)/);
  return tail ? tail[1] : '';
}

/** 单段明细解析：抽出「数量 / 单价 / 商品名」。抽不出名字时标记为修正段（回填前一行）。 */
export function parseItemSegment(seg) {
  let s = String(seg || '').trim();
  if (!s) return null;
  let qty = null, price = null, unit = '';

  let m = s.match(PRICE_PRE_RE);
  if (m) { price = Number(m[1]); s = s.replace(m[0], ' '); }
  else {
    m = s.match(PRICE_SUF_RE);
    if (m) { price = Number(m[1]); s = s.replace(m[0], ' '); }
  }

  if (price != null) s = s.replace(PRICE_RESIDUE_RE, ' ');

  m = s.match(MUL_RE);
  if (m) { qty = Number(m[1]); s = s.replace(m[0], ' '); }
  else {
    m = s.match(QTY_RE);
    if (m) { const v = cnNum(m[1]); if (v != null) { qty = v; unit = m[2]; s = s.replace(m[0], ' '); } }
  }

  const name = s
    .replace(/^[0-9]+[.、)）]\s*/, '')          // 行首序号「1.」「2、」
    .replace(/[,，。;；、:：!！?？]/g, ' ')
    .replace(/\s+/g, '')
    .replace(/^[的了要买进给向从和与跟把]+/, '')
    .trim();

  return { name, qty, price, unit };
}

/**
 * 分段：先按强分隔符（逗号/分号/顿号/换行/和）粗切，再对「含空格」的粗段做贪心合并细切 ——
 * 既能把「2个滤芯 4件轴承」拆成两行，又不会把「液压油 46#」这种本身带空格的名字拆散。
 * 判定依据：自带「数量+名字」的 token 独立成行；只有数量的 token 挂到下一行；纯名字 token 向后拼接。
 */
export function splitSegments(body) {
  const coarse = String(body || '')
    .split(/[,，;；、\n\r]+|\s*(?:\+|以及|再加|加上|和)\s*/)
    .map((x) => x.trim())
    .filter(Boolean);
  const out = [];
  for (const c of coarse) {
    const tokens = c.split(/\s+/).filter(Boolean);
    if (tokens.length <= 1) { out.push(c); continue; }
    let buf = '';
    for (const tk of tokens) {
      const p = parseItemSegment(tk);
      const complete = !!(p && p.name && p.qty != null);
      if (!buf) { buf = tk; if (complete) { out.push(buf); buf = ''; } continue; }
      const bp = parseItemSegment(buf);
      const bufQtyOnly = !!(bp && bp.qty != null && !bp.name);
      if (bufQtyOnly) {
        buf += ' ' + tk;
        if (parseItemSegment(buf).name) { out.push(buf); buf = ''; }
        continue;
      }
      if (p && p.qty != null) { out.push(buf); buf = tk; if (complete) { out.push(buf); buf = ''; } continue; }
      buf += tk;
    }
    if (buf) out.push(buf);
  }
  return out;
}

/**
 * 开单文本整体解析（纯函数，零 IO）。
 * 返回：{ type, party_name, note, items:[{name,qty,price,unit}], warnings:[...] }
 */
export function parseOrderText(text, forceType = '') {
  const src = normalize(text);
  const type = forceType || detectOrderType(src);
  const warnings = [];
  const out = { type, party_name: extractPartyName(src, type), note: '', items: [] };
  if (!src) { warnings.push('输入为空'); return { ...out, warnings }; }

  // 备注
  const nm = src.match(/(?:备注|注意|说明)[:：]?\s*([^。\n]+)/);
  if (nm) out.note = nm[1].trim();

  // 去掉「给张三开一单:」这类前缀与备注段，只留明细部分
  let body = src;
  const colon = body.search(/[:：]/);
  if (colon >= 0 && colon < 24) body = body.slice(colon + 1);
  if (nm) body = body.replace(nm[0], ' ');
  if (out.party_name) body = body.replace(out.party_name, ' ');

  body = body
    .replace(/(?:开一?[单张个]?|开单|来一?[单个]|下[单个]|销售出库|采购入库|出库单|入库单|采购|进货|入库|销售|订货)/g, ' ')
    .replace(/(?:销售给|卖给)/g, ' ');

  const segs = splitSegments(body);
  let pendingQty = null;
  for (const seg of segs) {
    const p = parseItemSegment(seg);
    if (!p) continue;
    if (p.name) {
      const qty = p.qty != null ? p.qty : (pendingQty != null ? pendingQty : 1);
      out.items.push({ name: p.name, qty, price: p.price, unit: p.unit || '' });
      pendingQty = null;
    } else {
      // 纯数量段（「两件 轴承6204」）→ 数量挂到下一行；纯单价段（「2个滤芯，单价50」）→ 回填上一行
      if (p.qty != null) pendingQty = p.qty;
      if (p.price != null && out.items.length) out.items[out.items.length - 1].price = p.price;
    }
  }
  if (!out.items.length) warnings.push('未能从这句话里解析出商品明细，请补全或改用表单开单');
  for (const it of out.items) if (!(it.qty > 0)) { it.qty = 1; warnings.push(`「${it.name}」数量缺失，已按 1 计`); }
  return { ...out, warnings };
}

/* ============================ ② 匹配层（与 D1 实体对齐） ============================ */
/** 商品候选打分：别名 > 条码 > SKU > 全名 > 包含。 */
export function scoreProduct(p, key, aliasMap) {
  const k = String(key || '').replace(/\s+/g, '');
  if (!k) return 0;
  // 别名优先（v3.43）：老板上次把「滤芯」认成了这个商品，这次不必再挑
  if (aliasMap && aliasMap.get(k.toLowerCase()) === p.id) return 130;
  if (p.barcode && String(p.barcode) === k) return 120;
  if (p.sku && String(p.sku).toUpperCase() === k.toUpperCase()) return 110;
  if (p.material_code && String(p.material_code).toUpperCase() === k.toUpperCase()) return 108;
  const n = String(p.name || '').replace(/\s+/g, '');
  if (!n) return 0;
  if (n === k) return 100;
  if (n.includes(k)) return 70 + Math.min(24, k.length * 2);
  if (k.includes(n) && n.length >= 2) return 55;
  return 0;
}

function rankProducts(products, key, aliasMap) {
  const scored = products
    .map((p) => ({ p, s: scoreProduct(p, key, aliasMap) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s);
  if (!scored.length) return { best: null, candidates: [] };
  const top = scored[0].s;
  const ties = scored.filter((x) => x.s === top);
  return {
    best: ties.length === 1 ? ties[0].p : null,
    candidates: scored.slice(0, 5).map((x) => ({ id: x.p.id, name: x.p.name, spec: x.p.spec || '', sku: x.p.sku || '', score: x.s })),
  };
}

function rankParty(parties, key, aliasMap) {
  const k = String(key || '').replace(/\s+/g, '');
  if (!k) return { best: null, candidates: [] };
  // 别名优先（v3.43）：口述过的简称直接落到对应档案
  if (aliasMap) {
    const rid = aliasMap.get(k.toLowerCase());
    if (rid) {
      const hit = parties.find((x) => Number(x.id) === rid);
      if (hit) return { best: hit, candidates: [] };
    }
  }
  const exact = parties.filter((x) => String(x.name || '').replace(/\s+/g, '') === k);
  if (exact.length === 1) return { best: exact[0], candidates: [] };
  if (exact.length > 1) return { best: null, candidates: exact.slice(0, 5).map((x) => ({ id: x.id, name: x.name })) };
  const fuzzy = parties.filter((x) => {
    const n = String(x.name || '').replace(/\s+/g, '');
    return n.includes(k) || (k.includes(n) && n.length >= 2);
  });
  if (fuzzy.length === 1) return { best: fuzzy[0], candidates: [] };
  return { best: null, candidates: fuzzy.slice(0, 5).map((x) => ({ id: x.id, name: x.name })) };
}

/**
 * 把解析结果与账套内真实实体对齐，并补全参考价。
 * 返回：{ type, party, warehouse, warehouses, items, unresolved, price_map }
 */
export async function matchEntities(db, owner, parsed) {
  const [products, customers, suppliers, whs] = await Promise.all([
    listProducts(db, owner, { pageSize: 5000 }),
    listParties(db, 'customers', owner),
    listParties(db, 'suppliers', owner),
    listWarehouses(db, owner),
  ]);
  const plist = Array.isArray(products) ? products : (products && products.rows) || [];
  const parties = parsed.type === 'purchase' ? suppliers : customers;

  // 别名（v3.43）：老板认过的口述名，本次直接命中
  let aliasRows = [];
  try { aliasRows = await loadAliases(db, owner); } catch (_) { aliasRows = []; }
  const aliasOf = (sc) => {
    const m = new Map();
    for (const a of aliasRows) if (a.scope === sc) m.set(a.alias, Number(a.ref_id));
    return m;
  };
  const pAlias = aliasOf('product');
  const partyAlias = aliasOf(parsed.type === 'purchase' ? 'supplier' : 'customer');

  // 往来单位
  let party = null, partyCandidates = [];
  if (parsed.party_name) {
    const r = rankParty(parties, parsed.party_name, partyAlias);
    party = r.best; partyCandidates = r.candidates;
  }

  // 仓库：优先命中文本里出现的仓库名，其次取第一个仓库作默认
  let warehouse = null;
  const rawText = String(parsed.raw_text || '');
  for (const w of whs) if (rawText.includes(String(w.name))) { warehouse = w; break; }
  if (!warehouse) warehouse = whs.find((w) => w.kind === 'hub') || whs[0] || null;

  // v3.112 客户生效价（专属价 > 档价 > 默认售价）：统一走 customerEffectivePriceMap。
  // 原先这里只读 customerPriceMap 的纯档价，设了专属价的客户会在 AI 开单里开出错价单。
  let priceMap = {}, priceSources = {};
  if (parsed.type === 'sale' && party) {
    try {
      const eff = await customerEffectivePriceMap(db, owner, party.id);
      priceMap = eff.map || {};
      priceSources = eff.sources || {};
    } catch (_) { priceMap = {}; priceSources = {}; }
  }

  const items = [], unresolved = [];
  for (const it of parsed.items) {
    const { best, candidates } = rankProducts(plist, it.name, pAlias);
    if (!best) {
      const row = { name: it.name, qty: it.qty, price: it.price, unit: it.unit, status: candidates.length ? 'ambiguous' : 'missing', candidates };
      items.push(row);
      unresolved.push({ name: it.name, kind: row.status, candidates });
      continue;
    }
    const viaAlias = pAlias.get(normAlias(it.name)) === Number(best.id);
    let price = it.price, priceSource = 'user';
    if (price == null) {
      if (parsed.type === 'sale') {
        const tier = priceMap[best.id];
        if (tier != null && Number(tier) > 0) {
          price = Number(tier);
          priceSource = priceSources[best.id] === 'customer_price' ? 'customer_price' : 'tier_price';
        }
        else { price = Number(best.sale_price || 0); priceSource = 'sale_price'; }
      } else {
        price = Number(best.cost_price || 0);
        priceSource = 'cost_price';
      }
    }
    items.push({
      name: it.name, qty: it.qty, price, unit: it.unit || best.unit || '个',
      product_id: best.id, product_name: best.name, product_spec: best.spec || '', sku: best.sku || '',
      price_source: priceSource, status: 'matched', candidates: [], alias_hit: viaAlias,
    });
  }

  return {
    type: parsed.type,
    party: party ? { id: party.id, name: party.name, alias_hit: partyAlias.get(normAlias(parsed.party_name)) === Number(party.id) } : null,
    party_query: parsed.party_name || '',
    party_candidates: partyCandidates,
    warehouse: warehouse ? { id: warehouse.id, name: warehouse.name } : null,
    warehouses: whs.map((w) => ({ id: w.id, name: w.name })),
    items,
    unresolved,
    note: parsed.note || '',
    warnings: parsed.warnings || [],
  };
}

/* ============================ ③ AI 兜底解析 ============================ */
function extractJson(s) {
  const m = String(s || '').match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch (_) { return null; }
}

/** Workers AI 解析（仅规则解不出明细时调用）。任何异常都静默回落 null。 */
export async function aiParseOrderText(AI, model, fallback, text, type) {
  if (!AI || !AI.run) return null;
  const sys = '你是ERP开单助手。只输出 JSON，不要解释。字段：{"items":[{"name":"商品名","qty":数字,"price":数字或null}],"party":"客户或供应商名","note":"备注"}。';
  const ask = async (m) => {
    const r = await AI.run(m, { messages: [{ role: 'system', content: sys }, { role: 'user', content: `单据类型：${type === 'purchase' ? '采购入库' : '销售出库'}\n用户原话：${text}` }] });
    return (r && (r.response || r.result || r.text)) || '';
  };
  try {
    let j = extractJson(await ask(model));
    if (!j && fallback) j = extractJson(await ask(fallback));
    if (!j || !Array.isArray(j.items)) return null;
    return {
      type,
      party_name: typeof j.party === 'string' ? j.party.trim() : '',
      note: typeof j.note === 'string' ? j.note.trim() : '',
      items: j.items.filter((x) => x && x.name).map((x) => ({ name: String(x.name).trim(), qty: Number(x.qty) > 0 ? Number(x.qty) : 1, price: x.price == null ? null : Number(x.price), unit: '' })),
      warnings: [],
    };
  } catch (_) { return null; }
}

/** 对外主入口：一句话 → 可确认的草稿（不落库）。 */
/* ==================== v3.52 「照上次来一遍」 ==================== */
// 配件行业复购的口头禅就是「跟上次一样」「老规矩」。这类话里没有商品明细，
// 常规解析只能空手而归 → 干脆整个换路：找到那张"上次"的单，把明细原样搬进草稿。
const REPEAT_RE = /(照|按|跟|像|如|和)?(上次|上回|上一单|上一张|之前那单)[^，。;；\n]{0,6}(来|发|开|出|照|送|一样|那样|同样)|老规矩|照旧|再来一(单|遍|次|批)|按原样|same as last/i;

/** 是否为「照上次来一遍」类诉求（不含具体商品明细的复购话术） */
export function isRepeatRequest(raw) {
  return REPEAT_RE.test(String(raw || ''));
}

/**
 * 取「上次那张单」的明细当草稿。
 * partyId 给了 → 该客户/供应商最近一张已确认单；
 * 销售且未点名 → 本账套最近一张有客户的销售单（「再来一遍」默认指最近那单）。
 * 采购不自动反查供应商 —— 进货对象选错代价高，宁可让用户点名。
 */
async function buildRepeatDraft(db, owner, type, partyId) {
  const orderTbl = type === 'purchase' ? 'purchase_orders' : 'sales_orders';
  const itemTbl = type === 'purchase' ? 'purchase_items' : 'sales_items';
  const partyCol = type === 'purchase' ? 'supplier_id' : 'customer_id';
  let head = null;
  if (partyId) {
    head = await first(db,
      `SELECT id, code, created_at FROM ${orderTbl} WHERE owner=? AND status='confirmed' AND ${partyCol}=? ORDER BY created_at DESC, id DESC LIMIT 1`,
      [owner, partyId]);
  } else if (type === 'sale') {
    head = await first(db,
      `SELECT id, code, created_at, ${partyCol} AS pid FROM ${orderTbl} WHERE owner=? AND status='confirmed' AND ${partyCol} IS NOT NULL ORDER BY created_at DESC, id DESC LIMIT 1`,
      [owner]);
  }
  if (!head) return null;
  const rows = await all(db,
    `SELECT si.product_id AS product_id, si.qty AS qty, si.price AS price, si.unit AS unit,
            p.name AS product_name, p.spec AS spec, p.sku AS sku
     FROM ${itemTbl} si LEFT JOIN products p ON p.id=si.product_id
     WHERE si.order_id=? ORDER BY si.id ASC`, [head.id]);
  if (!rows.length) return null;
  const days = Math.max(0, Math.floor((Date.now() - Number(head.created_at || 0)) / 86400000));
  const items = [], unresolved = [];
  for (const r of rows) {
    if (!r.product_name) {   // 商品档案已删 → 标 missing，前端照常标灰提示
      items.push({ name: '(已删除的商品)', qty: Number(r.qty || 0), price: Number(r.price || 0), unit: r.unit || '', status: 'missing', candidates: [] });
      unresolved.push({ name: '#' + (r.product_id || '?'), kind: 'missing', candidates: [] });
      continue;
    }
    items.push({
      name: r.product_name, qty: Number(r.qty || 0), price: Number(r.price || 0), unit: r.unit || '',
      product_id: r.product_id, product_name: r.product_name, product_spec: r.spec || '', sku: r.sku || '',
      price_source: 'last_shipment', status: 'matched', candidates: [], alias_hit: false,
    });
  }
  const label = type === 'purchase' ? '上次采购' : '上次出库';
  return {
    items, unresolved,
    note: `照${label}自动生成 · ${head.code || ''}（${days} 天前）—— 数量价格均可改`,
    repeat: { order_id: head.id, code: head.code || '', days_ago: days, party_id: partyId || (head.pid || null) },
  };
}

export async function draftFromText(db, owner, text, forceType = '', AI = null, model = '', fallback = '') {
  const raw = String(text || '').trim();
  if (!raw) return { error: '请输入开单内容' };

  // v3.52 「照上次来一遍」：话里没有具体商品、只有复购话术 → 直接取最近一张单的明细。
  // 用户既然列了具体商品（如"照上次的价，2个滤芯"），明细优先，走常规解析。
  const type0 = forceType === 'purchase' ? 'purchase' : (detectOrderType(raw) === 'purchase' ? 'purchase' : 'sale');
  if (isRepeatRequest(raw)) {
    // ① 先把复购话术本身从句子里剥掉，再看剩下的部分有没有真明细
    //    （"甲机械厂照上次来一遍" 若不剥，话术残留会被常规解析当成一个"商品"）
    const cleaned = raw.replace(REPEAT_RE, '，');
    // ② 认客户：优先「客户名直接出现在话里」的精确匹配（复购话术常没有"给"字前缀，
    //    正则提取在"甲机械厂照上次来一遍"上会漏认/错认）；提不出再走常规提取。
    //    多个名字都命中时取最长（防"甲机械厂"被"甲机械"之类短名抢走）。
    let pname = '';
    try {
      const parties = await listParties(db, type0 === 'purchase' ? 'suppliers' : 'customers', owner);
      const hits = (parties || []).filter(pt => pt && pt.name && raw.includes(pt.name))
        .sort((a, b) => b.name.length - a.name.length);
      if (hits[0]) pname = hits[0].name;
    } catch (_) { /* 认不出就认不出，交给常规提取 */ }
    if (!pname) pname = extractPartyName(raw, type0) || extractPartyName(cleaned, type0) || '';
    // ③ 剩余"明细"必须至少有一个能对上真实商品，否则视为客套话残留
    let realItems = parseOrderText(cleaned, type0).items;
    if (realItems.length) {
      try {
        const plist0 = await listProducts(db, owner, { pageSize: 5000 });
        const pl = Array.isArray(plist0) ? plist0 : (plist0 && plist0.rows) || [];
        realItems = realItems.filter(it => it && it.name
          && pl.some(p => p.name === it.name || p.sku === it.name
            || (p.name && it.name.length >= 2 && p.name.includes(it.name))));
      } catch (_) { /* 对不上就走复购路，宁可多套用不误吞明细 */ realItems = []; }
    }
    if (!realItems.length) {
      const matched = await matchEntities(db, owner, {
        type: type0, party_name: pname, note: '', items: [], warnings: [], raw_text: raw,
      });
      const rep = await buildRepeatDraft(db, owner, type0, matched.party && matched.party.id);
      if (rep) {
        // 「老规矩」没点名客户 → 从反查出的那张单把客户带回给前端展示
        let party = matched.party;
        if (!party && rep.repeat.party_id) {
          const prow = await first(db, `SELECT id, name FROM customers WHERE id=? AND owner=?`, [rep.repeat.party_id, owner]);
          if (prow) party = { id: prow.id, name: prow.name, alias_hit: false };
        }
        return {
          ...matched, party,
          items: rep.items, unresolved: rep.unresolved,
          note: rep.note, repeat: rep.repeat, source: 'last_order',
          warnings: matched.warnings || [],
        };
      }
      // 复购诉求但翻不到历史单 → 别拿话术残渣当明细，回空明细 + 明说原因
      return { ...matched, items: [], unresolved: [], source: 'repeat_empty',
        warnings: [...(matched.warnings || []), '没有找到可用的历史出库记录（可能还没有已确认的单据），请直接说明细'] };
    }
    // 有真明细 → 落回常规解析（forceType 语义不变）
  }

  let parsed = parseOrderText(raw, forceType);
  let engine = 'rule';
  if (!parsed.items.length && AI) {
    const ai = await aiParseOrderText(AI, model, fallback, raw, parsed.type);
    if (ai && ai.items.length) {
      parsed = {
        type: parsed.type,
        party_name: ai.party_name || parsed.party_name,
        note: ai.note || parsed.note,
        items: ai.items,
        warnings: [],
      };
      engine = 'ai';
    }
  }
  const matched = await matchEntities(db, owner, { ...parsed, raw_text: raw });
  return { ...matched, engine, raw_text: raw };
}

/* ============================ ④ 落库层（复用成熟写路径） ============================ */
/**
 * 把已确认的草稿写成正式草稿单（status=draft，仍需人工确认后才影响库存/账目）。
 * payload: { type, warehouse_id, party_id, items:[{product_id,qty,price,unit}], note, created_by }
 */
export async function commitAiOrder(db, owner, payload = {}) {
  const type = payload.type === 'purchase' ? 'purchase' : 'sale';
  const warehouse_id = Number(payload.warehouse_id) || 0;
  if (!warehouse_id) return { error: '请选择仓库' };
  const rawItems = Array.isArray(payload.items) ? payload.items : [];
  const items = rawItems
    .map((x) => ({ product_id: Number(x.product_id) || 0, qty: Number(x.qty) || 0, price: Number(x.price) || 0, unit: x.unit || '' }))
    .filter((x) => x.product_id && x.qty > 0);
  if (!items.length) return { error: '明细为空：请先补齐商品与数量' };

  const partyId = Number(payload.party_id) || null;
  const note = String(payload.note || '').slice(0, 500);
  const common = { warehouse_id, note, note_ai: 1 };
  let id;
  if (type === 'purchase') {
    id = await createPurchase(db, owner, { ...common, supplier_id: partyId, created_by: payload.created_by || null }, items);
  } else {
    id = await createSale(db, owner, { ...common, customer_id: partyId }, items);
  }
  if (!id || typeof id === 'object') return { error: (id && id.error) || '开单失败' };
  const tbl = type === 'purchase' ? 'purchase_orders' : 'sales_orders';
  const row = await first(db, `SELECT code, total FROM ${tbl} WHERE id=? AND owner=?`, [id, owner]);
  return { ok: true, id, type, code: row ? row.code : '', total: row ? Number(row.total || 0) : 0 };
}

/* ==================== ④ 零跳转闭环（v3.43）：就地建档 + 别名自学习 ==================== */
// 识别不到就跳去「商品」页新建，再回来重解析 —— 这是 v3.42 体验上最后一道坎。
// 本层让老板在草稿表里直接建档并回填，顺手把口述原名记成别名，下次一句话直接命中。

/** 记住「口述名 → 档案」。做三重防呆：太短不记、与其它档案重名不记、指向自己名字不记。 */
export async function learnAlias(db, owner, scope, refId, alias, raw = '') {
  const a = normAlias(alias);
  const rid = Number(refId) || 0;
  if (!a || !rid) return { skipped: 'invalid' };
  if (a.length < 2) return { skipped: 'alias_too_short' };
  if (!['product', 'customer', 'supplier'].includes(scope)) return { skipped: 'invalid_scope' };
  const table = scope === 'product' ? 'products' : scope === 'customer' ? 'customers' : 'suppliers';
  const self = await first(db, `SELECT name FROM ${table} WHERE id=? AND owner=?`, [rid, owner]);
  if (!self) return { skipped: 'ref_not_found' };
  if (normAlias(self.name) === a) return { skipped: 'same_as_name' };
  // 别把某个真实档案的全名劫持成别人的别名
  const clash = await first(db, `SELECT id FROM ${table} WHERE owner=? AND name=? AND id<>? LIMIT 1`, [owner, String(alias || '').trim(), rid]);
  if (clash) return { skipped: 'name_conflict' };
  const r = await setAlias(db, owner, scope, rid, a, raw || alias);
  if (r.error) return { skipped: r.error };
  return { ok: true, alias: r.alias, ref_id: rid, skipped: '' };
}

/**
 * 草稿表里「就地建档」：同名档案已存在则直接复用（不重复建），随后补记别名。
 * opts: { scope:'product'|'customer'|'supplier', name, alias, raw, type:'sale'|'purchase',
 *         unit, spec, price, contact, phone }
 */
export async function quickCreateEntity(db, owner, opts = {}) {
  const scope = opts.scope;
  const name = String(opts.name || '').trim();
  if (!name) return { error: 'name_required' };
  if (!['product', 'customer', 'supplier'].includes(scope)) return { error: 'invalid_scope' };
  const alias = String(opts.alias || name).trim();
  const raw = String(opts.raw || alias).trim();

  if (scope === 'product') {
    const dup = await first(db, `SELECT * FROM products WHERE owner=? AND name=? LIMIT 1`, [owner, name]);
    let p = dup, created = false;
    if (!dup) {
      const data = { name, spec: String(opts.spec || ''), unit: String(opts.unit || '个') };
      if (opts.type === 'purchase') data.cost_price = Number(opts.price) || 0;
      else data.sale_price = Number(opts.price) || 0;
      const id = await createProduct(db, owner, data);
      if (!id || typeof id === 'object') return { error: (id && id.error) || 'create_failed' };
      p = await first(db, `SELECT * FROM products WHERE id=? AND owner=?`, [id, owner]);
      created = true;
    }
    const la = await learnAlias(db, owner, 'product', p.id, alias, raw);
    return {
      scope: 'product', created, id: p.id, name: p.name, unit: p.unit || '个',
      sale_price: Number(p.sale_price || 0), cost_price: Number(p.cost_price || 0),
      spec: p.spec || '', sku: p.sku || '', alias_saved: !!la.ok, alias_skipped: la.skipped || '',
    };
  }

  const table = scope === 'customer' ? 'customers' : 'suppliers';
  const dup = await first(db, `SELECT id,name FROM ${table} WHERE owner=? AND name=? LIMIT 1`, [owner, name]);
  let party = dup, created = false;
  if (!dup) {
    const id = await createParty(db, table, owner, { name, contact: String(opts.contact || ''), phone: String(opts.phone || '') });
    if (!id || typeof id === 'object') return { error: (id && id.error) || 'create_failed' };
    party = await first(db, `SELECT id,name FROM ${table} WHERE id=? AND owner=?`, [id, owner]);
    created = true;
  }
  const la = await learnAlias(db, owner, scope, party.id, alias, raw);
  return { scope, created, id: party.id, name: party.name, alias_saved: !!la.ok, alias_skipped: la.skipped || '' };
}
