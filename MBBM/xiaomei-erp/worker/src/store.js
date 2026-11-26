// 小莓ERP系统 —— 数据访问层（全部走 D1）
// 约定：所有写操作结束调用 bumpRevision 触发多端实时同步
import { genToken, bytesToHex } from './util.js';
// v3.61 口径收敛：金额容差与业务日期都改为「单一真源」
//   · INV_EPS / MONEY_EPS 定义在 eps.js（前端经 /api/me 下发，不再各写一份）
//   · 逾期「今天」统一走 day.js（站点时区 + 客户端 today 覆盖，修 UTC 少算 1 天的缺陷）
import { INV_EPS, MONEY_EPS } from './eps.js';
import { dayStr, validDay, dayDiff, resolveToday, dayStartTs, monthStartTs, ymdCompact,
  normOffset, SITE_TZ_OFFSET_MIN } from './day.js';

// ============================================================================
// 站点日界 SQL（v3.61）
// ----------------------------------------------------------------------------
// 真实缺陷：D1 的运行环境 TZ 是 UTC，SQLite 的 'localtime' 修饰符等价于 UTC，
// 所以 `date(created_at/1000 + ${TZ_SHIFT_SEC},'unixepoch')` 分出来的「日」其实是 UTC 日：
// 对 UTC+8 用户，每天 16:00(=UTC 08:00) 之前入账的单据会被算到「前一天」，
// 报表按日趋势、团队/对账分日、现金流日线全部错位，与页面顶部「今日」口径打架。
// 现在统一显式加站点偏移秒数，日界 = 站点当天 00:00。
// 注：偏移取站点默认值（与 day.js SITE_TZ_OFFSET_MIN 同源），部署期如需换时区同步改两处。
const TZ_SHIFT_SEC = SITE_TZ_OFFSET_MIN * 60;
/** 站点「日」表达式：date(列/1000 + 站点偏移, 'unixepoch') */
const daySql = (col) => `date(${col}/1000 + ${TZ_SHIFT_SEC},'unixepoch')`;
/** 站点「日期时间」表达式：datetime(列/1000 + 站点偏移, 'unixepoch') */
const dtSql = (col) => `datetime(${col}/1000 + ${TZ_SHIFT_SEC},'unixepoch')`;
export { INV_EPS, MONEY_EPS };

async function all(db, sql, params = []) {
  return (await db.prepare(sql).bind(...params).all()).results;
}
async function first(db, sql, params = []) {
  return await db.prepare(sql).bind(...params).first();
}
async function run(db, sql, params = []) {
  return await db.prepare(sql).bind(...params).run();
}
// D1 run() 返回的 lastRowId 在不同运行时字段名可能是 lastRowId 或 last_row_id，统一兜底
function lid(r) {
  return (r && r.meta && (r.meta.lastRowId ?? r.meta.last_row_id)) ?? 0;
}
/** D1 run() 的受影响行数：真实 D1 在 meta.changes，旧垫片曾放在顶层 changes。 */
function changesOf(r) {
  return Number((r && ((r.meta && (r.meta.changes ?? r.meta.rows_affected)) ?? r.changes)) || 0);
}

// ---------- 会话（D1 随机令牌，免每请求 HMAC）----------
export async function createSession(db, owner, activeWorkspaceId = null, ttlDays = 30) {
  const token = genToken();
  const expires = Date.now() + ttlDays * 86400000;
  await run(db, `INSERT INTO sessions(token, owner, active_workspace_id, expires, created_at) VALUES(?,?,?,?,?)`, [token, owner, activeWorkspaceId, expires, Date.now()]);
  return token;
}
export async function getSession(db, token) {
  if (!token || typeof token !== 'string') return null;
  const row = await first(db, `SELECT owner, active_workspace_id FROM sessions WHERE token=? AND expires>?`, [token, Date.now()]);
  if (!row) return null;
  // 兼容：未存 active_workspace_id 时用 user.id 作默认个人账套（老会话）
  return { owner: row.owner, activeWorkspaceId: row.active_workspace_id || row.owner };
}
export async function deleteSession(db, token) {
  await run(db, `DELETE FROM sessions WHERE token=?`, [token]);
}
export async function updateSessionWorkspace(db, token, activeWorkspaceId) {
  await run(db, `UPDATE sessions SET active_workspace_id=? WHERE token=?`, [activeWorkspaceId, token]);
}

export async function bumpRevision(db, owner) {
  const t = Date.now();
  await db.prepare(
    `INSERT INTO sync_meta(owner, revision, updated_at) VALUES(?,1,?)
     ON CONFLICT(owner) DO UPDATE SET revision = revision + 1, updated_at = ?`
  ).bind(owner, t, t).run();
}
export async function getRevision(db, owner) {
  const r = await first(db, `SELECT revision FROM sync_meta WHERE owner=?`, [owner]);
  return r ? r.revision : 0;
}

// ---------- 用户 ----------
export async function createUser(db, { email, name, biz_name, pass_hash }) {
  const id = await run(db,
    `INSERT INTO users(email, name, biz_name, pass_hash, created_at) VALUES(?,?,?,?,?)`,
    [email, name, biz_name || '', pass_hash, Date.now()]);
  return lid(id);
}
export const getUserByEmail = (db, email) => first(db, `SELECT * FROM users WHERE email=?`, [email]);
export const getUserByUsername = (db, username) => first(db, `SELECT * FROM users WHERE username=?`, [username]);
// 登录标识：带 @ 按 email 查，否则按 username 查（也兼容 username 恰好是邮箱前缀）
export const getUserByIdentifier = (db, idt) =>
  String(idt).includes('@')
    ? first(db, `SELECT * FROM users WHERE email=?`, [idt])
    : first(db, `SELECT * FROM users WHERE username=? OR email=?`, [idt, `${idt}@mbbm.asia`]);
export const getUserById = (db, id) => first(db, `SELECT id,email,name,biz_name,created_at FROM users WHERE id=?`, [id]);

// ---------- 用户偏好（外观主题等多端同步设置） ----------
// 表 user_prefs(user_id PK, theme, updated_at)；迁移 014_user_prefs.sql
export const THEMES = ['auto', 'dark', 'ocean', 'sunrise', 'forest', 'graphite', 'indigo', 'rose', 'contrast'];
export function normTheme(t) { return THEMES.includes(t) ? t : 'auto'; }
export async function getUserPrefs(db, userId) {
  const r = await first(db, `SELECT theme FROM user_prefs WHERE user_id=?`, [userId]);
  return { theme: r ? normTheme(r.theme) : 'auto' };
}
// 只更新传入的字段；theme 非法值一律归一为 auto
export async function putUserPrefs(db, userId, patch = {}) {
  const cur = await getUserPrefs(db, userId);
  const theme = patch.theme === undefined ? cur.theme : normTheme(patch.theme);
  await run(db,
    `INSERT INTO user_prefs(user_id, theme, updated_at) VALUES(?,?,?)
     ON CONFLICT(user_id) DO UPDATE SET theme=excluded.theme, updated_at=excluded.updated_at`,
    [userId, theme, Date.now()]);
  return { theme };
}

// ---------- 分类 ----------
export const listCategories = (db, owner) => all(db, `SELECT * FROM categories WHERE owner=? ORDER BY sort,id`, [owner]);
export async function createCategory(db, owner, name, sort = 0) {
  const r = await run(db, `INSERT INTO categories(owner,name,sort) VALUES(?,?,?)`, [owner, name, sort]);
  await bumpRevision(db, owner);
  return lid(r);
}
export async function updateCategory(db, owner, id, name, sort) {
  await run(db, `UPDATE categories SET name=?, sort=? WHERE id=? AND owner=?`, [name, sort, id, owner]);
  await bumpRevision(db, owner);
}
export async function deleteCategory(db, owner, id) {
  await run(db, `DELETE FROM categories WHERE id=? AND owner=?`, [id, owner]);
  await bumpRevision(db, owner);
}

// ---------- 仓库 ----------
// 仓库/网点字段规格：kind='hub'中心库 | 'station'服务站 | 'plain'普通仓(兼容旧数据)
// code=网点编码(可选,同owner唯一); parent_id=上级网点(服务站挂到中心库)
const WAREHOUSE_KINDS = ['plain', 'hub', 'station'];
export const listWarehouses = (db, owner) => all(db, `SELECT * FROM warehouses WHERE owner=? ORDER BY id`, [owner]);
export function normWarehouseKind(k) { return WAREHOUSE_KINDS.includes(k) ? k : 'plain'; }
// 创建仓库/网点。opts: {kind, code, parent_id, location}; 兼容老位置参数调用
export async function createWarehouse(db, owner, name, location = '', opts = {}) {
  const kind = normWarehouseKind(opts.kind || 'plain');
  const code = (opts.code || '').trim() || null;
  const parent_id = opts.parent_id ? Number(opts.parent_id) : null;
  // code 同 owner 唯一
  if (code) {
    const dup = await first(db, `SELECT id FROM warehouses WHERE owner=? AND code=?`, [owner, code]);
    if (dup) return { error: 'code_dup', id: dup.id };
  }
  // parent 必须属于本人且存在；parent 不能是服务站(仅允许挂到中心库/hub 或普通仓做层级的上级)
  if (parent_id) {
    const par = await first(db, `SELECT id, kind FROM warehouses WHERE id=? AND owner=?`, [parent_id, owner]);
    if (!par) return { error: 'parent_not_found' };
    if (kind === 'station' && par.kind === 'station') return { error: 'parent_not_hub', hint: '服务站仅可挂到中心库/总仓下' };
  }
  const r = await run(db, `INSERT INTO warehouses(owner,name,location,kind,code,parent_id) VALUES(?,?,?,?,?,?)`,
    [owner, name, location, kind, code, parent_id]);
  await bumpRevision(db, owner);
  return lid(r);
}
// 更新仓库/网点。name/location/kind/code/parent_id 均可改；传 undefined 表示不改
export async function updateWarehouse(db, owner, id, name, location, opts = {}) {
  const cur = await first(db, `SELECT * FROM warehouses WHERE id=? AND owner=?`, [id, owner]);
  if (!cur) return { error: 'not_found' };
  const kind = opts.kind ? normWarehouseKind(opts.kind) : cur.kind || 'plain';
  const hasCode = opts.code !== undefined;
  const code = (opts.code === undefined ? (cur.code || '') : (opts.code || '')).trim() || null;
  const hasParent = opts.parent_id !== undefined;
  const parent_id = hasParent ? (opts.parent_id ? Number(opts.parent_id) : null) : cur.parent_id;
  if (code) {
    const dup = await first(db, `SELECT id FROM warehouses WHERE owner=? AND code=? AND id<>?`, [owner, code, id]);
    if (dup) return { error: 'code_dup', id: dup.id };
  }
  // parent 不能是自己/后代，避免环
  if (parent_id && parent_id === id) return { error: 'parent_self' };
  if (parent_id) {
    const par = await first(db, `SELECT id, kind FROM warehouses WHERE id=? AND owner=?`, [parent_id, owner]);
    if (!par) return { error: 'parent_not_found' };
    if (kind === 'station' && par.kind === 'station') return { error: 'parent_not_hub' };
    // 若原仓库改为服务站，其子网点需一并处理（这里允许改，子树统一由前端校验；环检测：祖先不能是自己）
    let anc = parent_id;
    while (anc) {
      if (anc === id) return { error: 'parent_cycle' };
      const a = await first(db, `SELECT parent_id FROM warehouses WHERE id=? AND owner=?`, [anc, owner]);
      if (!a || !a.parent_id) break;
      anc = a.parent_id;
    }
  }
  await run(db,
    `UPDATE warehouses SET name=?, location=?, kind=?, code=?, parent_id=? WHERE id=? AND owner=?`,
    [name !== undefined ? name : cur.name, location !== undefined ? location : cur.location,
     kind, code, parent_id, id, owner]);
  await bumpRevision(db, owner);
  return { ok: true };
}
// 删除仓库/网点：有库存/批次/货架占用的禁止；有子网点的禁止；无引用才可删
export async function deleteWarehouse(db, owner, id) {
  const inv = await first(db, `SELECT COUNT(*) AS c FROM inventory WHERE warehouse_id=?`, [id]);
  if (Number(inv?.c || 0) > 0) return { error: 'has_inventory' };
  const batch = await first(db, `SELECT COUNT(*) AS c FROM product_batches WHERE warehouse_id=?`, [id]);
  if (Number(batch?.c || 0) > 0) return { error: 'has_batches' };
  const ch = await first(db, `SELECT COUNT(*) AS c FROM warehouses WHERE owner=? AND parent_id=?`, [owner, id]);
  if (Number(ch?.c || 0) > 0) return { error: 'has_children' };
  const mach = await first(db, `SELECT COUNT(*) AS c FROM machines WHERE warehouse_id=?`, [id]);
  if (Number(mach?.c || 0) > 0) return { error: 'has_machines' };
  await run(db, `DELETE FROM warehouses WHERE id=? AND owner=?`, [id, owner]);
  await bumpRevision(db, owner);
  return { ok: true };
}

// ---------- 商品 ----------
export async function listProducts(db, owner, opts = {}) {
  const { categoryId, warehouseId, q, lowStock, enabled, page = 1, pageSize = 50 } = opts;
  const where = ['p.owner = ?', 'p.deleted_at IS NULL'];  // 037 回收站：业务列表默认过滤已删除
  const params = [owner];
  if (categoryId) { where.push('p.category_id = ?'); params.push(categoryId); }
  if (warehouseId) { where.push('p.id IN (SELECT product_id FROM inventory WHERE warehouse_id=? AND owner=?)'); params.push(warehouseId, owner); }
  // v3.74 商品启停筛选：active=启用 active0 停用（旧数据 enabled 默认 1 视为启用）
  if (enabled === 'active') { where.push('COALESCE(p.enabled,1) = 1'); }
  else if (enabled === 'inactive') { where.push('COALESCE(p.enabled,1) = 0'); }
  if (q) { where.push('(p.name LIKE ? OR p.sku LIKE ? OR p.material_code LIKE ? OR p.barcode LIKE ? OR p.spec LIKE ? OR p.model LIKE ?)'); const like = `%${q}%`; params.push(like, like, like, like, like, like); }
  // 低库存筛选：无 GROUP BY 时不能使用 HAVING（workerd/SQLite 均报 "HAVING clause on a non-aggregate query"），
  // 改为等价 WHERE 子查询条件
  // v3.87：库存子查询一律带 owner，避免同 product_id 的其它账套库存串进本账套（与 findProductByCode 同源红线）
  if (lowStock) { where.push('(SELECT COALESCE(SUM(qty),0) FROM inventory i WHERE i.product_id=p.id AND i.owner=p.owner) <= p.safety_stock'); }
  // 整机商品(machine_model_id 非空)不进 inventory；可售量 = 该机型 status='instock' 的机器台数
  let sql = `SELECT p.*,
      CASE WHEN p.machine_model_id IS NOT NULL
        THEN (SELECT COUNT(*) FROM machines m WHERE m.owner=p.owner AND m.model_id=p.machine_model_id AND m.status='instock')
        ELSE (SELECT COALESCE(SUM(qty),0) FROM inventory i WHERE i.product_id=p.id AND i.owner=p.owner) END AS total_qty
      FROM products p WHERE ${where.join(' AND ')}`;
  sql += ` ORDER BY p.id DESC LIMIT ? OFFSET ?`;
  params.push(pageSize, (page - 1) * pageSize);
  const rows = (await all(db, sql, params)).map(r => ({ ...r, convertRatio: multiRatio(r) }));
  const total = (await first(db, `SELECT COUNT(*) c FROM products p WHERE ${where.join(' AND ')}`, params.slice(0, params.length - 2))).c;
  // v3.45：商品自定义字段注入列表（与 suppliers/customers 同一模式；无定义时不产生额外查询）
  try {
    const defs = await listCustomFieldDefs(db, owner, 'product');
    if (defs.length) {
      const ex = await getEntityAttrsBulk(db, owner, 'product', rows.map(r => r.id));
      return { rows: attachExtraFields(rows, defs, ex), total, page, pageSize };
    }
  } catch (_) { /* 自定义表未就绪时不影响主路径 */ }
  return { rows, total, page, pageSize };
}
// 多单位换算比（v2.7）：未启用大单位（big_unit 为空或 big_ratio<=0）时视为 1
function multiRatio(r) {
  const ratio = Number(r?.big_ratio || 0);
  return (r?.big_unit && ratio > 0) ? ratio : 1;
}
/* ================= v3.46 商品字段统一（商品编码 / 规格） =================
 * 用户口径：商品编码、SKU、条形码 三合一；规格、机型、型号 三合一。
 * 物理列名保持不变（零停机、存量 SQL / 安卓端 / 打印模板免改），由本函数统一驱动：
 *   sku / material_code ← 恒等的「商品编码」（sku 供存量查询，material_code 供打印导出）
 *   barcode             ← 「扫码别名」串，多值空格分隔（原值全部保留，绝不覆盖）
 *   spec ← 规格/机型/型号唯一权威列；model ← 兼容镜像（= spec）
 *
 * 取值优先级（兼容全部老调用方：批量导入 / AI 开单 / 整机建档 /
 *                 手机端 PUT 都无需改一行代码）：
 *   ① data.code（新口径，支持 "编码 条码" 多值一行录入）
 *   ② data.material_code（旧口径权威值）
 *   ③ data.sku
 *   ④ data.barcode（只有条码的商品 → 条码即其商品编码）
 * 被合并掉的其余 token 一律并入 barcode 别名串，保证扫码一个都不丢。
 */
const CODE_SEP = /[\s,，;；/|、]+/;
function splitTokens(v) {
  return String(v ?? '').split(CODE_SEP).map(s => s.trim()).filter(Boolean);
}
export function normProductCode(data = {}) {
  // 「编码来源」优先级：新字段 code > 物料编码 > SKU（保持既有口径）
  const rawCode = String(data.code ?? '').trim()
    || String(data.material_code ?? '').trim()
    || String(data.sku ?? '').trim();
  const explicit = !!rawCode;
  // 四种来源全空时退回条码：只有条码的商品 → 条码即其商品编码
  const code = splitTokens(explicit ? rawCode : data.barcode)[0] || '';
  // barcode 别名串 = 其余来源的全部 token（多值空格分隔）
  //  · 有显式编码：把落在别处的旧值（旧 sku / 旧物料编码 / 行内额外 token / 旧条码）全部归档为别名
  //  · 只有条码：条码原样保留（即使等于 code），兼容货位视图与标签打印的既有读法
  const aliases = [];
  const add = (v) => { for (const t of splitTokens(v)) if (t !== code && !aliases.includes(t)) aliases.push(t); };
  if (explicit) { add(data.code); add(data.material_code); add(data.sku); add(data.barcode); }
  else { for (const t of splitTokens(data.barcode)) if (!aliases.includes(t)) aliases.push(t); }
  return { code, sku: code, material_code: code, barcode: aliases.join(' ') };
}
/** 规格 / 机型 / 型号 合并（幂等）：spec 为权威列，model 恒等镜像 */
export function normProductSpec(data = {}) {
  const hasSpec = data.spec !== undefined && data.spec !== null;
  const hasModel = data.model !== undefined && data.model !== null;
  if (!hasSpec && !hasModel) return null;
  const spec = String(hasSpec ? data.spec : '').trim();
  const model = String(hasModel ? data.model : '').trim();
  let merged;
  if (spec && model && spec !== model) merged = `${spec} / ${model}`;
  else merged = spec || model;
  return { spec: merged, model: merged };
}
export async function getProduct(db, owner, id) {
  const p = await first(db, `SELECT *, (SELECT COALESCE(SUM(qty),0) FROM inventory WHERE product_id=?) AS total_qty FROM products WHERE id=? AND owner=?`, [id, id, owner]);
  return p ? { ...p, convertRatio: multiRatio(p) } : p;
}
export async function productStockByWarehouse(db, productId) {
  return all(db, `SELECT w.id AS warehouse_id, w.name AS warehouse_name, COALESCE(i.qty,0) AS qty
                  FROM warehouses w LEFT JOIN inventory i ON i.warehouse_id=w.id AND i.product_id=?
                  WHERE w.owner=(SELECT owner FROM products WHERE id=?) ORDER BY w.id`, [productId, productId]);
}
export async function createProduct(db, owner, data) {
  // v3.46 字段统一：商品编码三合一（sku = material_code = 商品编码），规格机型型号二合一
  const ncode = normProductCode(data);
  const nspec = normProductSpec(data) || { spec: '', model: '' };
  // 整机商品(machine_model_id)：校验机型存在且未被其它整机商品占用
  const mmid = data.machine_model_id ? Number(data.machine_model_id) : null;
  if (mmid) {
    const mdl = await first(db, `SELECT id FROM machine_models WHERE id=? AND owner=?`, [mmid, owner]);
    if (!mdl) return { error: 'model_not_found' };
    const dup = await first(db, `SELECT id FROM products WHERE owner=? AND machine_model_id=? AND id<>0`, [owner, mmid]);
    if (dup) return { error: 'model_dup' };
  }
  const r = await run(db,
    `INSERT INTO products(owner,sku,name,category_id,spec,unit,cost_price,sale_price,image_key,barcode,safety_stock,retail_price,wholesale_price,min_sale_price,max_stock,big_unit,big_ratio,material_code,model,note,track_batch,shelf_life_days,expire_warn_days,machine_model_id,serial_tracked,warranty_months,attrs,barcodes,enabled,created_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [owner, ncode.sku, data.name, data.category_id || null, nspec.spec, data.unit || '个',
     data.cost_price || 0, data.sale_price || 0, data.image_key || null, ncode.barcode, data.safety_stock || 0,
     data.retail_price || 0, data.wholesale_price || 0, data.min_sale_price || 0, data.max_stock || 0,
     data.big_unit || '', data.big_ratio || 1, ncode.material_code, nspec.model, data.note || '',
     data.track_batch ? 1 : 0, Number(data.shelf_life_days || 0), Number(data.expire_warn_days || 30), mmid,
     data.serial_tracked ? 1 : 0, Number(data.warranty_months || 0),
     JSON.stringify(data.attrs || []), JSON.stringify(data.barcodes || []),
     data.enabled === 0 ? 0 : 1, Date.now()]);
  await bumpRevision(db, owner);
  return lid(r);
}
// 扫码/条码精确查商品（v3.46 统一后覆盖全部编码来源）：商品编码(sku/material_code) /
// 条码别名（barcode 可能多值空格分隔，故用「两侧补空格 + LIKE」做整词匹配，避免前缀误命中）。
export async function findProductByCode(db, owner, code) {
  const c = String(code || '').trim();
  if (!c) return null;
  // 命中优先级阶梯（同一条码可能被多件商品声明为别名时的确定性裁决）：
  //   ① barcode 列「整体等于」扫码值 —— 该件把此值当唯一主条码，语义最强
  //   ② material_code/sku 精确等于 —— 扫的正是商品编码本身
  //   ③ 别名整词命中 —— 再按 barcode 串长度升序（别名越少越专属，避免"别名大户"吸走扫码）
  //   ④ 同分并列时按 id 升序，保证同一输入永远返回同一件（不随查询计划漂移）
  // v3.87 现场开单护栏：① 停用(enabled=0)与已软删商品不再被扫码命中——035 迁移原文即
  // 「停用不可开单/不可选」，此前只做了下拉筛选，扫码/顶栏速查两条路径一直能绕过；
  // ② total_qty 子查询必须带 owner，否则同 product_id 的其它账套库存会被算进本账套（跨账套串数）。
  // COALESCE(enabled,1) 兼容 035 之前写入、未显式赋值的历史行；deleted_at 由 037 加入，默认 NULL。
  return first(db,
    `SELECT p.*, (SELECT COALESCE(SUM(qty),0) FROM inventory i WHERE i.product_id=p.id AND i.owner=p.owner) AS total_qty
     FROM products p WHERE p.owner=? AND COALESCE(p.enabled,1)=1 AND p.deleted_at IS NULL
       AND (p.barcode=? OR p.sku=? OR p.material_code=?
       OR (' '||TRIM(COALESCE(p.barcode,''))||' ') LIKE ?)
     ORDER BY (TRIM(COALESCE(p.barcode,''))=?) DESC, (p.material_code=?) DESC,
              LENGTH(TRIM(COALESCE(p.barcode,''))) ASC, p.id ASC
     LIMIT 1`,
    [owner, c, c, c, `% ${c} %`, c, c]);
}
export async function updateProduct(db, owner, id, data) {
  const fields = [];
  const params = [];
  // v3.46 字段统一：只要本次改到了编码/条码任一来源，就整体重算三列（保证恒不同步漂移）
  if ('code' in data || 'sku' in data || 'material_code' in data || 'barcode' in data) {
    // 编辑态：未显式传编码来源时，用库中现值兜底，避免把编码冲成空
    const cur = await first(db, `SELECT sku, material_code, barcode FROM products WHERE id=? AND owner=?`, [id, owner]);
    const src = {};
    for (const k of ['code', 'sku', 'material_code', 'barcode']) {
      src[k] = (data[k] === undefined && cur) ? cur[k] : data[k];
    }
    Object.assign(data, normProductCode(src));
  }
  // v3.46 字段统一：规格 / 机型 / 型号 合并（spec 权威，model 镜像）
  if ('spec' in data || 'model' in data) {
    const cur = await first(db, `SELECT spec, model FROM products WHERE id=? AND owner=?`, [id, owner]);
    const nspec = normProductSpec({
      spec: data.spec === undefined && cur ? cur.spec : data.spec,
      model: data.model === undefined && cur ? cur.model : data.model,
    });
    if (nspec) Object.assign(data, nspec);
  }
  // 整机商品绑定机型(machine_model_id)：校验机型存在且未被其它整机商品占用；空/null/0 视为解绑
  if ('machine_model_id' in data) {
    const mmid = data.machine_model_id ? Number(data.machine_model_id) : null;
    if (mmid) {
      const mdl = await first(db, `SELECT id FROM machine_models WHERE id=? AND owner=?`, [mmid, owner]);
      if (!mdl) return { error: 'model_not_found' };
      const dup = await first(db, `SELECT id FROM products WHERE owner=? AND machine_model_id=? AND id<>?`, [owner, mmid, id]);
      if (dup) return { error: 'model_dup' };
    }
    data.machine_model_id = mmid;
  }
  // v3.49 序列号开关与质保月数：强制数值化，避免前端传 "1"/"" 造成 INTEGER 列类型漂移
  if ('serial_tracked' in data) data.serial_tracked = data.serial_tracked ? 1 : 0;
  if ('warranty_months' in data) data.warranty_months = Number(data.warranty_months || 0);
  // v3.82：v3.74 商品启停建了列、做了筛选，却漏了写入白名单 → PUT 永远静默丢弃 enabled。
  if ('enabled' in data) data.enabled = data.enabled ? 1 : 0;
  for (const k of ['enabled','sku','name','category_id','spec','unit','cost_price','sale_price','image_key','barcode','safety_stock','retail_price','wholesale_price','min_sale_price','max_stock','big_unit','big_ratio','material_code','model','note','track_batch','shelf_life_days','expire_warn_days','machine_model_id','serial_tracked','warranty_months','attrs','barcodes']) {
    if (k in data) { fields.push(`${k}=?`); params.push(k === 'attrs' || k === 'barcodes' ? JSON.stringify(data[k] || []) : data[k]); }
  }
  if (!fields.length) return;
  params.push(id, owner);
  await run(db, `UPDATE products SET ${fields.join(',')} WHERE id=? AND owner=?`, params);
  await bumpRevision(db, owner);
}
export async function deleteProduct(db, owner, id) {
  // 若商品已被销售/采购/调拨/退货明细引用（历史台账，无 owner），不可物理删除 → 返回 in_use
  // 且不得清理其库存/流水/档价（历史数据仍须保留，避免误删）
  const refTables = ['sales_items', 'purchase_items', 'transfer_items', 'sales_return_items', 'purchase_return_items'];
  let used = false;
  for (const tb of refTables) {
    const hit = await first(db, `SELECT 1 AS u FROM ${tb} WHERE product_id=? LIMIT 1`, [id]);
    if (hit) { used = true; break; }
  }
  if (used) return { error: 'in_use' };
  // 无引用：级联清理本商品的非历史库存类数据（owner 隔离），再物理删除商品
  await run(db, `DELETE FROM stock_logs WHERE owner=? AND product_id=?`, [owner, id]);
  await run(db, `DELETE FROM inventory WHERE owner=? AND product_id=?`, [owner, id]);
  await run(db, `DELETE FROM product_prices WHERE owner=? AND product_id=?`, [owner, id]);
  await run(db, `DELETE FROM batch_moves WHERE owner=? AND product_id=?`, [owner, id]);
  await run(db, `DELETE FROM product_batches WHERE owner=? AND product_id=?`, [owner, id]);
  await run(db, `DELETE FROM product_model_fit WHERE owner=? AND product_id=?`, [owner, id]);
  await run(db, `DELETE FROM products WHERE id=? AND owner=?`, [id, owner]);
  await bumpRevision(db, owner);
  return { ok: true };
}

// ---------- 供应商 / 客户 ----------
// 客户支持绑定价格等级(tier_id，仅 customers 表有该列)；供应商保持原样。
export const listParties = (db, table, owner) =>
  table === 'customers'
    ? all(db, `SELECT c.*, pt.name AS tier_name FROM customers c LEFT JOIN price_tiers pt ON pt.id=c.tier_id WHERE c.owner=? AND c.deleted_at IS NULL ORDER BY c.id`, [owner])   // 037 回收站：过滤已删除
    : all(db, `SELECT * FROM ${table} WHERE owner=? AND deleted_at IS NULL ORDER BY id`, [owner]);
// 往来单位同名保护：创建/改名时拦截重名，避免同一客户被重复建号，
// 进而把同一笔业务拆到两个客户 id 上，污染 RFM 分层、应收账龄与客户统计口径。
// excludeId：编辑自身时排除自己；仅统计未删除记录（回收站内同名不算冲突）。
export async function findPartyByName(db, table, owner, name, excludeId = 0) {
  const nm = String(name == null ? '' : name).trim();
  if (!nm) return null;
  return first(db, `SELECT id FROM ${table} WHERE owner=? AND name=? AND deleted_at IS NULL AND id<>?`, [owner, nm, Number(excludeId) || 0]);
}
export async function createParty(db, table, owner, data) {
  const isCus = table === 'customers';
  const r = await run(db,
    isCus
      ? `INSERT INTO ${table}(owner,name,contact,phone,note,address,tier_id,credit_limit) VALUES(?,?,?,?,?,?,?,?)`
      : `INSERT INTO ${table}(owner,name,contact,phone,note,address,credit_limit) VALUES(?,?,?,?,?,?,?)`,
    isCus ? [owner, data.name, data.contact || '', data.phone || '', data.note || '', data.address || '', data.tier_id || null, Number(data.credit_limit) || 0]
          : [owner, data.name, data.contact || '', data.phone || '', data.note || '', data.address || '', Number(data.credit_limit) || 0]);
  await bumpRevision(db, owner);
  return lid(r);
}
export async function updateParty(db, table, owner, id, data) {
  const isCus = table === 'customers';
  await run(db,
    isCus
      ? `UPDATE ${table} SET name=?, contact=?, phone=?, note=?, address=?, tier_id=?, credit_limit=? WHERE id=? AND owner=?`
      : `UPDATE ${table} SET name=?, contact=?, phone=?, note=?, address=?, credit_limit=? WHERE id=? AND owner=?`,
    isCus ? [data.name, data.contact || '', data.phone || '', data.note || '', data.address || '', data.tier_id || null, Number(data.credit_limit) || 0, id, owner]
          : [data.name, data.contact || '', data.phone || '', data.note || '', data.address || '', Number(data.credit_limit) || 0, id, owner]);
  await bumpRevision(db, owner);
}
export async function deleteParty(db, table, owner, id) {
  await run(db, `DELETE FROM ${table} WHERE id=? AND owner=?`, [id, owner]);
  await bumpRevision(db, owner);
}
// 客户详情（含价格等级名 + 该客户价目快照）；非客户表返回裸行
export async function getPartyProfile(db, table, owner, id) {
  if (table === 'customers') {
    const row = await first(db, `SELECT c.*, pt.name AS tier_name FROM customers c LEFT JOIN price_tiers pt ON pt.id=c.tier_id WHERE c.id=? AND c.owner=?`, [id, owner]);
    if (!row) return null;
    // v3.112：prices.map 由「纯档价」升级为「该客户生效价」（专属价覆盖档价）。
    // 字段名不变 ⇒ Web / 小程序 / 安卓三端零改动自动受益；tier_map/custom_map/sources 供审计。
    const pm = await customerEffectivePriceMap(db, owner, id);
    return { ...row, prices: pm };
  }
  return first(db, `SELECT * FROM ${table} WHERE id=? AND owner=?`, [id, owner]);
}

// ---------- 销售价目表（价格带 v1.6）----------
export async function listPriceTiers(db, owner) {
  return all(db,
    `SELECT t.id, t.name, t.sort, t.created_at,
            (SELECT COUNT(*) FROM customers c WHERE c.tier_id=t.id) AS customer_count
     FROM price_tiers t WHERE t.owner=? ORDER BY t.sort, t.id`, [owner]);
}
export async function createPriceTier(db, owner, name, sort = 0) {
  // 同级同名防重
  const dup = await first(db, `SELECT id FROM price_tiers WHERE owner=? AND name=?`, [owner, name]);
  if (dup) return { error: 'duplicate', id: dup.id };
  const r = await run(db, `INSERT INTO price_tiers(owner,name,sort,created_at) VALUES(?,?,?,?)`, [owner, name, sort || 0, Date.now()]);
  await bumpRevision(db, owner);
  return { id: lid(r) };
}
export async function updatePriceTier(db, owner, id, { name, sort }) {
  await run(db, `UPDATE price_tiers SET name=?, sort=? WHERE id=? AND owner=?`, [name, sort || 0, id, owner]);
  await bumpRevision(db, owner);
}
export async function deletePriceTier(db, owner, id) {
  // 删除等级：解除客户绑定 + 清档价
  await run(db, `UPDATE customers SET tier_id=NULL WHERE tier_id=? AND owner=?`, [id, owner]);
  await run(db, `DELETE FROM product_prices WHERE tier_id=? AND owner=?`, [id, owner]);
  await run(db, `DELETE FROM price_tiers WHERE id=? AND owner=?`, [id, owner]);
  await bumpRevision(db, owner);
}
// 某等级对某商品的档价：0/无则回落默认售价
export async function priceFor(db, owner, tierId, productId) {
  const p = await first(db,
    `SELECT pp.price, (SELECT sale_price FROM products WHERE id=? AND owner=?) AS fallback
     FROM product_prices pp WHERE pp.owner=? AND pp.tier_id=? AND pp.product_id=?`,
    [productId, owner, owner, tierId, productId]);
  // 无档价记录：回落默认售价（与 customerPriceMap 的 COALESCE 语义一致）
  if (!p) {
    const s = await first(db, `SELECT sale_price FROM products WHERE id=? AND owner=?`, [productId, owner]);
    return Number((s && s.sale_price) || 0);
  }
  const v = Number(p.price);
  return v > 0 ? v : Number(p.fallback || 0);
}
// 某客户(按 tier)对各商品的价目快照 map:{product_id: price}；供开单自动带价/展示
export async function customerPriceMap(db, owner, customerId) {
  const c = await first(db, `SELECT c.tier_id, c.name AS customer_name FROM customers c WHERE c.id=? AND c.owner=?`, [customerId, owner]);
  if (!c || !c.tier_id) return { customer_id: customerId, customer_name: c ? c.customer_name : '', tier_id: null, map: {} };
  const rows = await all(db,
    `SELECT p.id AS product_id, p.name, p.sale_price,
            COALESCE((SELECT pp.price FROM product_prices pp WHERE pp.product_id=p.id AND pp.tier_id=?) , p.sale_price) AS tier_price
     FROM products p WHERE p.owner=? ORDER BY p.name`,
    [c.tier_id, owner]);
  const map = {};
  for (const r of rows) map[r.product_id] = Number(r.tier_price || 0);
  return { customer_id: customerId, customer_name: c.customer_name, tier_id: c.tier_id, map };
}
// 设某商品在若干等级的价格：prices = [{tier_id, price}]
export async function setProductTierPrices(db, owner, productId, prices) {
  const stmts = [];
  for (const { tier_id, price } of (prices || [])) {
    if (!tier_id) continue;
    const v = Number(price) || 0;
    stmts.push(db.prepare(
      `INSERT INTO product_prices(owner,product_id,tier_id,price) VALUES(?,?,?,?)
       ON CONFLICT(owner,product_id,tier_id) DO UPDATE SET price=excluded.price`)
      .bind(owner, productId, tier_id, v));
  }
  if (stmts.length) await db.batch(stmts);
  await bumpRevision(db, owner);
  return { ok: true };
}
// 整档批量调价：把某等级所有商品价统一设为「默认售价×factor」或「绝对覆盖乘子」；
// mode='factor' 用 base*factor；mode='set' 用 base+delta。落库后默认售价改档价即刷新。
export async function batchPriceTier(db, owner, tierId, { mode = 'factor', factor = 1, delta = 0 }) {
  // 先为该等级每个有默认售价的商品生成/更新档价（覆盖规则由 mode 决定）
  const prods = await all(db, `SELECT id, sale_price FROM products WHERE owner=? AND sale_price>0`, [owner]);
  const stmts = [];
  for (const p of prods) {
    const base = Number(p.sale_price) || 0;
    let target = 0;
    if (mode === 'factor') target = +(base * Number(factor)).toFixed(2);
    else if (mode === 'set') target = +(base + Number(delta)).toFixed(2);
    if (target <= 0) continue;
    stmts.push(db.prepare(
      `INSERT INTO product_prices(owner,product_id,tier_id,price) VALUES(?,?,?,?)
       ON CONFLICT(owner,product_id,tier_id) DO UPDATE SET price=excluded.price`)
      .bind(owner, p.id, tierId, target));
  }
  if (stmts.length) await db.batch(stmts);
  await bumpRevision(db, owner);
  return { ok: true, updated: stmts.length };
}
// 价目总表：每商品各档价(供价格管理页网格)
export async function priceGrid(db, owner, { page = 1, pageSize = 200, q = '' } = {}) {
  const tiers = await all(db, `SELECT id, name FROM price_tiers WHERE owner=? ORDER BY sort, id`, [owner]);
  const where = ['p.owner = ?']; const params = [owner];
  if (q) { where.push('(p.name LIKE ? OR p.sku LIKE ? OR p.material_code LIKE ? OR p.barcode LIKE ? OR p.spec LIKE ?)'); const l = `%${q}%`; params.push(l, l, l, l, l); }
  const rows = await all(db,
    `SELECT p.id, p.name, p.sku, p.unit, p.sale_price
     FROM products p WHERE ${where.join(' AND ')} ORDER BY p.name LIMIT ? OFFSET ?`,
    [...params, pageSize, (page - 1) * pageSize]);
  // 拉该页商品的各档价
  const ids = rows.map(r => r.id);
  let priceMap = {}; // product_id -> {tier_id: price}
  if (ids.length) {
    const ph = ids.map(() => '?').join(',');
    const pp = await all(db,
      `SELECT product_id, tier_id, price FROM product_prices WHERE owner=? AND product_id IN (${ph})`,
      [owner, ...ids]);
    for (const r of pp) { (priceMap[r.product_id] = priceMap[r.product_id] || {})[r.tier_id] = Number(r.price); }
  }
  const items = rows.map(r => ({ ...r, tier_prices: priceMap[r.id] || {} }));
  return { rows: items, tiers, page, pageSize };
}

// ---------- 库存 ----------
export async function listInventory(db, owner, { warehouseId, lowStock, highStock, q, page = 1, pageSize = 50 } = {}) {
  const where = ['p.owner = ?'];
  const params = [owner];
  if (warehouseId) { where.push('p.id IN (SELECT product_id FROM inventory WHERE warehouse_id=? AND owner=?)'); params.push(warehouseId, owner); }
  if (q) { where.push('(p.name LIKE ? OR p.sku LIKE ? OR p.material_code LIKE ? OR p.barcode LIKE ? OR p.spec LIKE ?)'); const like = `%${q}%`; params.push(like, like, like, like, like); }
  // v3.44：库存聚合按「owner（+当前仓库）」口径，避免跨账套计数、并让仓库筛选下的低库存判断与所选仓一致
  const aggSql = warehouseId
    ? '(SELECT COALESCE(SUM(qty),0) FROM inventory WHERE owner=? AND product_id=p.id AND warehouse_id=?)'
    : '(SELECT COALESCE(SUM(qty),0) FROM inventory WHERE owner=? AND product_id=p.id)';
  const aggParams = warehouseId ? [owner, warehouseId] : [owner];
  // 低库存筛选：同 listProducts，cannot HAVING without GROUP BY
  if (lowStock) { where.push(`${aggSql} <= p.safety_stock`); params.push(...aggParams); }
  // 高库存筛选：设置过库存上限(max_stock>0)且当前库存 >= 上限
  if (highStock) { where.push(`p.max_stock > 0 AND ${aggSql} >= p.max_stock`); params.push(...aggParams); }
  const baseSql = `SELECT p.id, p.name, p.sku, p.unit, p.sale_price, p.cost_price, p.safety_stock, p.max_stock,
                    ${aggSql} AS total_qty
             FROM products p WHERE ${where.join(' AND ')}`;
  const allParams = [...aggParams, ...params];
  const rows = await all(db, `${baseSql} ORDER BY p.name LIMIT ? OFFSET ?`,
    [...allParams, pageSize, (page - 1) * pageSize]);
  // v3.44 汇总条：同筛选口径下的品类/总件数/库存成本金额/缺货/偏低（不受分页影响）
  const agg = await first(db,
    `SELECT COUNT(*) AS kinds,
            COALESCE(SUM(total_qty),0) AS qty,
            COALESCE(SUM(total_qty * cost_price),0) AS value,
            COALESCE(SUM(CASE WHEN total_qty <= 0 THEN 1 ELSE 0 END),0) AS out_cnt,
            COALESCE(SUM(CASE WHEN total_qty < 0 THEN 1 ELSE 0 END),0) AS neg_cnt,
            COALESCE(SUM(CASE WHEN total_qty > 0 AND total_qty <= safety_stock THEN 1 ELSE 0 END),0) AS low_cnt,
            COALESCE(SUM(CASE WHEN max_stock > 0 AND total_qty >= max_stock THEN 1 ELSE 0 END),0) AS high_cnt
       FROM (${baseSql}) t`, allParams) || {};
  const summary = {
    kinds: Number(agg.kinds || 0),
    qty: Number(agg.qty || 0),
    value: Number(agg.value || 0),
    out_cnt: Number(agg.out_cnt || 0),
    neg_cnt: Number(agg.neg_cnt || 0),
    low_cnt: Number(agg.low_cnt || 0),
    high_cnt: Number(agg.high_cnt || 0),
  };
  return { rows, page, pageSize, total: summary.kinds, summary };
}
// 库存调整：直接改 inventory.qty。若商品启用批次(track_batch=1)，必须同步维护批次，保持
//   「该仓 inventory.qty == Σ product_batches.qty(同仓)」自洽，避免批次台账与总库存漂移。
//   delta>0 → 计入调整/盘点批；delta<0 → FEFO 出批(含已过期，盘亏/报废可把过期清零)。
// 判断某商品是否启用批次/效期管理
async function isBatchProduct(db, owner, productId) {
  const p = await first(db, `SELECT track_batch FROM products WHERE id=? AND owner=?`, [productId, owner]);
  return !!(p && Number(p.track_batch) === 1);
}

// 批次差额自洽：对一个批次商品在该仓执行 ±delta，同步维护 inventory + product_batches + 流水 + batch_moves。
//  - delta>0（盘盈/盘多/调整入）→ 计入一个通用批（默认 '盘点调整'，可传 batchNo；cost 取商品当前成本）；
//  - delta<0（盘亏/盘少/调整出）→ FEFO 出批（含已过期，允许把过期/临期报废清账）。
// 返回 { ok, warning }；warning 表示批次记录不足以覆盖负差（库存已按实盘下调，剩余批次差额需人工核对）。
async function reconcileBatchDelta(db, owner, productId, warehouseId, delta, refType, refId, { batchNo = '', note = '', allowExpired = true, cost } = {}) {
  const d = Number(delta || 0);
  if (!d) return { ok: true, warning: null };
  const now = Date.now();
  if (d > 0) {
    const p = await first(db, `SELECT cost_price FROM products WHERE id=? AND owner=?`, [productId, owner]);
    const pc = Number(cost || (p ? p.cost_price : 0)) || 0;
    const no = String(batchNo || '').trim() || (refType === 'stocktake' ? '盘点盘盈' : '库存调整');
    const bid = await addBatchStock(db, owner, { productId, warehouseId, batchNo: no, qty: d, cost: pc, refType, refId: refId || 0, note: note || '' });
    await run(db, `INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)
      ON CONFLICT(owner,product_id,warehouse_id) DO UPDATE SET qty = qty + ?`, [owner, productId, warehouseId, d, d]);
    await run(db, `INSERT INTO stock_logs(owner,product_id,warehouse_id,type,qty_change,ref_id,created_at) VALUES(?,?,?,?,?,?,?)`,
      [owner, productId, warehouseId, refType, d, refId || 0, now]);
    return { ok: true, warning: null, batch_id: bid };
  }
  // 负差：先 FEFO 扣（含已过期）
  const need = -d;
  const { shortage } = await consumeBatchesFefo(db, owner, productId, warehouseId, need, refType, refId, { allowExpired });
  let warning = null;
  if (shortage > 0) {
    // 批次记录不足以覆盖该负差（既有漂移 / 批次残缺）：仍按实盘下调库存（实盘为物理真值），
    // 并把仍剩的批次差额在「库存调整」批上做一次抹平，避免批次总数虚高。
    // 做法：若该仓其余批总量充足则按剩余可清零批次抹平；否则保留 warning 供人工核对。
    const remain = await first(db,
      `SELECT COALESCE(SUM(qty),0) AS q FROM product_batches WHERE owner=? AND product_id=? AND warehouse_id=? AND qty>0 AND status=1`,
      [owner, productId, warehouseId]);
    const rq = Number(remain && remain.q || 0);
    if (rq > 0) {
      const rm = Math.min(shortage, rq);
      await consumeBatchesFefo(db, owner, productId, warehouseId, rm, refType, refId, { allowExpired: true });
      const still = Math.round((shortage - rm) * 1000000) / 1000000;
      if (still > 0.0001) warning = '批次记录与实盘存在差额，请到批次台账核对';
    } else {
      warning = '批次记录不足，请到批次台账核对';
    }
  }
  await run(db, `INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)
    ON CONFLICT(owner,product_id,warehouse_id) DO UPDATE SET qty = qty + ?`, [owner, productId, warehouseId, d, d]);
  await run(db, `INSERT INTO stock_logs(owner,product_id,warehouse_id,type,qty_change,ref_id,created_at) VALUES(?,?,?,?,?,?,?)`,
    [owner, productId, warehouseId, refType, d, refId || 0, now]);
  return { ok: true, warning };
}

// 批次跨仓调拨：把 from_wh 的具体批次(按 FEFO 顺序)整体搬到 to_wh，保持 批号/到期日/成本 一致。
// 目标仓需新批次时须先执行 INSERT 拿到 id 才能写 batch_moves，故本函数自执行(与 addBatchStock 同语义)。
// 返回 { ok, moved, shortage }。
async function transferBatchPool(db, owner, productId, fromWh, toWh, qty) {
  let need = Number(qty || 0);
  const moved = [];
  if (need <= 0) return { ok: true, moved, shortage: 0 };
  const rows = await all(db,
    `SELECT * FROM product_batches WHERE owner=? AND product_id=? AND warehouse_id=? AND qty>0 AND status=1
     AND (expire_at IS NULL OR expire_at='' OR expire_at >= date('now','+8 hours'))
     ORDER BY (expire_at IS NULL OR expire_at='') ASC, expire_at ASC, id ASC`, [owner, productId, fromWh]);
  const now = Date.now();
  const stmts = [];
  for (const b of rows) {
    if (need <= 0) break;
    const take = Math.min(need, Number(b.qty || 0));
    if (take <= 0) continue;
    stmts.push(db.prepare(`UPDATE product_batches SET qty=qty-?, updated_at=? WHERE id=? AND owner=?`).bind(take, now, b.id, owner));
    stmts.push(db.prepare(`INSERT INTO batch_moves(owner,batch_id,product_id,warehouse_id,qty_change,ref_type,ref_id,created_at) VALUES(?,?,?,?,?,?,?,?)`)
      .bind(owner, b.id, productId, fromWh, -take, 'transfer_out', 0, now));
    const dst = await first(db,
      `SELECT * FROM product_batches WHERE owner=? AND product_id=? AND warehouse_id=? AND batch_no=? AND IFNULL(expire_at,'')=? LIMIT 1`,
      [owner, productId, toWh, String(b.batch_no || '').trim(), String(b.expire_at || '').trim()]);
    if (dst) {
      const nq = Number(dst.qty || 0) + take;
      const nc = nq > 0 ? Math.round(((Number(dst.qty || 0) * Number(dst.cost || 0) + take * Number(b.cost || 0)) / nq) * 10000) / 10000 : Number(b.cost || 0);
      stmts.push(db.prepare(`UPDATE product_batches SET qty=?, cost=?, status=1, updated_at=? WHERE id=? AND owner=?`).bind(nq, nc, now, dst.id, owner));
      stmts.push(db.prepare(`INSERT INTO batch_moves(owner,batch_id,product_id,warehouse_id,qty_change,ref_type,ref_id,created_at) VALUES(?,?,?,?,?,?,?,?)`)
        .bind(owner, dst.id, productId, toWh, take, 'transfer_in', 0, now));
      moved.push({ batch_id: dst.id, batch_no: b.batch_no, expire_at: b.expire_at, qty: take, cost: Number(b.cost || 0) });
    } else {
      const ir = await run(db,
        `INSERT INTO product_batches(owner,product_id,warehouse_id,batch_no,produced_at,expire_at,qty,cost,status,note,created_at,updated_at)
         VALUES(?,?,?,?,?,?,?,?,1,?,?,?)`,
        [owner, productId, toWh, String(b.batch_no || '').trim() || null, String(b.produced_at || '').trim() || null, String(b.expire_at || '').trim() || null,
         take, Number(b.cost || 0), '', now, now]);
      const dstId = lid(ir);
      stmts.push(db.prepare(`INSERT INTO batch_moves(owner,batch_id,product_id,warehouse_id,qty_change,ref_type,ref_id,created_at) VALUES(?,?,?,?,?,?,?,?)`)
        .bind(owner, dstId, productId, toWh, take, 'transfer_in', 0, now));
      moved.push({ batch_id: dstId, batch_no: b.batch_no, expire_at: b.expire_at, qty: take, cost: Number(b.cost || 0) });
    }
    need = Math.round((need - take) * 1000000) / 1000000;
  }
  if (stmts.length) await db.batch(stmts);
  return { ok: true, moved, shortage: need > 0 ? need : 0 };
}

export async function adjustInventory(db, owner, productId, warehouseId, delta, note = '', opts = {}) {
  const d = Number(delta || 0);
  if (!d) return { ok: true };
  const isBatch = await isBatchProduct(db, owner, productId);
  if (isBatch && !opts.noBatch) {
    // 已启用批次的商品：仅当该仓已有批次行时才同步维护批次（日常调库保持批次自洽）；
    // 若尚无任何批次（历史期初建账阶段），保持旧语义只改 inventory，交由「补建初始批次」统一 INIT。
    const hasAny = await first(db,
      `SELECT 1 AS x FROM product_batches WHERE owner=? AND product_id=? AND warehouse_id=? LIMIT 1`,
      [owner, productId, warehouseId]);
    if (hasAny) {
      const batchNo = opts.batchNo || String(note || '').trim();
      const res = await reconcileBatchDelta(db, owner, productId, warehouseId, d, 'adjust', 0, { batchNo, note: note || '' });
      if (res.warning) return { ok: true, warning: res.warning };
      return { ok: true, batch: true };
    }
  }
  await db.batch([
    db.prepare(`INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)
                ON CONFLICT(owner,product_id,warehouse_id) DO UPDATE SET qty = qty + ?`)
      .bind(owner, productId, warehouseId, d, d),
    db.prepare(`INSERT INTO stock_logs(owner,product_id,warehouse_id,type,qty_change,ref_id,created_at) VALUES(?,?,?,?,?,0,?)`)
      .bind(owner, productId, warehouseId, 'adjust', d, Date.now()),
  ]);
  await bumpRevision(db, owner);
  return { ok: true };
}

// ---------- 批次与保质期（v3.0）----------
// 设计：商品 track_batch=1 才启用。未启用时所有既有流程完全不变（向后兼容）。
// 入库：采购确认时按 (商品+仓库+批号+到期日) 建批或加批，成本按批内移动加权。
// 出库：销售确认时按到期日升序（FEFO，快过期的先出）自动扣批，并留 batch_moves 流水可追溯。
const DAY_MS = 86400000;

// 时间戳 → 中国时区日期串 YYYY-MM-DD（生产日期+保质期推算到期日时用）
export function cnDateStr(ts) {
  return new Date(Number(ts) + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

// 中国时区当天 00:00 的 UTC 时间戳（避免 UTC 与本地日期错位一天）
export function cnDayStart(ts = Date.now()) {
  const off = 8 * 3600 * 1000;
  return Math.floor((Number(ts) + off) / DAY_MS) * DAY_MS - off;
}
// 剩余天数：无到期日返回 null
export function batchDaysLeft(expireAt, nowTs = Date.now()) {
  const s = String(expireAt || '').trim();
  if (!s) return null;
  const t = Date.parse(`${s}T00:00:00+08:00`);
  if (!isFinite(t)) return null;
  return Math.round((t - cnDayStart(nowTs)) / DAY_MS);
}
// 分桶：expired(已过期) / d7 / d30 / d90 / ok(>90天) / none(无到期日)
export function batchStatusOf(expireAt, nowTs = Date.now()) {
  const d = batchDaysLeft(expireAt, nowTs);
  if (d === null) return 'none';
  if (d < 0) return 'expired';
  if (d <= 7) return 'd7';
  if (d <= 30) return 'd30';
  if (d <= 90) return 'd90';
  return 'ok';
}
export const BATCH_STATUS_LABEL = { expired: '已过期', d7: '7天内到期', d30: '30天内到期', d90: '90天内到期', ok: '正常', none: '无到期日' };

// 批次台账
export async function listBatches(db, owner, { productId, warehouseId, q = '', status = '', onlyPositive = false, page = 1, pageSize = 50 } = {}) {
  const where = ['b.owner = ?'];
  const params = [owner];
  if (productId) { where.push('b.product_id = ?'); params.push(productId); }
  if (warehouseId) { where.push('b.warehouse_id = ?'); params.push(warehouseId); }
  if (q) { where.push('(p.name LIKE ? OR b.batch_no LIKE ? OR p.sku LIKE ? OR p.material_code LIKE ? OR p.barcode LIKE ?)'); const l = `%${q}%`; params.push(l, l, l, l, l); }
  if (onlyPositive) where.push('b.qty > 0');
  if (status === 'expired') where.push(`(b.expire_at IS NOT NULL AND b.expire_at<>'' AND b.expire_at < date('now','+8 hours'))`);
  if (status === 'active') where.push(`(b.expire_at IS NULL OR b.expire_at='' OR b.expire_at >= date('now','+8 hours'))`);
  if (status === 'soon30') where.push(`(b.expire_at IS NOT NULL AND b.expire_at<>'' AND b.expire_at <= date('now','+38 hours'))`);
  const rows = await all(db,
    `SELECT b.*, p.name AS product_name, p.sku, p.unit, p.cost_price AS cur_cost, p.track_batch,
            w.name AS warehouse_name
     FROM product_batches b
     JOIN products p ON p.id=b.product_id
     LEFT JOIN warehouses w ON w.id=b.warehouse_id
     WHERE ${where.join(' AND ')}
     ORDER BY (b.expire_at IS NULL OR b.expire_at='') ASC, b.expire_at ASC, b.id DESC
     LIMIT ? OFFSET ?`,
    [...params, pageSize, (page - 1) * pageSize]);
  const now = Date.now();
  return {
    rows: rows.map(r => ({
      ...r,
      days_left: batchDaysLeft(r.expire_at, now),
      status_key: batchStatusOf(r.expire_at, now),
      status_label: BATCH_STATUS_LABEL[batchStatusOf(r.expire_at, now)],
      amount: Number((Number(r.qty || 0) * Number(r.cost || 0)).toFixed(2)),
    })),
    page, pageSize,
  };
}

// 临期/过期预警汇总（只统计 qty>0 的在库批次）
export async function batchExpiring(db, owner, { days = 30, limit = 200 } = {}) {
  const rows = await all(db,
    `SELECT b.*, p.name AS product_name, p.sku, p.unit, p.expire_warn_days, p.track_batch,
            w.name AS warehouse_name
     FROM product_batches b
     JOIN products p ON p.id=b.product_id
     LEFT JOIN warehouses w ON w.id=b.warehouse_id
     WHERE b.owner=? AND b.qty>0
     ORDER BY (b.expire_at IS NULL OR b.expire_at='') ASC, b.expire_at ASC, b.id ASC
     LIMIT ?`, [owner, limit]);
  const now = Date.now();
  const buckets = { expired: [], d7: [], d30: [], d90: [], ok: [], none: [] };
  for (const r of rows) {
    const k = batchStatusOf(r.expire_at, now);
    const warn = Number(r.expire_warn_days || 30);
    const d = batchDaysLeft(r.expire_at, now);
    buckets[k].push({
      ...r,
      days_left: d,
      status_key: k,
      status_label: BATCH_STATUS_LABEL[k],
      warn: d !== null && d <= warn,
      amount: Number((Number(r.qty || 0) * Number(r.cost || 0)).toFixed(2)),
    });
  }
  const sum = (arr) => ({
    count: arr.length,
    qty: Number(arr.reduce((s, x) => s + Number(x.qty || 0), 0).toFixed(3)),
    value: Number(arr.reduce((s, x) => s + Number(x.qty || 0) * Number(x.cost || 0), 0).toFixed(2)),
  });
  // days 参数：把 d7/d30/d90 中「剩余天数 <= days」的合并为 alert 列表
  const alert = [...buckets.expired, ...buckets.d7, ...buckets.d30, ...buckets.d90]
    .filter(x => x.days_left !== null && x.days_left <= days)
    .sort((a, b) => (a.days_left ?? 9e9) - (b.days_left ?? 9e9));
  return {
    days, now,
    buckets: {
      expired: sum(buckets.expired), d7: sum(buckets.d7), d30: sum(buckets.d30),
      d90: sum(buckets.d90), ok: sum(buckets.ok), none: sum(buckets.none),
    },
    alert_count: alert.length,
    alert_value: Number(alert.reduce((s, x) => s + Number(x.qty || 0) * Number(x.cost || 0), 0).toFixed(2)),
    rows: alert.slice(0, limit),
  };
}

// 入批（采购入库 / 初始化 / 盘盈）：同 (商品+仓+批号+到期日) 存在则加量并按移动加权更新成本
export async function addBatchStock(db, owner, { productId, warehouseId, batchNo = '', producedAt = '', expireAt = '', qty = 0, cost = 0, refType = 'adjust', refId = null, note = '' }) {
  const q = Number(qty || 0);
  if (!q) return null;
  const no = String(batchNo || '').trim();
  const exp = String(expireAt || '').trim();
  const now = Date.now();
  const ex = await first(db,
    `SELECT * FROM product_batches WHERE owner=? AND product_id=? AND warehouse_id=? AND batch_no=? AND IFNULL(expire_at,'')=? LIMIT 1`,
    [owner, productId, warehouseId, no, exp]);
  let batchId;
  if (ex) {
    batchId = ex.id;
    const oldQty = Number(ex.qty || 0), oldCost = Number(ex.cost || 0);
    const nq = oldQty + q;
    const nc = nq > 0 ? Math.round(((oldQty * oldCost + q * Number(cost || 0)) / nq) * 10000) / 10000 : Number(cost || 0);
    await run(db, `UPDATE product_batches SET qty=?, cost=?, updated_at=?, status=1 WHERE id=? AND owner=?`,
      [nq, nc, now, batchId, owner]);
  } else {
    const r = await run(db,
      `INSERT INTO product_batches(owner,product_id,warehouse_id,batch_no,produced_at,expire_at,qty,cost,status,note,created_at,updated_at)
       VALUES(?,?,?,?,?,?,?,?,1,?,?,?)`,
      [owner, productId, warehouseId, no, String(producedAt || '').trim() || null, exp || null, q, Number(cost || 0), note || '', now, now]);
    batchId = lid(r);
  }
  await run(db,
    `INSERT INTO batch_moves(owner,batch_id,product_id,warehouse_id,qty_change,ref_type,ref_id,created_at) VALUES(?,?,?,?,?,?,?,?)`,
    [owner, batchId, productId, warehouseId, q, refType, refId, now]);
  return batchId;
}

// 出批（销售出库）：FEFO——有到期日的优先出，到期日越早越先；同到期日按 id 升序
export async function consumeBatchesFefo(db, owner, productId, warehouseId, qty, refType = 'sale', refId = null, opts = {}) {
  let need = Number(qty || 0);
  const used = [];
  if (need <= 0) return { used, shortage: 0 };
  // FEFO 只卖「未过期」批次：已过期(expire_at < 今日)默认冻结不出，避免把过期货卖出。
  // 与 listBatches 的 active 语义一致；无到期日的批(散货/常备)照常可出。
  // opts.allowExpired=true 时（盘点盘亏/报废/调整），允许把过期批一并清账。
  const expFilter = opts.allowExpired ? '' : `AND (expire_at IS NULL OR expire_at='' OR expire_at >= date('now','+8 hours'))`;
  const rows = await all(db,
    `SELECT * FROM product_batches WHERE owner=? AND product_id=? AND warehouse_id=? AND qty>0 AND status=1
     ${expFilter}
     ORDER BY (expire_at IS NULL OR expire_at='') ASC, expire_at ASC, id ASC`, [owner, productId, warehouseId]);
  const now = Date.now();
  for (const b of rows) {
    if (need <= 0) break;
    const take = Math.min(need, Number(b.qty || 0));
    if (take <= 0) continue;
    await run(db, `UPDATE product_batches SET qty=qty-?, updated_at=? WHERE id=? AND owner=?`, [take, now, b.id, owner]);
    await run(db,
      `INSERT INTO batch_moves(owner,batch_id,product_id,warehouse_id,qty_change,ref_type,ref_id,created_at) VALUES(?,?,?,?,?,?,?,?)`,
      [owner, b.id, productId, warehouseId, -take, refType, refId, now]);
    used.push({ batch_id: b.id, batch_no: b.batch_no, expire_at: b.expire_at, qty: take, cost: Number(b.cost || 0) });
    need = Math.round((need - take) * 1000000) / 1000000;
  }
  return { used, shortage: need > 0 ? need : 0 };
}

// 批次初始化：把「启用批次但尚未有批次」的现有库存补成初始批次（历史数据平滑接入）
export async function initBatchesFromStock(db, owner, { productId = null } = {}) {
  const pWhere = productId ? ' AND p.id=?' : '';
  const params = [owner];
  if (productId) params.push(productId);
  const prods = await all(db,
    `SELECT p.id, p.cost_price FROM products p WHERE p.owner=? AND p.track_batch=1${pWhere}`, params);
  let created = 0, fixed = 0, skipped = 0;
  const day = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10).replace(/-/g, '');
  for (const p of prods) {
    const invs = await all(db,
      `SELECT warehouse_id, qty FROM inventory WHERE owner=? AND product_id=? AND qty>0`, [owner, p.id]);
    if (!invs.length) { skipped++; continue; }
    for (const inv of invs) {
      const have = await first(db,
        `SELECT COALESCE(SUM(qty),0) AS q FROM product_batches WHERE owner=? AND product_id=? AND warehouse_id=?`,
        [owner, p.id, inv.warehouse_id]);
      const diff = Number(inv.qty || 0) - Number(have?.q || 0);
      if (Math.abs(diff) < 1e-6) { skipped++; continue; }
      if (diff > 0) {
        await addBatchStock(db, owner, {
          productId: p.id, warehouseId: inv.warehouse_id, batchNo: `INIT-${day}`,
          qty: diff, cost: Number(p.cost_price || 0), refType: 'init', refId: null, note: '历史库存初始化',
        });
        created++;
      } else {
        // 批次多于库存（异常/历史漂移）：从到期日最晚的批次倒扣回一致
        let over = -diff;
        const rows = await all(db,
          `SELECT * FROM product_batches WHERE owner=? AND product_id=? AND warehouse_id=? AND qty>0
           ORDER BY (expire_at IS NULL OR expire_at='') DESC, expire_at DESC, id DESC`, [owner, p.id, inv.warehouse_id]);
        for (const b of rows) {
          if (over <= 0) break;
          const take = Math.min(over, Number(b.qty || 0));
          await run(db, `UPDATE product_batches SET qty=qty-?, updated_at=? WHERE id=? AND owner=?`, [take, Date.now(), b.id, owner]);
          await run(db, `INSERT INTO batch_moves(owner,batch_id,product_id,warehouse_id,qty_change,ref_type,ref_id,created_at) VALUES(?,?,?,?,?,?,?,?)`,
            [owner, b.id, p.id, inv.warehouse_id, -take, 'init', null, Date.now()]);
          over -= take; fixed++;
        }
      }
    }
  }
  await bumpRevision(db, owner);
  return { ok: true, created, fixed, skipped, products: prods.length };
}

// 批次追溯：某张单据消耗/产生了哪些批次
export async function traceBatches(db, owner, refType, refId) {
  const rows = await all(db,
    `SELECT m.*, b.batch_no, b.expire_at, b.produced_at, p.name AS product_name, p.unit, w.name AS warehouse_name
     FROM batch_moves m
     LEFT JOIN product_batches b ON b.id=m.batch_id
     LEFT JOIN products p ON p.id=m.product_id
     LEFT JOIN warehouses w ON w.id=m.warehouse_id
     WHERE m.owner=? AND m.ref_type=? AND m.ref_id=? ORDER BY m.id`, [owner, refType, refId]);
  return rows;
}

// ---------- 采购单 ----------
export async function listPurchases(db, owner, { status, page = 1, pageSize = 30 } = {}) {
  const where = ['po.owner = ?', 'po.deleted_at IS NULL'];  // 037 回收站：过滤已删除
  const params = [owner];
  if (status) { where.push('po.status = ?'); params.push(status); }
  const rows = await all(db,
    `SELECT po.*, s.name AS supplier_name, w.name AS warehouse_name,
            mm.name AS machine_model_name
     FROM purchase_orders po
     LEFT JOIN suppliers s ON s.id=po.supplier_id
     LEFT JOIN warehouses w ON w.id=po.warehouse_id
     LEFT JOIN machine_models mm ON mm.id=po.machine_model_id
     WHERE ${where.join(' AND ')} ORDER BY po.id DESC LIMIT ? OFFSET ?`,
    [...params, pageSize, (page - 1) * pageSize]);
  return { rows, page, pageSize };
}
// 单头详情需带往来单位/仓库/机型名（列表页同样依赖），否则前端详情弹窗只能显示「—」
export const getPurchase = (db, id, owner) => first(db,
  `SELECT po.*, s.name AS supplier_name, w.name AS warehouse_name, mm.name AS machine_model_name
   FROM purchase_orders po
   LEFT JOIN suppliers s ON s.id=po.supplier_id
   LEFT JOIN warehouses w ON w.id=po.warehouse_id
   LEFT JOIN machine_models mm ON mm.id=po.machine_model_id
   WHERE po.id=? AND po.owner=?`, [id, owner]);
export const getPurchaseItems = (db, orderId) => all(db, `SELECT pi.*, p.name AS product_name, p.unit AS base_unit, p.big_unit, p.big_ratio FROM purchase_items pi LEFT JOIN products p ON p.id=pi.product_id WHERE pi.order_id=?`, [orderId]);

// 采购入库单打印数据（供应商 + 仓库 + 明细含条码）。owner 隔离。
export async function purchasePrintData(db, owner, id) {
  const o = await first(db,
    `SELECT po.*, w.name AS warehouse_name, w.location AS warehouse_location,
            s.name AS supplier_name, s.contact AS supplier_contact, s.phone AS supplier_phone, s.note AS supplier_note,
            mm.name AS machine_model_name
     FROM purchase_orders po
     LEFT JOIN warehouses w ON w.id=po.warehouse_id
     LEFT JOIN suppliers s ON s.id=po.supplier_id
     LEFT JOIN machine_models mm ON mm.id=po.machine_model_id
     WHERE po.id=? AND po.owner=?`, [id, owner]);
  if (!o) return null;
  const items = await all(db,
    `SELECT pi.product_id, p.name AS product_name, p.unit AS base_unit, p.big_unit, p.big_ratio, p.sku, p.barcode, p.spec, p.material_code, pi.qty, pi.price, pi.unit, (pi.qty*pi.price) AS subtotal
     FROM purchase_items pi LEFT JOIN products p ON p.id=pi.product_id
     WHERE pi.order_id=? ORDER BY pi.id`, [id]);
  let qtyTotal = 0; items.forEach(it => { qtyTotal += Number(it.qty) || 0; });
  return {
    id: o.id, code: o.code, status: o.status, total: Number(o.total),
    settle: Number(o.settle || 0), pay_method: o.pay_method, note: o.note, created_at: o.created_at,
    warehouse_id: o.warehouse_id, warehouse_name: o.warehouse_name, warehouse_location: o.warehouse_location,
    supplier_id: o.supplier_id, supplier_name: o.supplier_name, supplier_contact: o.supplier_contact,
    supplier_phone: o.supplier_phone, supplier_note: o.supplier_note,
    // v3.19：机型/机号/领料人/制单人
    machine_model_id: o.machine_model_id || null, machine_model_name: o.machine_model_name || '',
    machine_no: o.machine_no || '',
    receiver_emp_id: o.receiver_emp_id || null, receiver_name: o.receiver_name || '',
    maker_emp_id: o.maker_emp_id || null, maker_name: o.maker_name || '',
    maker_user_id: o.maker_user_id || null,
    due: Number(o.total || 0) - Number(o.settle || 0),
    print_count: Number(o.print_count || 0),  // 已打印次数（打印版式回显「第 N 次」）
    qty_total: qtyTotal, items,
  };
}

/* ============ v3.28 账套引用归属校验 ============
 * 多账套下最隐蔽的越权不是「读到别人的行」，而是「引用别人的 id」：
 * 采购单传入 B 账套的仓库 id，就会落下 owner=A、warehouse_id=B-仓 的库存行；
 * D1 默认不启用外键校验，这类脏数据不会报错，却会让库存、盘点、报表全面串号。
 * 因此在写入入口统一做「白名单表 + owner 归属」校验，先拦后写。
 */
const REF_TABLES = new Set([
  'warehouses', 'products', 'customers', 'suppliers', 'machine_models', 'machines',
  'employees', 'sales_orders', 'purchase_orders', 'service_orders', 'accounts',
  'price_tiers', 'departments', 'positions',
]);
const normRefId = v => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};

/**
 * 批量校验单值引用归属。refs = [[表名, id, 字段中文名], ...]
 * @returns {null|{error:'cross_workspace_ref', field:string, table:string, id:number}}
 */
export async function assertOwnedRefs(db, owner, refs) {
  for (const [table, rawId, label] of refs) {
    const id = normRefId(rawId);
    if (id === null || !REF_TABLES.has(table)) continue;
    const hit = await first(db, `SELECT id FROM ${table} WHERE id=? AND owner=?`, [id, owner]);
    if (!hit) return { error: 'cross_workspace_ref', field: label || table, table, id };
  }
  return null;
}

/**
 * 批量校验明细行引用（按表聚合为一次 IN 查询，避免逐行往返）。
 * specs = [[表名, 明细字段名, 字段中文名], ...]
 */
export async function assertItemRefs(db, owner, items, specs) {
  for (const [table, key, label] of specs) {
    if (!REF_TABLES.has(table)) continue;
    const ids = [...new Set((items || []).map(it => normRefId(it && it[key])).filter(n => n !== null))];
    if (!ids.length) continue;
    const rows = await all(db, `SELECT id FROM ${table} WHERE owner=? AND id IN (${ids.map(() => '?').join(',')})`, [owner, ...ids]);
    const got = new Set(rows.map(r => Number(r.id)));
    const bad = ids.find(i => !got.has(i));
    if (bad !== undefined) return { error: 'cross_workspace_ref', field: label || key, table, id: bad };
  }
  return null;
}

export async function createPurchase(db, owner, data, items) {
  // v3.28 账套引用校验：仓库/供应商/机型/员工/商品任一来自其它账套 → 拒收
  const badRef = await assertOwnedRefs(db, owner, [
    ['warehouses', data.warehouse_id, '仓库'],
    ['suppliers', data.supplier_id, '供应商'],
    ['machine_models', data.machine_model_id, '机型'],
    ['employees', data.receiver_emp_id, '领料人'],
    ['employees', data.maker_emp_id, '制单人'],
  ]) || await assertItemRefs(db, owner, items, [['products', 'product_id', '商品']]);
  if (badRef) return badRef;
  // 批次字段归一（v3.0）：batch_no 列 NOT NULL，未填必须落 '' 而非 NULL；日期截取 YYYY-MM-DD
  for (const it of items || []) {
    it.batch_no = String(it.batch_no ?? '').trim();
    it.produced_at = it.produced_at ? String(it.produced_at).slice(0, 10) : '';
    it.expire_at = it.expire_at ? String(it.expire_at).slice(0, 10) : '';
  }
  const code = await nextCode(db, owner, 'purchase_orders', 'PR');
  // v3.19: 写入机型/机号/领料人/制单人。receiver_name/maker_name 冗余保留历史, 即使关联员工后改名也不丢。
  const machine_model_id = data.machine_model_id ? Number(data.machine_model_id) : null;
  const machine_no       = String(data.machine_no ?? '').trim();
  const receiver_emp_id  = data.receiver_emp_id  ? Number(data.receiver_emp_id)  : null;
  const receiver_name    = String(data.receiver_name ?? '').trim();
  const maker_emp_id     = data.maker_emp_id     ? Number(data.maker_emp_id)     : null;
  const maker_name       = String(data.maker_name ?? '').trim();
  const maker_user_id    = data.maker_user_id    ? Number(data.maker_user_id)    : null;
  const r = await run(db,
    `INSERT INTO purchase_orders(
       owner, code, supplier_id, warehouse_id, status, total, note,
       machine_model_id, machine_no,
       receiver_emp_id, receiver_name,
       maker_emp_id, maker_name, maker_user_id,
       created_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [owner, code, data.supplier_id || null, data.warehouse_id, 'draft', 0, data.note || '',
     machine_model_id, machine_no,
     receiver_emp_id, receiver_name,
     maker_emp_id, maker_name, maker_user_id,
     Date.now()]);
  const orderId = lid(r);
  await normalizeItemsUnit(db, owner, items);
  await writeItems(db, 'purchase_items', orderId, items, ['product_id', 'qty', 'price', 'unit', 'batch_no', 'produced_at', 'expire_at', 'serial_nos']);
  await recomputePurchase(db, orderId);
  await bumpRevision(db, owner);
  return orderId;
}
// v3.33 草稿再编辑：更新采购草稿（仅 status=draft，保留原 id 与单号 code），重建明细并重算合计
export async function updatePurchase(db, owner, orderId, data, items) {
  const o = await getPurchase(db, orderId, owner);
  if (!o) return { error: 'not_found' };
  if (o.status !== 'draft') return { error: 'not_draft' };
  const badRef = await assertOwnedRefs(db, owner, [
    ['warehouses', data.warehouse_id, '仓库'],
    ['suppliers', data.supplier_id, '供应商'],
    ['machine_models', data.machine_model_id, '机型'],
    ['employees', data.receiver_emp_id, '领料人'],
    ['employees', data.maker_emp_id, '制单人'],
  ]) || await assertItemRefs(db, owner, items, [['products', 'product_id', '商品']]);
  if (badRef) return badRef;
  for (const it of items || []) {
    it.batch_no = String(it.batch_no ?? '').trim();
    it.produced_at = it.produced_at ? String(it.produced_at).slice(0, 10) : '';
    it.expire_at = it.expire_at ? String(it.expire_at).slice(0, 10) : '';
  }
  const machine_model_id = data.machine_model_id ? Number(data.machine_model_id) : null;
  const machine_no       = String(data.machine_no ?? '').trim();
  const receiver_emp_id  = data.receiver_emp_id  ? Number(data.receiver_emp_id)  : null;
  const receiver_name    = String(data.receiver_name ?? '').trim();
  const maker_emp_id     = data.maker_emp_id     ? Number(data.maker_emp_id)     : null;
  const maker_name       = String(data.maker_name ?? '').trim();
  const maker_user_id    = data.maker_user_id    ? Number(data.maker_user_id)    : null;
  await run(db,
    `UPDATE purchase_orders SET supplier_id=?, warehouse_id=?, note=?,
       discount_type=?, discount_value=?,
       machine_model_id=?, machine_no=?, receiver_emp_id=?, receiver_name=?,
       maker_emp_id=?, maker_name=?, maker_user_id=? WHERE id=? AND owner=?`,
    [data.supplier_id || null, data.warehouse_id,
     data.note !== undefined ? (data.note || '') : (o.note || ''),
     data.discount_type !== undefined ? String(data.discount_type || '') : (o.discount_type || ''),
     data.discount_value !== undefined ? Number(data.discount_value || 0) : (o.discount_value || 0),
     machine_model_id, machine_no, receiver_emp_id, receiver_name,
     maker_emp_id, maker_name, maker_user_id, orderId, owner]);
  await run(db, `DELETE FROM purchase_items WHERE order_id=?`, [orderId]);
  await normalizeItemsUnit(db, owner, items);
  await writeItems(db, 'purchase_items', orderId, items, ['product_id', 'qty', 'price', 'unit', 'batch_no', 'produced_at', 'expire_at', 'serial_nos']);
  await recomputePurchase(db, orderId);
  await bumpRevision(db, owner);
  return { ok: true, id: orderId, code: o.code };
}
async function recomputePurchase(db, orderId) {
  const items = await all(db, `SELECT qty, price FROM purchase_items WHERE order_id=?`, [orderId]);
  const total = items.reduce((s, it) => s + (Number(it.qty) * Number(it.price)), 0);
  await run(db, `UPDATE purchase_orders SET total=? WHERE id=?`, [total, orderId]);
}
export async function confirmPurchase(db, owner, orderId, opts = {}) {
  const force = !!(opts && opts.force);
  const o = await getPurchase(db, orderId, owner);
  if (!o) return { error: 'not_found' };
  if (o.status === 'confirmed') return { error: 'already' };
  if (o.status === 'cancelled') return { error: 'cancelled' };
  // v3.74 信用额度：供应商应付未结 + 本单金额 超信用额度拦截（force 强制通过并记审计）
  if (!force) {
    const cc = await creditCheckForOrder(db, owner, 'supplier', o.supplier_id, o.total);
    if (cc) return cc;
  }
  const items = await all(db, `SELECT * FROM purchase_items WHERE order_id=?`, [orderId]);
  const stmts = [];
  const batchOps = [];  // v3.0 批次入库操作（库存总账 batch 执行后再落批次明细）
  // 移动加权平均成本（v2.0）：入库后 product 成本 = (旧总库存×旧成本 + 本次购×本次价) / (旧总库存+本次购)
  for (const it of items) {
    const oldQty = await first(db,
      `SELECT COALESCE(SUM(qty),0) AS q FROM inventory WHERE owner=? AND product_id=?`, [owner, it.product_id]);
    const oldStockQty = Number(oldQty?.q || 0);
    const newQty = Number(it.qty || 0), newPrice = Number(it.price || 0);
    stmts.push(db.prepare(`INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)
      ON CONFLICT(owner,product_id,warehouse_id) DO UPDATE SET qty = qty + ?`)
      .bind(owner, it.product_id, o.warehouse_id, it.qty, it.qty));
    stmts.push(db.prepare(`INSERT INTO stock_logs(owner,product_id,warehouse_id,type,qty_change,ref_id,created_at) VALUES(?,?,?,?,?,?,?)`)
      .bind(owner, it.product_id, o.warehouse_id, 'purchase', it.qty, orderId, Date.now()));
    // 计算移动加权平均成本并回写 product（毛利/货值据此）
    if (newQty > 0 && newPrice >= 0) {
      const cur = await first(db, `SELECT cost_price FROM products WHERE id=? AND owner=?`, [it.product_id, owner]);
      const curCost = Number(cur?.cost_price || 0);
      let newCost;
      if (oldStockQty <= 0) newCost = newPrice; // 无旧库存，直接取本次进价
      else newCost = (oldStockQty * curCost + newQty * newPrice) / (oldStockQty + newQty);
      newCost = Math.round(newCost * 10000) / 10000;
      stmts.push(db.prepare(`UPDATE products SET cost_price=? WHERE id=? AND owner=?`).bind(newCost, it.product_id, owner));
    }

    // 批次（v3.0）：商品启用批次时按 (批号+到期日) 建批/加批；未启用则完全跳过
    const bp = await first(db, `SELECT track_batch, shelf_life_days FROM products WHERE id=? AND owner=?`, [it.product_id, owner]);
    if (bp && Number(bp.track_batch) === 1 && newQty > 0) {
      const shelf = Number(bp.shelf_life_days || 0);
      let exp = String(it.expire_at || '').trim();
      if (!exp && it.produced_at && shelf > 0) {
        const t = Date.parse(`${String(it.produced_at).slice(0, 10)}T00:00:00+08:00`) + shelf * DAY_MS;
        exp = cnDateStr(t);
      }
      batchOps.push({ productId: it.product_id, warehouseId: o.warehouse_id, batchNo: String(it.batch_no || '').trim(),
        producedAt: String(it.produced_at || '').trim(), expireAt: exp, qty: newQty, cost: newPrice });
    }
  }
  stmts.push(db.prepare(`UPDATE purchase_orders SET status='confirmed' WHERE id=?`).bind(orderId));
  await db.batch(stmts);
  // 入库后建批（保证库存总账先落库，批次为明细账）
  const batchIds = [];
  for (const b of batchOps) {
    const id = await addBatchStock(db, owner, { ...b, refType: 'purchase', refId: orderId });
    if (id) batchIds.push(id);
  }
  // v3.49 序列号行：按行上 SN 批量入库登记（幂等；带进价与商品质保月数）
  const pser = await applyPurchaseSerials(db, owner, o, items, '');
  if (pser && pser.error) return pser;
  await bumpRevision(db, owner);
  return { ok: true, batches: batchIds.length, forced: force, serials: pser || { registered: 0, sns: [] } };
}

// 全量成本重算（移动加权平均，v2.0）：按已确认采购单时间顺序回放入库，重建每个商品成本
// 用于修复历史漂移（曾手动改价/库存调整导致毛利失真）。起始成本以当前库存货值为基数再叠加后续入库。
export async function recomputeAllCosts(db, owner) {
  // 1) 当前各商品总库存 & 现值 -> 作为重算起点成本（保证当前库存货值不突变）
  const stock = await all(db,
    `SELECT p.id AS product_id, p.cost_price AS cur_cost,
            (SELECT COALESCE(SUM(i.qty),0) FROM inventory i WHERE i.product_id=p.id AND i.owner=?) AS total_qty
     FROM products p WHERE p.owner=?`, [owner, owner]);
  const basis = new Map();
  for (const s of stock) basis.set(s.product_id, { qty: Number(s.total_qty || 0), cost: Number(s.cur_cost || 0) });
  // 2) 按时间顺序取所有已确认采购明细
  const pur = await all(db,
    `SELECT pi.product_id, pi.qty, pi.price, po.created_at, po.status
     FROM purchase_items pi JOIN purchase_orders po ON po.id=pi.order_id
     WHERE po.owner=? AND po.status='confirmed' ORDER BY po.created_at ASC, po.id ASC`, [owner]);
  const stmts = [];
  // 3) 模拟每笔入库：新成本 = (现库存量×现成本 + 本次qty×本次价)/(现库存量+本次qty)，并更新到商品
  for (const it of pur) {
    const key = it.product_id;
    const b = basis.get(key) || { qty: 0, cost: 0 };
    const qty = Number(it.qty || 0), price = Number(it.price || 0);
    const totalQty = b.qty + qty;
    if (qty > 0 && totalQty > 0) {
      b.cost = totalQty === qty ? price : (b.qty * b.cost + qty * price) / totalQty;
      b.qty = totalQty;
      b.cost = Math.round(b.cost * 10000) / 10000;
      stmts.push(db.prepare(`UPDATE products SET cost_price=? WHERE id=? AND owner=?`).bind(b.cost, key, owner));
    }
  }
  if (stmts.length) await db.batch(stmts);
  await bumpRevision(db, owner);
  return { ok: true, updated: stmts.length };
}

// ---------- 销售单（开单）----------
export async function listSales(db, owner, { status, page = 1, pageSize = 30 } = {}) {
  const where = ['so.owner = ?', 'so.deleted_at IS NULL'];  // 037 回收站：过滤已删除
  const params = [owner];
  if (status) { where.push('so.status = ?'); params.push(status); }
  const rows = await all(db,
    `SELECT so.*, c.name AS customer_name, w.name AS warehouse_name,
            mm.name AS machine_model_name
     FROM sales_orders so
     LEFT JOIN customers c ON c.id=so.customer_id
     LEFT JOIN warehouses w ON w.id=so.warehouse_id
     LEFT JOIN machine_models mm ON mm.id=so.machine_model_id
     WHERE ${where.join(' AND ')} ORDER BY so.id DESC LIMIT ? OFFSET ?`,
    [...params, pageSize, (page - 1) * pageSize]);
  return { rows, page, pageSize };
}
// 单头详情需带客户/仓库/机型名（详情弹窗、复制本单、退货入口都依赖），否则前端只能显示「—」
export const getSale = (db, id, owner) => first(db,
  `SELECT so.*, c.name AS customer_name, w.name AS warehouse_name, mm.name AS machine_model_name
   FROM sales_orders so
   LEFT JOIN customers c ON c.id=so.customer_id
   LEFT JOIN warehouses w ON w.id=so.warehouse_id
   LEFT JOIN machine_models mm ON mm.id=so.machine_model_id
   WHERE so.id=? AND so.owner=?`, [id, owner]);
export const getSaleItems = (db, orderId) => all(db, `SELECT si.*, p.name AS product_name, p.unit AS base_unit, p.big_unit, p.big_ratio,
  m.machine_no AS machine_no FROM sales_items si
  LEFT JOIN products p ON p.id=si.product_id
  LEFT JOIN machines m ON m.id=si.machine_id
  WHERE si.order_id=?`, [orderId]);

// 销售出库单打印数据：单头 + 客户/仓库快照 + 明细(含条码/单位) + 收款汇总。owner 隔离。
export async function salePrintData(db, owner, id) {
  const o = await first(db,
    `SELECT so.*, w.name AS warehouse_name, w.location AS warehouse_location,
            c.name AS customer_name, c.contact AS customer_contact, c.phone AS customer_phone,
            c.note AS customer_note,
            mm.name AS machine_model_name
     FROM sales_orders so
     LEFT JOIN warehouses w ON w.id=so.warehouse_id
     LEFT JOIN customers c ON c.id=so.customer_id
     LEFT JOIN machine_models mm ON mm.id=so.machine_model_id
     WHERE so.id=? AND so.owner=?`, [id, owner]);
  if (!o) return null;
  const items = await all(db,
    `SELECT si.product_id, p.name AS product_name, p.unit AS base_unit, p.big_unit, p.big_ratio, p.sku, p.barcode, p.spec, p.material_code, si.qty, si.price, si.cost, si.unit, (si.qty*si.price) AS subtotal
     FROM sales_items si LEFT JOIN products p ON p.id=si.product_id
     WHERE si.order_id=? ORDER BY si.id`, [id]);
  let qtyTotal = 0; items.forEach(it => { qtyTotal += Number(it.qty) || 0; });
  return {
    id: o.id, code: o.code, status: o.status, total: Number(o.total), profit: Number(o.profit),
    settle: Number(o.settle || 0), pay_method: o.pay_method, note: o.note, created_at: o.created_at,
    warehouse_id: o.warehouse_id, warehouse_name: o.warehouse_name, warehouse_location: o.warehouse_location,
    customer_id: o.customer_id, customer_name: o.customer_name, customer_contact: o.customer_contact,
    customer_phone: o.customer_phone, customer_note: o.customer_note,
    // v3.19：机型/机号/领料人/制单人
    machine_model_id: o.machine_model_id || null, machine_model_name: o.machine_model_name || '',
    machine_no: o.machine_no || '',
    receiver_emp_id: o.receiver_emp_id || null, receiver_name: o.receiver_name || '',
    maker_emp_id: o.maker_emp_id || null, maker_name: o.maker_name || '',
    maker_user_id: o.maker_user_id || null,
    due: Number(o.total || 0) - Number(o.settle || 0),  // 未收款
    print_count: Number(o.print_count || 0),  // 已打印次数（打印版式回显「第 N 次」）
    qty_total: qtyTotal, items,
  };
}

// 单据打印次数自增（销售出库单）：每次发起打印 +1，返回最新次数供版式回显「第 N 次打印」；
// 同时落一条打印审计流水 print_logs，供详情抽屉「打印记录」追溯（v3.32）。
export async function bumpSalePrintCount(db, owner, id, operatorId = '', operatorName = '') {
  const o = await first(db, `SELECT id FROM sales_orders WHERE id=? AND owner=?`, [id, owner]);
  if (!o) return null;
  await run(db, `UPDATE sales_orders SET print_count = print_count + 1 WHERE id=? AND owner=?`, [id, owner]);
  await run(db, `INSERT INTO print_logs(owner, ref_type, ref_id, operator_id, operator) VALUES(?,?,?,?,?)`,
    [owner, 'sale', id, operatorId, operatorName]);
  const r = await first(db, `SELECT print_count FROM sales_orders WHERE id=? AND owner=?`, [id, owner]);
  return Number(r ? r.print_count : 1);
}

// 单据打印次数自增（采购入库单），与销售对称，同落审计流水。
export async function bumpPurchasePrintCount(db, owner, id, operatorId = '', operatorName = '') {
  const o = await first(db, `SELECT id FROM purchase_orders WHERE id=? AND owner=?`, [id, owner]);
  if (!o) return null;
  await run(db, `UPDATE purchase_orders SET print_count = print_count + 1 WHERE id=? AND owner=?`, [id, owner]);
  await run(db, `INSERT INTO print_logs(owner, ref_type, ref_id, operator_id, operator) VALUES(?,?,?,?,?)`,
    [owner, 'purchase', id, operatorId, operatorName]);
  const r = await first(db, `SELECT print_count FROM purchase_orders WHERE id=? AND owner=?`, [id, owner]);
  return Number(r ? r.print_count : 1);
}

// 单据打印审计流水（v3.32）：按时间倒序返回某单的全部打印记录，供详情抽屉「打印记录」区块展示。
export async function listPrintLogs(db, owner, type, id) {
  const rows = await all(db,
    `SELECT id, ref_type, ref_id, printed_at, operator_id, operator, note
     FROM print_logs WHERE owner=? AND ref_type=? AND ref_id=?
     ORDER BY id DESC`, [owner, type, id]);
  return rows || [];
}

export async function createSale(db, owner, data, items) {
  // v3.28 账套引用校验
  const badRef = await assertOwnedRefs(db, owner, [
    ['warehouses', data.warehouse_id, '仓库'],
    ['customers', data.customer_id, '客户'],
    ['machine_models', data.machine_model_id, '机型'],
    ['employees', data.receiver_emp_id, '领料人'],
    ['employees', data.maker_emp_id, '制单人'],
  ]) || await assertItemRefs(db, owner, items, [['products', 'product_id', '商品']]);
  if (badRef) return badRef;
  const code = await nextCode(db, owner, 'sales_orders', 'SA');
  // v3.19: 写入机型/机号/领料人/制单人。冗余 name 字段保留历史快照, 即使员工后续改名/离职也不丢。
  const machine_model_id = data.machine_model_id ? Number(data.machine_model_id) : null;
  const machine_no       = String(data.machine_no ?? '').trim();
  const receiver_emp_id  = data.receiver_emp_id  ? Number(data.receiver_emp_id)  : null;
  const receiver_name    = String(data.receiver_name ?? '').trim();
  const maker_emp_id     = data.maker_emp_id     ? Number(data.maker_emp_id)     : null;
  const maker_name       = String(data.maker_name ?? '').trim();
  const maker_user_id    = data.maker_user_id    ? Number(data.maker_user_id)    : null;
  // v3.71：会员消费（积分/储值/券）+ 员工业绩提成 + 折扣（修复 v3.47 折扣字段草稿阶段丢失）
  const member_id         = data.member_id          ? Number(data.member_id)          : null;
  const salesperson_emp_id= data.salesperson_emp_id ? Number(data.salesperson_emp_id) : null;
  const commission_rate   = Number(data.commission_rate   || 0);
  const commission_amount = Number(data.commission_amount || 0);
  const points_earned     = Number(data.points_earned     || 0);
  const points_used       = Number(data.points_used       || 0);
  const points_discount   = Number(data.points_discount   || 0);
  const balance_paid      = Number(data.balance_paid      || 0);
  const coupon_id         = data.coupon_id ? Number(data.coupon_id) : null;
  const coupon_discount   = Number(data.coupon_discount   || 0);
  const discount_type     = data.discount_type !== undefined ? String(data.discount_type || '') : '';
  const discount_value    = Number(data.discount_value || 0);
  // v3.73 促销活动：记录命中的活动与优惠金额（优惠并入 total，由 recomputeSale 扣减）
  const promo_id          = data.promo_id ? Number(data.promo_id) : null;
  const promo_name        = String(data.promo_name ?? '');
  const promo_discount    = Number(data.promo_discount || 0);
  const r = await run(db,
    `INSERT INTO sales_orders(
       owner, code, customer_id, warehouse_id, status, total, profit, pay_method, note,
       machine_model_id, machine_no,
       receiver_emp_id, receiver_name,
       maker_emp_id, maker_name, maker_user_id,
       discount_type, discount_value,
       member_id, points_earned, points_used, points_discount, balance_paid,
       coupon_id, coupon_discount,
       salesperson_emp_id, commission_rate, commission_amount,
       promo_id, promo_name, promo_discount,
       created_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [owner, code, data.customer_id || null, data.warehouse_id, 'draft', 0, 0, data.pay_method || '', data.note || '',
     machine_model_id, machine_no,
     receiver_emp_id, receiver_name,
     maker_emp_id, maker_name, maker_user_id,
     discount_type, discount_value,
     member_id, points_earned, points_used, points_discount, balance_paid,
     coupon_id, coupon_discount,
     salesperson_emp_id, commission_rate, commission_amount,
     promo_id, promo_name, promo_discount,
     Date.now()]);
  const orderId = lid(r);
  await normalizeItemsUnit(db, owner, items);
  const priceCtx = data.customer_id ? await customerEffectivePriceMap(db, owner, data.customer_id) : null;
  await writeSaleItems(db, owner, orderId, items, {
    customerId: data.customer_id || 0,
    priceMap: priceCtx ? priceCtx.map : {},
    sources: priceCtx ? priceCtx.sources : {},
  });
  await recomputeSale(db, orderId);
  await bumpRevision(db, owner);
  return orderId;
}
// v3.33 草稿再编辑：更新销售草稿（仅 status=draft，保留原 id 与单号 code），重建明细并重算合计
export async function updateSale(db, owner, orderId, data, items) {
  const o = await getSale(db, orderId, owner);
  if (!o) return { error: 'not_found' };
  if (o.status !== 'draft') return { error: 'not_draft' };
  const badRef = await assertOwnedRefs(db, owner, [
    ['warehouses', data.warehouse_id, '仓库'],
    ['customers', data.customer_id, '客户'],
    ['machine_models', data.machine_model_id, '机型'],
    ['employees', data.receiver_emp_id, '领料人'],
    ['employees', data.maker_emp_id, '制单人'],
  ]) || await assertItemRefs(db, owner, items, [['products', 'product_id', '商品']]);
  if (badRef) return badRef;
  const machine_model_id = data.machine_model_id ? Number(data.machine_model_id) : null;
  const machine_no       = String(data.machine_no ?? '').trim();
  const receiver_emp_id  = data.receiver_emp_id  ? Number(data.receiver_emp_id)  : null;
  const receiver_name    = String(data.receiver_name ?? '').trim();
  const maker_emp_id     = data.maker_emp_id     ? Number(data.maker_emp_id)     : null;
  const maker_name       = String(data.maker_name ?? '').trim();
  const maker_user_id    = data.maker_user_id    ? Number(data.maker_user_id)    : null;
  const promo_id       = data.promo_id !== undefined ? (data.promo_id ? Number(data.promo_id) : null) : o.promo_id;
  const promo_name     = data.promo_name !== undefined ? String(data.promo_name ?? '') : (o.promo_name || '');
  const promo_discount = data.promo_discount !== undefined ? Number(data.promo_discount || 0) : Number(o.promo_discount || 0);
  await run(db,
    `UPDATE sales_orders SET customer_id=?, warehouse_id=?, note=?, pay_method=?,
       machine_model_id=?, machine_no=?, receiver_emp_id=?, receiver_name=?,
       maker_emp_id=?, maker_name=?, maker_user_id=?, promo_id=?, promo_name=?, promo_discount=? WHERE id=? AND owner=?`,
    [data.customer_id || null, data.warehouse_id,
     data.note !== undefined ? (data.note || '') : (o.note || ''),
     data.pay_method !== undefined ? (data.pay_method || '') : (o.pay_method || ''),
     machine_model_id, machine_no, receiver_emp_id, receiver_name,
     maker_emp_id, maker_name, maker_user_id,
     promo_id, promo_name, promo_discount, orderId, owner]);
  await run(db, `DELETE FROM sales_items WHERE order_id=?`, [orderId]);
  await normalizeItemsUnit(db, owner, items);
  const priceCtx = data.customer_id ? await customerEffectivePriceMap(db, owner, data.customer_id) : null;
  await writeSaleItems(db, owner, orderId, items, {
    customerId: data.customer_id || 0,
    priceMap: priceCtx ? priceCtx.map : {},
    sources: priceCtx ? priceCtx.sources : {},
  });
  await recomputeSale(db, orderId);
  await bumpRevision(db, owner);
  return { ok: true, id: orderId, code: o.code };
}
async function writeSaleItems(db, owner, orderId, items, opts = {}) {
  const customerId = Number(opts.customerId) || 0;
  const priceMap = opts.priceMap || {};
  const sources = opts.sources || {};
  for (const it of items) {
    const p = await first(db, `SELECT cost_price FROM products WHERE id=? AND owner=?`, [it.product_id, owner]);
    const cost = p ? Number(p.cost_price) : 0;
    const price = Number(it.price);
    // v3.114 价格来源溯源：优先用三端显式传入的 price_source；否则按客户价目派生标签。
    // 关键：只标注来源、绝不改动 price 数值（避免覆盖前端手填价，且无人配价时仅新增标签，行为不变）。
    let source = it.price_source || '';
    if (!source) {
      if (customerId && sources[it.product_id] && Math.abs(price - (priceMap[it.product_id] || 0)) < 1e-6) {
        source = sources[it.product_id]; // 'customer_price' 或 'tier_price'
      } else {
        source = 'sale_price';
      }
    }
    await run(db,
      `INSERT INTO sales_items(order_id,product_id,qty,price,cost,unit,machine_id,serial_nos,price_source) VALUES(?,?,?,?,?,?,?,?,?)`,
      [orderId, it.product_id, it.qty, price, cost, it.unit || '',
       it.machine_id ? Number(it.machine_id) : null,
       // v3.49 行上锁定的序列号：入库即规范化（去空白+大写），与 product_serials.sn 同口径
       normSerialList(it.serial_nos).join(','), source]);
  }
}
// v3.71 修复：v3.47 引入 discount_type/discount_value 后 calcDiscount 一直未定义，
// 导致带折扣的单据 recomputeSale 运行时抛 ReferenceError（静态 node --check 查不出）。
// 折扣类型：amount=折扣额(元) | percent/rate=折扣率(%)
function calcDiscount(type, value, total) {
  const v = Number(value || 0);
  if (!v || !type) return 0;
  const t = String(type).toLowerCase();
  if (t === 'percent' || t === 'rate') return +(total * v / 100).toFixed(2);
  return +Math.min(v, Math.max(0, total)).toFixed(2);
}
async function recomputeSale(db, orderId) {
  const items = await all(db, `SELECT qty, price, cost FROM sales_items WHERE order_id=?`, [orderId]);
  let total = 0, profit = 0;
  for (const it of items) { total += Number(it.qty) * Number(it.price); profit += Number(it.qty) * (Number(it.price) - Number(it.cost)); }
  const o = await first(db, `SELECT discount_type, discount_value, promo_discount FROM sales_orders WHERE id=?`, [orderId]);
  const disc = calcDiscount(o?.discount_type, o?.discount_value, total) + Number(o?.promo_discount || 0);
  total = +(total - disc).toFixed(2);
  profit = +(profit - disc).toFixed(2);
  await run(db, `UPDATE sales_orders SET total=?, profit=? WHERE id=?`, [total, profit, orderId]);
}

// ========== v3.113 销售报价单（新增高价值模块）：报价 → 有效期 → 转销售单 ==========
// 设计要点：
//  · 未显式给价时按 customerEffectivePriceMap 自动套「客户生效价」（专属价>档价>默认售价），与 v3.112 口径一致；
//  · 每行落 price_source 溯源（sale_price/tier_price/customer_price/manual）；
//  · 转销售单只生成 draft 销售单，由用户在销售模块确认出库（报价不直接动库存）；
//  · 报价单侧持 result_sale_id 做关联，避免 ALTER 存量 sales_orders 表。
function quoteItemPrice(it, customerId, priceMap, defaultSalePrice) {
  let price = Number(it.price);
  let source = it.price_source || '';
  if (!(price > 0)) {
    if (customerId && priceMap[it.product_id] > 0) { price = Number(priceMap[it.product_id]); source = 'customer_price'; }
    else { price = Number(defaultSalePrice || 0); source = 'sale_price'; }
  } else if (!source) {
    // 显式价：判定来源标签（用于前端展示「专属价/档价/默认价/手填」）
    if (customerId && Math.abs(price - (priceMap[it.product_id] || 0)) < 1e-6) source = 'customer_price';
    else if (Math.abs(price - Number(defaultSalePrice || 0)) < 1e-6) source = 'sale_price';
    else source = 'manual';
  }
  return { price: +price, source };
}

async function writeQuoteItems(db, owner, qid, items, { customerId, priceMap }) {
  await run(db, `DELETE FROM sales_quote_items WHERE quote_id=? AND owner=?`, [qid, owner]);
  let total = 0;
  for (const it of items) {
    const p = await first(db, `SELECT cost_price, sale_price FROM products WHERE id=? AND owner=?`, [it.product_id, owner]);
    const cost = p ? Number(p.cost_price) : 0;
    const { price, source } = quoteItemPrice(it, customerId, priceMap || {}, p ? p.sale_price : 0);
    const qty = Number(it.qty || 1);
    const line = +(qty * price).toFixed(2);
    total += line;
    await run(db,
      `INSERT INTO sales_quote_items(owner,quote_id,product_id,qty,unit,price,cost,price_source,line_total,note)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
      [owner, qid, it.product_id, qty, it.unit || '', price, cost, source, line, it.note || '']);
  }
  return total;
}

export async function createSalesQuote(db, owner, data, items) {
  // v3.113：空明细防护（路由层已挡，store 层自保护，避免被其它调用方误用）
  if (!Array.isArray(items) || !items.length) return { error: 'items_required' };
  // v3.113：仓库 + 商品引用校验（客户可空=散客报价）
  const badRef = await assertOwnedRefs(db, owner, [
    ['warehouses', data.warehouse_id, '仓库'],
    ['customers', data.customer_id, '客户'],
  ]) || await assertItemRefs(db, owner, items, [['products', 'product_id', '商品']]);
  if (badRef) return badRef;
  const code = await nextCode(db, owner, 'sales_quotes', 'QT');
  const customerId = data.customer_id ? Number(data.customer_id) : 0;
  let priceMap = {};
  if (customerId) {
    try { const pm = await customerEffectivePriceMap(db, owner, customerId); priceMap = pm.map || {}; } catch (_) { priceMap = {}; }
  }
  const now = Date.now();
  const r = await run(db,
    `INSERT INTO sales_quotes(owner,code,customer_id,warehouse_id,status,valid_until,discount_type,discount_value,note,total,created_by,created_at,updated_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [owner, code, customerId || null, data.warehouse_id, 'draft',
     data.valid_until ? Number(data.valid_until) : null,
     data.discount_type || '', Number(data.discount_value || 0), data.note || '',
     0, data.created_by ? Number(data.created_by) : null, now, now]);
  const qid = lid(r);
  const raw = await writeQuoteItems(db, owner, qid, items, { customerId, priceMap });
  const disc = calcDiscount(data.discount_type, data.discount_value, raw);
  const total = +(raw - disc).toFixed(2);
  await run(db, `UPDATE sales_quotes SET total=? WHERE id=?`, [total, qid]);
  await bumpRevision(db, owner);
  return qid;
}

export async function listSalesQuotes(db, owner, { status = '', customer_id = 0, q = '', page = 1, pageSize = 30 } = {}) {
  const where = ['q.owner = ?']; const params = [owner];
  if (status) { where.push('q.status = ?'); params.push(status); }
  if (customer_id) { where.push('q.customer_id = ?'); params.push(customer_id); }
  if (q) { where.push('(q.code LIKE ? OR q.note LIKE ?)'); params.push(`%${q}%`, `%${q}%`); }
  const w = where.join(' AND ');
  const total = await first(db, `SELECT COUNT(*) c FROM sales_quotes q WHERE ${w}`, params);
  const rows = await all(db,
    `SELECT q.*, c.name AS customer_name FROM sales_quotes q
     LEFT JOIN customers c ON c.id=q.customer_id AND c.owner=q.owner
     WHERE ${w} ORDER BY q.id DESC LIMIT ? OFFSET ?`,
    [...params, pageSize, (page - 1) * pageSize]);
  return { total: Number(total?.c || 0), rows };
}

export async function getSalesQuote(db, owner, id) {
  const o = await first(db,
    `SELECT q.*, c.name AS customer_name FROM sales_quotes q
     LEFT JOIN customers c ON c.id=q.customer_id AND c.owner=? WHERE q.id=? AND q.owner=?`,
    [owner, id, owner]);
  if (!o) return null;
  o.items = await all(db, `SELECT * FROM sales_quote_items WHERE quote_id=? AND owner=? ORDER BY id`, [id, owner]);
  return o;
}

export async function updateSalesQuote(db, owner, id, data, items) {
  if (!Array.isArray(items) || !items.length) return { error: 'items_required' };
  const o = await getSalesQuote(db, owner, id);
  if (!o) return { error: 'not_found' };
  if (o.status === 'converted') return { error: 'converted_cannot_edit' };
  if (o.status === 'expired') return { error: 'expired_cannot_edit' };
  const badRef = await assertOwnedRefs(db, owner, [
    ['warehouses', data.warehouse_id, '仓库'],
    ['customers', data.customer_id, '客户'],
  ]) || await assertItemRefs(db, owner, items, [['products', 'product_id', '商品']]);
  if (badRef) return badRef;
  const customerId = data.customer_id ? Number(data.customer_id) : 0;
  let priceMap = {};
  if (customerId) {
    try { const pm = await customerEffectivePriceMap(db, owner, customerId); priceMap = pm.map || {}; } catch (_) { priceMap = {}; }
  }
  await run(db,
    `UPDATE sales_quotes SET customer_id=?, warehouse_id=?, valid_until=?, discount_type=?, discount_value=?, note=?, updated_at=?
     WHERE id=? AND owner=?`,
    [customerId || null, data.warehouse_id,
     data.valid_until ? Number(data.valid_until) : null,
     data.discount_type || '', Number(data.discount_value || 0), data.note || '', Date.now(), id, owner]);
  const raw = await writeQuoteItems(db, owner, id, items, { customerId, priceMap });
  const disc = calcDiscount(data.discount_type, data.discount_value, raw);
  const total = +(raw - disc).toFixed(2);
  await run(db, `UPDATE sales_quotes SET total=? WHERE id=?`, [total, id]);
  await bumpRevision(db, owner);
  return { ok: true, id, code: o.code };
}

export async function deleteSalesQuote(db, owner, id) {
  const o = await getSalesQuote(db, owner, id);
  if (!o) return { error: 'not_found' };
  if (o.status === 'converted') return { error: 'converted_cannot_delete' };
  await run(db, `DELETE FROM sales_quote_items WHERE quote_id=? AND owner=?`, [id, owner]);
  await run(db, `DELETE FROM sales_quotes WHERE id=? AND owner=?`, [id, owner]);
  await bumpRevision(db, owner);
  return { ok: true };
}

// v3.113：状态机推进（报价发出/接受/拒绝/过期），已转单不可再改
export async function setSalesQuoteStatus(db, owner, id, status) {
  const o = await getSalesQuote(db, owner, id);
  if (!o) return { error: 'not_found' };
  if (o.status === 'converted') return { error: 'converted_locked' };
  const ALLOW = ['draft', 'sent', 'accepted', 'rejected', 'expired'];
  if (!ALLOW.includes(status)) return { error: 'bad_status' };
  await run(db, `UPDATE sales_quotes SET status=?, updated_at=? WHERE id=? AND owner=?`, [status, Date.now(), id, owner]);
  await bumpRevision(db, owner);
  return { ok: true, id, status };
}

// v3.113：报价单 → 销售单（生成 draft，不动库存，由销售模块确认出库）
export async function convertSalesQuoteToSale(db, owner, quoteId, opts = {}) {
  const o = await getSalesQuote(db, owner, quoteId);
  if (!o) return { error: 'not_found' };
  if (o.status === 'converted') return { error: 'already_converted' };
  if (o.status === 'expired') return { error: 'expired' };
  if (!o.items || !o.items.length) return { error: 'no_items' };
  const items = o.items.map(it => ({ product_id: it.product_id, qty: it.qty, price: it.price, unit: it.unit, serial_nos: '' }));
  const saleId = await createSale(db, owner, {
    customer_id: o.customer_id, warehouse_id: o.warehouse_id,
    pay_method: '', note: (o.note ? o.note + '\n' : '') + '来自报价单 ' + o.code,
    discount_type: o.discount_type, discount_value: o.discount_value,
    created_by: opts.created_by || o.created_by,
  }, items);
  if (saleId && !saleId.error) {
    await run(db, `UPDATE sales_quotes SET status='converted', result_sale_id=?, updated_at=? WHERE id=? AND owner=?`, [saleId, Date.now(), quoteId, owner]);
    await bumpRevision(db, owner);
    return { ok: true, sale_id: saleId, quote_id: quoteId, code: o.code };
  }
  return saleId; // 透传 createSale 的错误（如库存/信用拦截——但 draft 不校验，正常不会）
}

// ========== v3.115 采购申请单（新增高价值模块）：申请 → 审批 → 转采购单 ==========
// 设计要点：
//  · 草稿单据，列出需求商品/数量/期望到货/优先级/申请人；
//  · 审批通过(approved)后方可转采购单（与销售报价单「草稿即转」不同，申请单有审批闭环）；
//  · 转采购单只生成 draft 采购单，由采购模块确认入库（申请单不直接动库存）；
//  · result_purchase_id 做关联，避免 ALTER 存量 purchase_orders 表。
function requisitionItemTotal(items) {
  let total = 0;
  for (const it of items) total += Number(it.qty || 0) * Number(it.est_price || 0);
  return +total.toFixed(2);
}
export async function listPurchaseRequisitions(db, owner, { status = '', warehouse_id = 0, q = '', page = 1, pageSize = 30 } = {}) {
  const where = ['r.owner = ?']; const params = [owner];
  if (status) { where.push('r.status = ?'); params.push(status); }
  if (warehouse_id) { where.push('r.warehouse_id = ?'); params.push(warehouse_id); }
  if (q) { where.push('(r.code LIKE ? OR r.note LIKE ?)'); params.push(`%${q}%`, `%${q}%`); }
  const w = where.join(' AND ');
  const total = await first(db, `SELECT COUNT(*) c FROM purchase_requisitions r WHERE ${w}`, params);
  const rows = await all(db,
    `SELECT r.*, w.name AS warehouse_name, e.name AS applicant_name
     FROM purchase_requisitions r
     LEFT JOIN warehouses w ON w.id=r.warehouse_id AND w.owner=r.owner
     LEFT JOIN employees e ON e.id=r.applicant_id AND e.owner=r.owner
     WHERE ${w} ORDER BY r.id DESC LIMIT ? OFFSET ?`,
    [...params, pageSize, (page - 1) * pageSize]);
  return { total: Number(total?.c || 0), rows };
}
export async function getPurchaseRequisition(db, owner, id) {
  const o = await first(db,
    `SELECT r.*, w.name AS warehouse_name, e.name AS applicant_name
     FROM purchase_requisitions r
     LEFT JOIN warehouses w ON w.id=r.warehouse_id AND w.owner=r.owner
     LEFT JOIN employees e ON e.id=r.applicant_id AND e.owner=r.owner
     WHERE r.id=? AND r.owner=?`, [id, owner]);
  if (!o) return null;
  o.items = await all(db, `SELECT * FROM purchase_requisition_items WHERE req_id=? AND owner=? ORDER BY id`, [id, owner]);
  return o;
}
export async function createPurchaseRequisition(db, owner, data, items) {
  if (!Array.isArray(items) || !items.length) return { error: 'items_required' };
  const badRef = await assertOwnedRefs(db, owner, [
    ['warehouses', data.warehouse_id, '仓库'],
    ['employees', data.applicant_id, '申请人'],
  ]) || await assertItemRefs(db, owner, items, [['products', 'product_id', '商品']]);
  if (badRef) return badRef;
  const code = await nextCode(db, owner, 'purchase_requisitions', 'PRQ');
  const now = Date.now();
  const r = await run(db,
    `INSERT INTO purchase_requisitions(owner,code,applicant_id,warehouse_id,needed_by,priority,status,note,total,created_by,created_at,updated_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
    [owner, code, data.applicant_id ? Number(data.applicant_id) : null, data.warehouse_id,
     data.needed_by ? Number(data.needed_by) : null,
     data.priority || 'normal', 'draft', data.note || '', 0,
     data.created_by ? Number(data.created_by) : null, now, now]);
  const rid = lid(r);
  await normalizeItemsUnit(db, owner, items);
  await writeRequisitionItems(db, owner, rid, items);
  const total = requisitionItemTotal(items);
  await run(db, `UPDATE purchase_requisitions SET total=? WHERE id=?`, [total, rid]);
  await bumpRevision(db, owner);
  return rid;
}
export async function updatePurchaseRequisition(db, owner, id, data, items) {
  if (!Array.isArray(items) || !items.length) return { error: 'items_required' };
  const o = await getPurchaseRequisition(db, owner, id);
  if (!o) return { error: 'not_found' };
  if (o.status !== 'draft') return { error: 'not_draft' };
  const badRef = await assertOwnedRefs(db, owner, [
    ['warehouses', data.warehouse_id, '仓库'],
    ['employees', data.applicant_id, '申请人'],
  ]) || await assertItemRefs(db, owner, items, [['products', 'product_id', '商品']]);
  if (badRef) return badRef;
  await run(db,
    `UPDATE purchase_requisitions SET applicant_id=?, warehouse_id=?, needed_by=?, priority=?, note=?, updated_at=? WHERE id=? AND owner=?`,
    [data.applicant_id ? Number(data.applicant_id) : null, data.warehouse_id,
     data.needed_by ? Number(data.needed_by) : null, data.priority || o.priority,
     data.note !== undefined ? (data.note || '') : (o.note || ''), Date.now(), id, owner]);
  await run(db, `DELETE FROM purchase_requisition_items WHERE req_id=?`, [id]);
  await normalizeItemsUnit(db, owner, items);
  await writeRequisitionItems(db, owner, id, items);
  const total = requisitionItemTotal(items);
  await run(db, `UPDATE purchase_requisitions SET total=? WHERE id=?`, [total, id]);
  await bumpRevision(db, owner);
  return { ok: true, id, code: o.code };
}
export async function deletePurchaseRequisition(db, owner, id) {
  const o = await getPurchaseRequisition(db, owner, id);
  if (!o) return { error: 'not_found' };
  if (o.status === 'converted') return { error: 'converted_locked' };
  await run(db, `DELETE FROM purchase_requisition_items WHERE req_id=? AND owner=?`, [id, owner]);
  await run(db, `DELETE FROM purchase_requisitions WHERE id=? AND owner=?`, [id, owner]);
  await bumpRevision(db, owner);
  return { ok: true };
}
const PR_TRANS = { draft: ['approved', 'rejected', 'cancelled'], approved: ['cancelled'], converted: [], rejected: [], cancelled: [] };
export async function setPurchaseRequisitionStatus(db, owner, id, status) {
  const o = await getPurchaseRequisition(db, owner, id);
  if (!o) return { error: 'not_found' };
  if (o.status === 'converted') return { error: 'converted_locked' };
  if (!PR_TRANS[o.status] || !PR_TRANS[o.status].includes(status)) return { error: 'bad_transition', from: o.status, to: status };
  await run(db, `UPDATE purchase_requisitions SET status=?, updated_at=? WHERE id=? AND owner=?`, [status, Date.now(), id, owner]);
  await bumpRevision(db, owner);
  return { ok: true, id, status };
}
export async function convertPurchaseRequisitionToPurchase(db, owner, id, opts = {}) {
  const o = await getPurchaseRequisition(db, owner, id);
  if (!o) return { error: 'not_found' };
  if (o.status !== 'approved') return { error: 'not_approved', status: o.status };
  if (!o.items || !o.items.length) return { error: 'no_items' };
  if (!opts.supplier_id) return { error: 'supplier_required' };
  const items = o.items.map(it => ({
    product_id: it.product_id, qty: it.qty, unit: it.unit,
    price: Number(it.est_price) > 0 ? Number(it.est_price) : 0,
    batch_no: '', serial_nos: '',
  }));
  const pid = await createPurchase(db, owner, {
    supplier_id: opts.supplier_id,
    warehouse_id: opts.warehouse_id ? Number(opts.warehouse_id) : o.warehouse_id,
    note: (o.note ? o.note + '\n' : '') + '来自采购申请单 ' + o.code,
    maker_emp_id: opts.maker_emp_id ? Number(opts.maker_emp_id) : null,
    created_by: opts.created_by || o.created_by,
  }, items);
  if (pid && !pid.error) {
    await run(db, `UPDATE purchase_requisitions SET status='converted', result_purchase_id=?, updated_at=? WHERE id=? AND owner=?`, [pid, Date.now(), id, owner]);
    await bumpRevision(db, owner);
    return { ok: true, purchase_id: pid, requisition_id: id, code: o.code };
  }
  return pid; // 透传 createPurchase 的错误（如供应商/仓库引用非法）
}

// v3.33 允许负库存出库：opts.force=true 时放行普通/批次商品不足（inventory 扣成负数、批次记 shortage），
// 整机行仍需在库整机（insufficient_machine / machine_unavailable 不受 force 影响）
export async function confirmSale(db, owner, orderId, opts = {}) {
  const force = !!(opts && opts.force);
  // v3.50：账套开了「允许负库存」就不再逐单拦截（与单次 force 同一条放行路径）
  const neg = await negAllowed(db, owner, force);
  const o = await getSale(db, orderId, owner);
  if (!o) return { error: 'not_found' };
  if (o.status === 'confirmed') return { error: 'already' };
  if (o.status === 'cancelled') return { error: 'cancelled' };
  // v3.74 信用额度：客户应收未结 + 本单金额 超信用额度拦截（force 强制通过并记审计）
  if (!force) {
    const cc = await creditCheckForOrder(db, owner, 'customer', o.customer_id, o.total);
    if (cc) return cc;
  }
  const items = await all(db, `SELECT * FROM sales_items WHERE order_id=?`, [orderId]);
  // 一次性解析各商品是否为整机商品(machine_model_id)，避免循环内重复查询
  const prodInfo = new Map();
  for (const it of items) {
    if (prodInfo.has(it.product_id)) continue;
    const pp = await first(db, `SELECT track_batch, machine_model_id FROM products WHERE id=? AND owner=?`, [it.product_id, owner]);
    prodInfo.set(it.product_id, pp || {});
  }
  // 库存校验：整机商品按「该机型在销售仓的 instock 机器台数」；启用批次商品按未过期批次可售量；普通商品按总库存
  for (const it of items) {
    const info = prodInfo.get(it.product_id) || {};
    const mmid = Number(info.machine_model_id || 0);
    if (mmid) {
      // 校验可售量 = 该机型在销售仓的 instock 机器数；若本行已指定某台机(machine_id)，则仅校验该台可用
      if (it.machine_id) {
        const one = await first(db,
          `SELECT id FROM machines WHERE owner=? AND id=? AND model_id=? AND status='instock' AND warehouse_id=?`,
          [owner, it.machine_id, mmid, o.warehouse_id]);
        if (!one) return { error: 'machine_unavailable', product_id: it.product_id, machine_id: it.machine_id };
      } else {
        const av = await first(db,
          `SELECT COUNT(*) AS c FROM machines
           WHERE owner=? AND model_id=? AND status='instock' AND warehouse_id=?`,
          [owner, mmid, o.warehouse_id]);
        const avail = Number(av?.c || 0);
        if (avail < Number(it.qty)) return { error: 'insufficient_machine', product_id: it.product_id, avail };
      }
    } else if (info.track_batch === 1) {
      const av = await first(db,
        `SELECT COALESCE(SUM(qty),0) AS q FROM product_batches
         WHERE owner=? AND product_id=? AND warehouse_id=? AND qty>0 AND status=1
           AND (expire_at IS NULL OR expire_at='' OR expire_at >= date('now','+8 hours'))`,
        [owner, it.product_id, o.warehouse_id]);
      const avail = Number(av?.q || 0);
      // v3.33/3.50 force 或账套负库存策略：跳过批次可售量校验，按可用量出批，不足部分由 consumeBatchesFefo 记 shortage
      if (!neg && avail < Number(it.qty)) {
        return { error: avail > 0 ? 'insufficient_expiring' : 'insufficient_expired', product_id: it.product_id, avail };
      }
    } else {
      const inv = await first(db, `SELECT qty FROM inventory WHERE owner=? AND product_id=? AND warehouse_id=?`, [owner, it.product_id, o.warehouse_id]);
      // v3.33/3.50 放行时：无库存记录也会被下方 upsert 扣成负数
      if (!neg && (!inv || Number(inv.qty) < Number(it.qty))) return { error: 'insufficient', product_id: it.product_id };
    }
  }
  // v3.49 序列号行：校验必须在扣减之前 —— 否则「SN 不合法」时库存已经扣了，回滚代价远高于前置校验
  // v3.50 收紧：force / 负库存策略只放行「数量」，不放行「假序列号」——
  //   越权点在于「卖了一台不存在的机器」是假数据而非负库存，所以这里恒传 false。
  const schk = await checkSaleSerials(db, owner, o, items, false);
  if (schk && schk.error) return schk;
  // 执行扣减：普通/批次行扣 inventory；整机行不扣 inventory（由 machines 台账驱动）
  const stmts = [];
  const saleDate = cnDateStr(Date.now());
  for (const it of items) {
    const info = prodInfo.get(it.product_id) || {};
    const mmid = Number(info.machine_model_id || 0);
    if (mmid) continue; // 整机行走机器台账（下方挑机置 sold）
    // v3.33 upsert 扣减：库存不足(force)时同样能扣成负数（缺行则新建负库存行）
    stmts.push(db.prepare(`INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)
      ON CONFLICT(owner,product_id,warehouse_id) DO UPDATE SET qty = qty - ?`)
      .bind(owner, it.product_id, o.warehouse_id, -Number(it.qty), Number(it.qty)));
    stmts.push(db.prepare(`INSERT INTO stock_logs(owner,product_id,warehouse_id,type,qty_change,ref_id,created_at) VALUES(?,?,?,?,?,?,?)`)
      .bind(owner, it.product_id, o.warehouse_id, 'sale', -Number(it.qty), orderId, Date.now()));
  }
  stmts.push(db.prepare(`UPDATE sales_orders SET status='confirmed' WHERE id=?`).bind(orderId));
  await db.batch(stmts);
  // v3.50 负库存提醒：放行 ≠ 放任。扣减完成后回读一次，把「本次扣成负数」的商品如实报出，
  //   让前端能提示「已出库，X 个商品库存为负，请补货」—— 拦是拦不住业务，但可以让人知道欠了多少。
  let negItems = [];
  if (neg) {
    const pids = [...new Set(items
      .filter((it) => !Number((prodInfo.get(it.product_id) || {}).machine_model_id || 0))
      .map((it) => Number(it.product_id)))];
    for (const pid of pids) {
      const r = await first(db, `SELECT qty FROM inventory WHERE owner=? AND product_id=? AND warehouse_id=?`,
        [owner, pid, o.warehouse_id]);
      if (r && Number(r.qty) < 0) negItems.push({ product_id: pid, qty: Number(r.qty) });
    }
  }
  // v3.49 序列号行：库存已扣减成功 → 逐件出库（挂客户/整机/单号，写流水）
  const scmt = await commitSaleSerials(db, owner, o, (schk && schk.plan) || [], '');
  if (scmt && scmt.failed && scmt.failed.length && !force) {
    return { error: 'serial_transit_failed', failed: scmt.failed };
  }
  // 整机行：落到客户/日期/销售单/成交价，并记流水可追溯。
  // 若行已手动指定机号(machine_id) → 售出该台；否则按该机型在销售仓的 in-stock 机按建档先后自动挑。
  let machinesSold = [];
  for (const it of items) {
    const info = prodInfo.get(it.product_id) || {};
    const mmid = Number(info.machine_model_id || 0);
    if (!mmid) continue;
    let rows;
    if (it.machine_id) {
      const one = await all(db,
        `SELECT id, machine_no, warehouse_id FROM machines
         WHERE owner=? AND id=? AND model_id=? AND status='instock' AND warehouse_id=?`,
        [owner, it.machine_id, mmid, o.warehouse_id]);
      rows = one.length ? one.slice(0, 1) : [];
    } else {
      rows = await all(db,
        `SELECT id, machine_no, warehouse_id FROM machines
         WHERE owner=? AND model_id=? AND status='instock' AND warehouse_id=?
         ORDER BY id ASC LIMIT ?`,
        [owner, mmid, o.warehouse_id, Number(it.qty)]);
    }
    if (!rows.length) continue;
    const mStmts = [];
    for (const mc of rows) {
      mStmts.push(db.prepare(
        `UPDATE machines SET status='sold', customer_id=?, sale_date=?, sold_sale_id=?, sold_price=? 
         WHERE id=? AND owner=? AND status='instock'`)
        .bind(o.customer_id || null, saleDate, orderId, Number(it.price || 0), mc.id, owner));
      mStmts.push(db.prepare(`INSERT INTO stock_logs(owner,product_id,warehouse_id,type,qty_change,ref_id,created_at) VALUES(?,?,?,?,?,?,?)`)
        .bind(owner, it.product_id, mc.warehouse_id, 'machine_sale', -1, orderId, Date.now()));
      machinesSold.push({ machine_id: mc.id, machine_no: mc.machine_no });
    }
    if (mStmts.length) await db.batch(mStmts);
  }
  // 批次（v3.0）：FEFO 按到期日升序自动扣批，并留流水可追溯「这批货卖给了谁」
  const batchUsed = [];
  for (const it of items) {
    const info = prodInfo.get(it.product_id) || {};
    if (Number(info.machine_model_id || 0)) continue; // 整机无批次
    if (!info.track_batch || info.track_batch !== 1) continue;
    const r = await consumeBatchesFefo(db, owner, it.product_id, o.warehouse_id, Number(it.qty || 0), 'sale', orderId);
    // v3.33 只要动过批次或存在缺口都记录（force 出库时可能 used 为空但 shortage>0）
    if ((r.used && r.used.length) || r.shortage) batchUsed.push({ product_id: it.product_id, used: r.used || [], shortage: r.shortage || 0 });
  }
  await bumpRevision(db, owner);
  return { ok: true, batches: batchUsed, machinesSold, forced: force, neg, negItems, serials: scmt || { shipped: 0, sns: [] } };
}

// ---------- 调拨单 ----------
export async function listTransfers(db, owner, { page = 1, pageSize = 30, status = '', q = '' } = {}) {
  // v3.44：状态筛选 + 单号/备注关键字；返回 total 与数量合计，供前端列表/分页展示
  const where = ['t.owner=?', 't.deleted_at IS NULL'];  // 037 回收站：过滤已删除
  const params = [owner];
  if (status) { where.push('t.status=?'); params.push(status); }
  if (q) { where.push('(t.code LIKE ? OR t.note LIKE ?)'); params.push(`%${q}%`, `%${q}%`); }
  const cond = where.join(' AND ');
  const rows = await all(db,
    `SELECT t.*, (SELECT COALESCE(SUM(ti.qty),0) FROM transfer_items ti WHERE ti.transfer_id=t.id) AS items_qty
       FROM transfers t WHERE ${cond} ORDER BY t.id DESC LIMIT ? OFFSET ?`,
    [...params, pageSize, (page - 1) * pageSize]);
  const c = await first(db, `SELECT COUNT(*) AS n FROM transfers t WHERE ${cond}`, params);
  return { rows, page, pageSize, total: Number(c && c.n || 0) };
}
export const getTransfer = (db, id, owner) => first(db, `SELECT * FROM transfers WHERE id=? AND owner=?`, [id, owner]);
export const getTransferItems = (db, id) => all(db, `SELECT ti.*, p.name AS product_name, p.unit FROM transfer_items ti LEFT JOIN products p ON p.id=ti.product_id WHERE ti.transfer_id=?`, [id]);
export async function createTransfer(db, owner, data, items) {
  // v3.28 账套引用校验：调拨两个仓库 + 明细商品都必须属于本账套
  const badRef = await assertOwnedRefs(db, owner, [
    ['warehouses', data.from_wh, '调出仓库'],
    ['warehouses', data.to_wh, '调入仓库'],
  ]) || await assertItemRefs(db, owner, items, [['products', 'product_id', '商品']]);
  if (badRef) return badRef;
  const code = await nextCode(db, owner, 'transfers', 'TR');
  const r = await run(db,
    `INSERT INTO transfers(owner,code,from_wh,to_wh,status,note,created_at) VALUES(?,?,?,?,?,?,?)`,
    [owner, code, data.from_wh, data.to_wh, 'draft', data.note || '', Date.now()]);
  const tid = lid(r);
  await writeItems(db, 'transfer_items', tid, items, ['product_id', 'qty'], 'transfer_id');
  await bumpRevision(db, owner);
  return tid;
}
export async function confirmTransfer(db, owner, tid) {
  const o = await getTransfer(db, tid, owner);
  if (!o) return { error: 'not_found' };
  if (o.status === 'confirmed') return { error: 'already' };
  if (o.status === 'cancelled') return { error: 'cancelled' };
  const items = await all(db, `SELECT * FROM transfer_items WHERE transfer_id=?`, [tid]);
  // v3.50：账套开启「允许负库存」后，调拨出仓同样不再拦截（源仓可扣成负数，到货后自然回正）
  const neg = await negAllowed(db, owner, false);
  // 出仓库存预校验：普通商品看 inventory.qty；批次商品看「该仓可搬(未过期)批总量」，任一不足则整体拒绝
  for (const it of items) {
    if (await isBatchProduct(db, owner, it.product_id)) {
      const av = await first(db,
        `SELECT COALESCE(SUM(qty),0) AS q FROM product_batches
         WHERE owner=? AND product_id=? AND warehouse_id=? AND qty>0 AND status=1
           AND (expire_at IS NULL OR expire_at='' OR expire_at >= date('now','+8 hours'))`,
        [owner, it.product_id, o.from_wh]);
      if (!neg && Number(av?.q || 0) < Number(it.qty)) return { error: 'insufficient', product_id: it.product_id };
    } else {
      const inv = await first(db, `SELECT qty FROM inventory WHERE owner=? AND product_id=? AND warehouse_id=?`, [owner, it.product_id, o.from_wh]);
      if (!neg && (!inv || Number(inv.qty) < Number(it.qty))) return { error: 'insufficient', product_id: it.product_id };
    }
  }
  const stmts = [];
  const batchWarn = [];
  for (const it of items) {
    // 批次商品：整批搬移(保批号/效期/成本)，批次自洽 + inventory 同步 A- B+
    if (await isBatchProduct(db, owner, it.product_id)) {
      const tb = await transferBatchPool(db, owner, it.product_id, o.from_wh, o.to_wh, Number(it.qty));
      if (tb.shortage > 0) batchWarn.push(`商品#${it.product_id} 批次搬移不足 ${tb.shortage}`);
      // v3.50：缺行也要落成负数 —— 原来只 UPDATE，该仓没有此商品行时
      //   匹配 0 行、静默不动，变成「单据说扣了、账上没动」的账实不符。
      stmts.push(db.prepare(`INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)
        ON CONFLICT(owner,product_id,warehouse_id) DO UPDATE SET qty = qty - ?`)
        .bind(owner, it.product_id, o.from_wh, -Number(it.qty), Number(it.qty)));
      stmts.push(db.prepare(`INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)
        ON CONFLICT(owner,product_id,warehouse_id) DO UPDATE SET qty = qty + ?`)
        .bind(owner, it.product_id, o.to_wh, it.qty, it.qty));
      stmts.push(db.prepare(`INSERT INTO stock_logs(owner,product_id,warehouse_id,type,qty_change,ref_id,created_at) VALUES(?,?,?,?,?,?,?)`)
        .bind(owner, it.product_id, o.from_wh, 'transfer_out', -Number(it.qty), tid, Date.now()));
      stmts.push(db.prepare(`INSERT INTO stock_logs(owner,product_id,warehouse_id,type,qty_change,ref_id,created_at) VALUES(?,?,?,?,?,?,?)`)
        .bind(owner, it.product_id, o.to_wh, 'transfer_in', Number(it.qty), tid, Date.now()));
      continue;
    }
    // v3.50：缺行也要落成负数 —— 原来只 UPDATE，该仓没有此商品行时
    //   匹配 0 行、静默不动，变成「单据说扣了、账上没动」的账实不符。
    stmts.push(db.prepare(`INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)
      ON CONFLICT(owner,product_id,warehouse_id) DO UPDATE SET qty = qty - ?`)
      .bind(owner, it.product_id, o.from_wh, -Number(it.qty), Number(it.qty)));
    stmts.push(db.prepare(`INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)
      ON CONFLICT(owner,product_id,warehouse_id) DO UPDATE SET qty = qty + ?`)
      .bind(owner, it.product_id, o.to_wh, it.qty, it.qty));
    stmts.push(db.prepare(`INSERT INTO stock_logs(owner,product_id,warehouse_id,type,qty_change,ref_id,created_at) VALUES(?,?,?,?,?,?,?)`)
      .bind(owner, it.product_id, o.from_wh, 'transfer_out', -Number(it.qty), tid, Date.now()));
    stmts.push(db.prepare(`INSERT INTO stock_logs(owner,product_id,warehouse_id,type,qty_change,ref_id,created_at) VALUES(?,?,?,?,?,?,?)`)
      .bind(owner, it.product_id, o.to_wh, 'transfer_in', Number(it.qty), tid, Date.now()));
  }
  stmts.push(db.prepare(`UPDATE transfers SET status='confirmed' WHERE id=?`).bind(tid));
  await db.batch(stmts);
  // v3.92 序列号随货换仓：追踪件的 warehouse_id 必须跟着单据走 ——
  //   否则目标仓扫码查不到件、源仓还能"捞出"已经搬走的货（账实不符，且销售出库会被串仓拦截）。
  const ser = await moveSerialsForTransfer(db, owner, o, items, '');
  if (ser.warnings && ser.warnings.length) batchWarn.push(...ser.warnings);
  await bumpRevision(db, owner);
  return { ok: true, warnings: batchWarn.length ? batchWarn : undefined, serials: ser };
}

// 多单位换算（v2.7）：若明细行 unit === 商品大单位名且 big_ratio>0，把 qty(用户录入数) 换算为基准数量写回 it.qty；
// unit 落库为录入单位，缺省时取商品基准单位。仅采购/销售单调用，其余单据（调拨/盘点/库存调整/退货）不调用，仍按基准单位。
async function normalizeItemsUnit(db, owner, items) {
  for (const it of items) {
    if (!it || !it.product_id) continue;
    const p = await first(db, `SELECT unit, big_unit, big_ratio FROM products WHERE id=? AND owner=?`, [it.product_id, owner]);
    if (!p) continue;
    const ratio = Number(p.big_ratio || 0);
    const isBig = p.big_unit && it.unit && it.unit === p.big_unit && ratio > 0;
    if (isBig) it.qty = Math.round((Number(it.qty) || 0) * ratio);
    if (!it.unit) it.unit = isBig ? p.big_unit : (p.unit || '个');
  }
  return items;
}

// 通用：写入明细
async function writeItems(db, table, orderId, items, cols, idCol = 'order_id') {
  for (const it of items) {
    // v3.49 行上序列号：入库即规范化（去空白+大写+去重口径由调用方定，这里只做格式归一）
    const vals = [orderId, ...cols.map(c => (c === 'serial_nos' ? normSerialList(it[c]).join(',') : it[c]))];
    const ph = vals.map(() => '?').join(',');
    await db.prepare(`INSERT INTO ${table}(${idCol},${cols.join(',')}) VALUES(${ph})`).bind(...vals).run();
  }
}
// v3.115 采购申请单明细：含 owner 列（与 sales_quote_items 同口径），writeItems 不写 owner，故单独插入
async function writeRequisitionItems(db, owner, rid, items) {
  for (const it of items) {
    await run(db,
      `INSERT INTO purchase_requisition_items(owner,req_id,product_id,qty,unit,est_price,note) VALUES(?,?,?,?,?,?,?)`,
      [owner, rid, it.product_id, Number(it.qty), it.unit || '', Number(it.est_price || 0), it.note || '']);
  }
}

// 单号自增序号
// 038 单据编号规则：doc_type → 单据表名映射（未配置规则时沿用系统默认前缀）
const DOC_RULE_TABLES = {
  purchase:  ['purchase_orders'],
  sale:      ['sales_orders'],
  stock:     ['sales_returns', 'purchase_returns', 'service_orders'],
  transfer:  ['transfers'],
  stocktake: ['stock_takes'],
  payment:   ['invoices'],
};
const DOC_RULE_DEFAULT_PREFIX = { purchase: 'PR', sale: 'SA', stock: 'RT', transfer: 'TR', stocktake: 'PD', payment: 'INV', voucher: '记-' };
async function docRulesMap(db, owner) {
  const rows = await all(db, `SELECT doc_type, prefix, date_format, seq_digits, include_wh FROM doc_number_rules WHERE owner=?`, [owner]);
  const m = {};
  rows.forEach(r => { m[r.doc_type] = r; });
  return m;
}
function docDatePart(date_format, ts) {
  if (!date_format || date_format === 'NONE') return '';
  const d = new Date(ts + SITE_TZ_OFFSET_MIN * 60000);
  const y = d.getUTCFullYear(), mo = String(d.getUTCMonth() + 1).padStart(2, '0'), da = String(d.getUTCDate()).padStart(2, '0');
  if (date_format === 'YYYYMM') return `${y}${mo}`;
  if (date_format === 'YYMMDD') return `${String(y).slice(2)}${mo}${da}`;
  return `${y}${mo}${da}`;
}
// 按编号规则生成下一号：prefix[+日期][+仓库标识]-流水。规则变更对新单生效不回溯（旧单号不变）
async function nextCodeByRule(db, owner, docType, fallbackPrefix, opts = {}) {
  const rules = await docRulesMap(db, owner);
  const r = rules[docType];
  if (!r) {
    // 未配置规则：沿用旧格式 prefix-YYYYMMDD-XXX
    const ymd = ymdCompact(Date.now(), SITE_TZ_OFFSET_MIN);
    const table = (DOC_RULE_TABLES[docType] || [])[0] || 'sales_orders';
    const like = `${fallbackPrefix}-${ymd}-%`;
    const row = await first(db, `SELECT COUNT(*) c FROM ${table} WHERE code LIKE ?`, [like]);
    const seq = (row ? row.c : 0) + 1;
    return `${fallbackPrefix}-${ymd}-${String(seq).padStart(3, '0')}`;
  }
  const prefix = (r.prefix || fallbackPrefix);
  const datePart = docDatePart(r.date_format, Date.now());
  const whPart = Number(r.include_wh) ? (opts.wh ? `-${String(opts.wh).replace(/[^0-9A-Za-z]/g, '').slice(0, 6)}` : '') : '';
  const table = (DOC_RULE_TABLES[docType] || [])[0] || 'sales_orders';
  const like = `${prefix}${datePart ? '-' + datePart : ''}${whPart}-%`;
  const row = await first(db, `SELECT COUNT(*) c FROM ${table} WHERE code LIKE ?`, [like]);
  const seq = (row ? row.c : 0) + 1;
  return `${prefix}${datePart ? '-' + datePart : ''}${whPart}-${String(seq).padStart(Number(r.seq_digits) || 3, '0')}`;
}
async function nextCode(db, owner, table, prefix) {
  // v3.61：单号里的日期前缀改用站点时区（Workers 是 UTC，原先北京时间 0:00–8:00 建单会写成昨天的日期）
  // v3.77（038）：优先按 doc_number_rules 规则生成；未配置回退旧格式
  const map = { purchase_orders: 'purchase', sales_orders: 'sale', transfers: 'transfer', stock_takes: 'stocktake', sales_returns: 'stock', purchase_returns: 'stock', service_orders: 'stock', invoices: 'payment', sales_quotes: 'salesquote', purchase_requisitions: 'purchasereq' };
  const dt = map[table];
  if (dt) return nextCodeByRule(db, owner, dt, prefix);
  const ymd = ymdCompact(Date.now(), SITE_TZ_OFFSET_MIN);
  const like = `${prefix}-${ymd}-%`;
  const row = await first(db, `SELECT COUNT(*) c FROM ${table} WHERE code LIKE ?`, [like]);
  const seq = (row ? row.c : 0) + 1;
  return `${prefix}-${ymd}-${String(seq).padStart(3, '0')}`;
}

// ---------- 报表 ----------
export async function reportOverview(db, owner) {
  // v3.61：今日/本月聚合起点改按站点时区（原先 setHours(0) 在 UTC 运行时下等于 UTC 零点，对 UTC+8 用户偏移 8 小时）
  const t0 = dayStartTs(Date.now(), SITE_TZ_OFFSET_MIN);
  const month0 = monthStartTs(Date.now(), SITE_TZ_OFFSET_MIN);
  const [counts, todaySales, monthSales, low] = await Promise.all([
    first(db, `SELECT
      (SELECT COUNT(*) FROM products WHERE owner=?) AS products,
      (SELECT COUNT(*) FROM categories WHERE owner=?) AS categories,
      (SELECT COUNT(*) FROM warehouses WHERE owner=?) AS warehouses,
      (SELECT COUNT(*) FROM suppliers WHERE owner=?) AS suppliers,
      (SELECT COUNT(*) FROM customers WHERE owner=?) AS customers`, [owner, owner, owner, owner, owner]),
    first(db, `SELECT COALESCE(SUM(total),0) s FROM sales_orders WHERE owner=? AND status='confirmed' AND created_at>=?`, [owner, t0]),
    first(db, `SELECT COALESCE(SUM(total),0) s FROM sales_orders WHERE owner=? AND status='confirmed' AND created_at>=?`, [owner, month0]),
    first(db, `SELECT COUNT(*) c FROM products p WHERE p.owner=? AND (SELECT COALESCE(SUM(qty),0) FROM inventory WHERE product_id=p.id) <= p.safety_stock`, [owner]),
  ]);
  const payable = (await first(db, `SELECT COALESCE(SUM(total),0) s FROM purchase_orders WHERE owner=? AND status='confirmed'`, [owner])).s;
  const receivable = (await first(db, `SELECT COALESCE(SUM(total),0) s FROM sales_orders WHERE owner=? AND status='confirmed' AND customer_id IS NOT NULL`, [owner])).s;
  const invValue = (await first(db, `SELECT COALESCE(SUM(i.qty * p.cost_price),0) v
      FROM inventory i JOIN products p ON p.id=i.product_id WHERE i.owner=?`, [owner])).v;
  return {
    products: counts.products, categories: counts.categories, warehouses: counts.warehouses,
    suppliers: counts.suppliers, customers: counts.customers,
    today_sales: Number(todaySales.s), month_sales: Number(monthSales.s),
    low_stock: low.c, payable: Number(payable), receivable: Number(receivable),
    inventory_value: Number(invValue),
  };
}
export async function reportSalesByDay(db, owner, days = 14) {
  const rows = await all(db,
    `SELECT date(created_at/1000 + ${TZ_SHIFT_SEC},'unixepoch') AS day, COALESCE(SUM(total),0) AS total, COUNT(*) AS cnt
     FROM sales_orders WHERE owner=? AND status='confirmed' AND created_at >= ?
     GROUP BY day ORDER BY day`,
    [owner, Date.now() - days * 86400000]);
  return rows;
}
export async function reportTopProducts(db, owner, limit = 10) {
  return all(db,
    `SELECT p.id, p.name, p.unit, SUM(si.qty) AS qty, SUM(si.qty*si.price) AS revenue, SUM(si.qty*(si.price-si.cost)) AS profit
     FROM sales_items si JOIN sales_orders so ON so.id=si.order_id JOIN products p ON p.id=si.product_id
     WHERE so.owner=? AND so.status='confirmed'
     GROUP BY p.id ORDER BY revenue DESC LIMIT ?`,
    [owner, limit]);
}
export async function reportLowStock(db, owner, limit = 50) {
  return all(db,
    `SELECT p.id, p.name, p.sku, p.safety_stock, COALESCE((SELECT SUM(qty) FROM inventory WHERE product_id=p.id),0) AS total_qty
     FROM products p WHERE p.owner=? AND (SELECT COALESCE(SUM(qty),0) FROM inventory WHERE product_id=p.id) <= p.safety_stock
     ORDER BY total_qty ASC LIMIT ?`,
    [owner, limit]);
}

// 经营利润表（区间聚合，只读不落库）：
//  - 已确认销售单（sales_orders.status='confirmed'）按销售明细聚合收入/成本/毛利
//  - 已确认采购单（purchase_orders.status='confirmed'）合计进货额
//  - 期末库存成本价值（inventory.qty × product.cost_price）
//  - 按日/按分类的下钻由各明细接口在 index.js 组合，本函数只出区间主表
export async function reportProfit(db, owner, fromTs = 0, toTs = Date.now()) {
  const [sales, cost, purchase, inv, ret] = await Promise.all([
    // 期间已确认销售：金额口径（单价×数量=不含税成交额）
    first(db, `SELECT COALESCE(SUM(total),0) AS revenue, COUNT(*) AS orders
               FROM sales_orders WHERE owner=? AND status='confirmed' AND created_at>=? AND created_at<=?`,
      [owner, fromTs, toTs]),
    // 期间已确认销售的毛利（按明细 cost 精确算），毛利额 = Σ qty×(price-cost)
    first(db, `SELECT COALESCE(SUM(si.qty*(si.price-si.cost)),0) AS gross
               FROM sales_items si JOIN sales_orders so ON so.id=si.order_id
               WHERE so.owner=? AND so.status='confirmed' AND so.created_at>=? AND so.created_at<=?`,
      [owner, fromTs, toTs]),
    // 期间已确认采购额
    first(db, `SELECT COALESCE(SUM(total),0) AS purchased
               FROM purchase_orders WHERE owner=? AND status='confirmed' AND created_at>=? AND created_at<=?`,
      [owner, fromTs, toTs]),
    // 期末库存成本价值（截至 toTs 的账面成本，近似用当前成本价）
    first(db, `SELECT COALESCE(SUM(i.qty*p.cost_price),0) AS inv_value
               FROM inventory i JOIN products p ON p.id=i.product_id WHERE i.owner=?`,
      [owner]),
    // 期间已确认销售退货：金额与毛利回冲（退货使收入与毛利减少）
    first(db, `SELECT COALESCE(SUM(sri.qty*sri.price),0) AS revenue,
                      COALESCE(SUM(sri.qty*(sri.price-sri.cost)),0) AS gross,
                      COUNT(*) AS orders
               FROM sales_return_items sri JOIN sales_returns sr ON sr.id=sri.return_id
               WHERE sr.owner=? AND sr.status='confirmed' AND sr.confirmed_at>=? AND sr.confirmed_at<=?`,
      [owner, fromTs, toTs]),
  ]);
  const retRev = Number(ret.revenue), retGross = Number(ret.gross);
  const revenue = Number(sales.revenue) - retRev;
  const gross = Number(cost.gross) - retGross;
  return {
    revenue,
    orders: Number(sales.orders) - Number(ret.orders),
    returns: { revenue: +retRev.toFixed(2), gross: +retGross.toFixed(2), orders: Number(ret.orders) },
    cost: Number(revenue) - Number(gross),      // 已售商品成本 = 收入 - 毛利
    gross,
    margin: revenue > 0 ? (gross / revenue) * 100 : 0,  // 毛利率 %
    purchased: Number(purchase.purchased),
    inventory_value: Number(inv.inv_value),
    from: fromTs, to: toTs,
  };
}

// 利润表按日下钻（确认销售单逐日收入/毛利/订单，扣减当日确认退货），复用 reportSalesByDay 口径加毛利
export async function reportProfitByDay(db, owner, fromTs = 0, toTs = Date.now()) {
  const rows = await all(db,
    `SELECT date(so.created_at/1000 + ${TZ_SHIFT_SEC},'unixepoch') AS day,
            COALESCE(SUM(si.qty*(si.price-si.cost)),0) AS gross,
            COALESCE(SUM(si.qty*si.price),0) AS revenue,
            COUNT(DISTINCT so.id) AS orders
     FROM sales_items si JOIN sales_orders so ON so.id=si.order_id
     WHERE so.owner=? AND so.status='confirmed' AND so.created_at>=? AND so.created_at<=?
     GROUP BY day`, [owner, fromTs, toTs]);
  // 扣减当日确认的销售退货（同一 day 归并）
  const rets = await all(db,
    `SELECT date(sr.confirmed_at/1000 + ${TZ_SHIFT_SEC},'unixepoch') AS day,
            COALESCE(SUM(sri.qty*(sri.price-sri.cost)),0) AS gross,
            COALESCE(SUM(sri.qty*sri.price),0) AS revenue,
            COUNT(DISTINCT sr.id) AS orders
     FROM sales_return_items sri JOIN sales_returns sr ON sr.id=sri.return_id
     WHERE sr.owner=? AND sr.status='confirmed' AND sr.confirmed_at>=? AND sr.confirmed_at<=?
     GROUP BY day`, [owner, fromTs, toTs]);
  const map = new Map(rows.map(r => [r.day, r]));
  for (const rt of rets) {
    if (!map.has(rt.day)) map.set(rt.day, { day: rt.day, gross: 0, revenue: 0, orders: 0 });
    const m = map.get(rt.day);
    m.gross = +(Number(m.gross) - Number(rt.gross)).toFixed(2);
    m.revenue = +(Number(m.revenue) - Number(rt.revenue)).toFixed(2);
    m.orders = Math.max(0, Number(m.orders) - Number(rt.orders));
  }
  const out = [...map.values()];
  out.sort((a, b) => a.day < b.day ? -1 : 1);
  return out;
}

// 智能补货建议（v2.3）：按仓库计算建议采购量
// 目标库存 = max(安全库存, 近30天日均销量 × 覆盖天数leadDays)；建议量 = 目标库存 - 当前库存(>0 才入选)
// 全部 owner=? 隔离；只读不落库。price 取商品参考进价(cost_price)用于估算采购金额。
export async function reportReorderSuggestions(db, owner, whId, leadDays = 14, windowDays = 30, limit = 50) {
  const from = Date.now() - windowDays * 86400000;
  const rows = await all(db,
    `SELECT p.id, p.name, p.sku, p.unit, p.safety_stock, p.cost_price,
            COALESCE((SELECT SUM(i.qty) FROM inventory i WHERE i.product_id=p.id AND i.owner=? AND i.warehouse_id=?),0) AS stock,
            COALESCE((SELECT SUM(si.qty) FROM sales_items si
                      JOIN sales_orders so ON so.id=si.order_id
                      WHERE si.product_id=p.id AND so.owner=? AND so.status='confirmed' AND so.created_at>=?),0) AS sold
     FROM products p WHERE p.owner=?`,
    [owner, whId, owner, from, owner]);
  const out = [];
  for (const r of rows) {
    const stock = Number(r.stock || 0), safety = Number(r.safety_stock || 0), sold = Number(r.sold || 0);
    const daily = sold / windowDays;
    const need = Math.ceil(daily * leadDays);          // 覆盖期内预估销量
    const target = Math.max(safety, need);             // 目标库存
    const suggest = Math.round((target - stock) * 100) / 100;
    if (suggest <= 0) continue;
    out.push({
      product_id: r.id, name: r.name, sku: r.sku || '', unit: r.unit || '个',
      stock, safety_stock: safety, sold_days: sold, daily_avg: +daily.toFixed(2),
      target_stock: target, suggest_qty: suggest,
      price: Number(r.cost_price || 0), est_amount: +(suggest * Number(r.cost_price || 0)).toFixed(2),
    });
    if (out.length >= limit) break;
  }
  // 紧急性排序：低于安全库存的（stock-safety 越负）越靠前；同为安全线以上则按建议量降序
  out.sort((a, b) => {
    const da = a.stock - a.safety_stock, db2 = b.stock - b.safety_stock;
    if (da < 0 || db2 < 0) return da - db2;             // 有缺货的排前
    return b.suggest_qty - a.suggest_qty;
  });
  return out;
}

// 商品最近采购供应商映射（v3.22 智能补货增强）：用于自动带出供应商，免去手动逐个填
// 取每个商品在「已确认采购单」中最近一次(created_at 最大)的非空 supplier_id
export async function productLastSuppliers(db, owner, productIds) {
  if (!productIds || !productIds.length) return {};
  const ids = [...new Set(productIds.map(Number).filter(Boolean))];
  const ph = ids.map(() => '?').join(',');
  const rows = await all(db,
    `SELECT pi.product_id AS product_id, po.supplier_id AS supplier_id, po.created_at AS created_at
     FROM purchase_items pi JOIN purchase_orders po ON po.id=pi.order_id
     WHERE po.owner=? AND po.supplier_id IS NOT NULL AND pi.product_id IN (${ph})
     ORDER BY po.created_at DESC`,
    [owner, ...ids]);
  const map = {};
  for (const r of rows) { if (!(r.product_id in map)) map[r.product_id] = r.supplier_id; }
  return map;
}

// 供应商历史采购价映射（v3.31 采购开单进阶）：
// 返回该供应商全部「已确认采购单」中每个商品的最近一次采购单价 / 历史均价 / 次数，
// 采购开单选品时自动带出最近价、行内提示均价，减少手工填价。
export async function supplierPriceMap(db, owner, supplierId) {
  const rows = await all(db,
    `SELECT pi.product_id AS product_id, pi.price AS price, po.code AS code, po.created_at AS created_at
     FROM purchase_items pi JOIN purchase_orders po ON po.id=pi.order_id
     WHERE po.owner=? AND po.supplier_id=? AND po.status='confirmed'
       AND pi.product_id IS NOT NULL AND pi.price IS NOT NULL
     ORDER BY po.created_at ASC, po.id ASC`, [owner, supplierId]);
  const map = {};
  for (const r of rows) {
    const id = r.product_id;
    const pr = Number(r.price || 0);
    let e = map[id];
    if (!e) { map[id] = e = { last: pr, avg: pr, count: 0, last_code: r.code || '', last_at: r.created_at || '' }; }
    else { e.avg = (e.avg * e.count + pr) / (e.count + 1); e.avg = Math.round(e.avg * 100) / 100; }
    e.count += 1;
    e.last = pr; e.last_code = r.code || ''; e.last_at = r.created_at || '';
  }
  return map;
}

/* ============ 客户出库记忆（v3.52）：把「他上次买了什么」变成开单时的一键套用数据 ============
 * 与采购侧 supplierPriceMap 对称 —— 采购记「价」，销售记「整张明细」。
 * 配件行业复购率高（同一个客户反复买同一批易损件），开单最费时的不是选商品，
 * 而是「上次那几样再报一遍价」。所以这里返回两样东西：
 *   last     —— 该客户最近一张已出库单的完整明细（数量/单价沿用当时值），一键套用
 *   frequent —— 近 windowDays 内的常购商品 Top N（按购买次数、金额排序），供挑着补
 * 纯只读：只用 sales_orders + sales_items + products，无需新表、无需迁移。
 * 只统计 status='confirmed'（已出库）—— 草稿单不代表客户真的拿走了货；作废单同理排除。
 */
export async function getCustomerReorder(db, owner, customerId, opts = {}) {
  const cid = Number(customerId) || 0;
  if (!cid) return { customer_id: 0, last: null, frequent: [] };
  const now = Number(opts.now || Date.now());
  const windowDays = Number(opts.windowDays || 90);
  const limit = Math.min(Math.max(Number(opts.limit || 8), 1), 30);
  const scanCap = Math.min(Math.max(Number(opts.scanCap || 800), 1), 5000);  // 明细行上限，防极端客户拖慢
  const since = now - windowDays * 86400000;
  const DAY = 86400000;

  const rows = await all(db,
    `SELECT so.id AS order_id, so.code AS code, so.created_at AS created_at,
            si.product_id AS product_id, si.qty AS qty, si.price AS price, si.unit AS unit,
            p.name AS product_name, p.material_code AS product_code, p.spec AS spec,
            p.unit AS base_unit, p.big_unit AS big_unit, p.big_ratio AS big_ratio
     FROM sales_orders so JOIN sales_items si ON si.order_id=so.id
     LEFT JOIN products p ON p.id=si.product_id
     WHERE so.owner=? AND so.customer_id=? AND so.status='confirmed'
     ORDER BY so.created_at DESC, so.id DESC, si.id ASC
     LIMIT ?`, [owner, cid, scanCap]);

  if (!rows.length) return { customer_id: cid, last: null, frequent: [] };

  const mk = (r) => ({
    product_id: r.product_id, product_name: r.product_name || '', product_code: r.product_code || '',
    spec: r.spec || '', qty: Number(r.qty || 0), price: Number(r.price || 0), unit: r.unit || '',
    base_unit: r.base_unit || r.unit || '', big_unit: r.big_unit || '',
    big_ratio: Number(r.big_ratio || 0),
    missing: !r.product_name,   // 商品档案已删 → 前端标灰，不允许直接套用
  });

  // ① 最近一张单（rows 已按单据倒序，取首个 order_id 的全部行）
  const headId = rows[0].order_id;
  const headRows = rows.filter(r => r.order_id === headId);
  const headAt = Number(headRows[0].created_at || 0);
  const last = {
    order_id: headId, code: headRows[0].code || '', at: headAt,
    days_ago: Math.max(0, Math.floor((now - headAt) / DAY)),
    item_count: headRows.length,
    total: Math.round(headRows.reduce((s, r) => s + Number(r.qty || 0) * Number(r.price || 0), 0) * 100) / 100,
    items: headRows.map(mk),
  };

  // ② 近窗口内常购 Top N。窗口内无单则回落到全部历史 ——
  //    否则「刚过 90 天」会让一个老客户突然变成「没有记录」，记忆清零是反直觉的。
  const agg = (list) => {
    const m = new Map();
    for (const r of list) {
      if (!r.product_id) continue;
      let e = m.get(r.product_id);
      if (!e) { e = mk(r); e.times = 0; e.qty_sum = 0; e.amt = 0; e.last_at = 0; e.last_price = Number(r.price || 0); m.set(r.product_id, e); }
      e.times += 1;
      e.qty_sum += Number(r.qty || 0);
      e.amt += Number(r.qty || 0) * Number(r.price || 0);
      const at = Number(r.created_at || 0);
      if (at > e.last_at) {   // rows 是倒序，但这里按时间戳取最大，不依赖顺序
        e.last_at = at; e.last_price = Number(r.price || 0);
        e.qty = Number(r.qty || 0); e.unit = r.unit || '';
      }
    }
    return [...m.values()];
  };
  const inWin = rows.filter(r => Number(r.created_at || 0) >= since);
  const frequent = agg(inWin.length ? inWin : rows)
    .sort((a, b) => (b.times - a.times) || (b.amt - a.amt))
    .slice(0, limit)
    .map(e => ({
      product_id: e.product_id, product_name: e.product_name, product_code: e.product_code,
      spec: e.spec, unit: e.unit || e.base_unit, base_unit: e.base_unit, big_unit: e.big_unit,
      big_ratio: e.big_ratio, missing: e.missing,
      qty: e.qty, price: e.last_price, times: e.times,
      qty_sum: Math.round(e.qty_sum * 1000) / 1000, amount: Math.round(e.amt * 100) / 100,
      last_at: e.last_at, days_ago: Math.max(0, Math.floor((now - e.last_at) / DAY)),
    }));

  return { customer_id: cid, window_days: windowDays, last, frequent };
}

// 全部仓库补货建议（v3.22 增强）：按仓库分别算建议量，返回 [{warehouse_id, warehouse_name, rows}]
export async function reportReorderSuggestionsAll(db, owner, leadDays = 14, windowDays = 30, limitPerWh = 50) {
  const whs = await all(db, `SELECT id, name FROM warehouses WHERE owner=? ORDER BY id`, [owner]);
  const out = [];
  for (const w of whs) {
    const rows = await reportReorderSuggestions(db, owner, w.id, leadDays, windowDays, limitPerWh);
    out.push({ warehouse_id: w.id, warehouse_name: w.name, rows });
  }
  return out;
}

// 智能补货 → 采购单草稿（v3.22 增强）：按 (仓库, 供应商) 分组，每组生成一张草稿采购单
// items: [{product_id, qty, price, warehouse_id, supplier_id?}]；仅落 draft，确认前不触库存
export async function createReorderPurchaseOrders(db, owner, items) {
  if (!Array.isArray(items) || !items.length) return { error: 'empty' };
  const whIds = [...new Set(items.map(i => Number(i.warehouse_id)).filter(Boolean))];
  const whSet = new Set((await all(db, `SELECT id FROM warehouses WHERE owner=?`, [owner])).map(w => w.id));
  for (const wid of whIds) if (!whSet.has(wid)) return { error: 'bad_warehouse', warehouse_id: wid };
  const pids = [...new Set(items.map(i => Number(i.product_id)).filter(Boolean))];
  const pSet = new Set((await all(db, `SELECT id FROM products WHERE owner=?`, [owner])).map(p => p.id));
  for (const pid of pids) if (!pSet.has(pid)) return { error: 'bad_product', product_id: pid };
  // 分组：(warehouse_id, supplier_id||0)
  const groups = new Map();
  for (const it of items) {
    const wid = Number(it.warehouse_id), sid = Number(it.supplier_id || 0);
    const qty = Number(it.qty || 0), price = Number(it.price || 0);
    if (!wid || !it.product_id || !(qty > 0)) continue;
    const key = wid + '|' + sid;
    if (!groups.has(key)) groups.set(key, { warehouse_id: wid, supplier_id: sid || null, items: [] });
    groups.get(key).items.push({ product_id: Number(it.product_id), qty, price });
  }
  if (!groups.size) return { error: 'empty' };
  const created = [];
  for (const g of groups.values()) {
    const id = await createPurchase(db, owner,
      { warehouse_id: g.warehouse_id, supplier_id: g.supplier_id, note: '来自智能补货建议' }, g.items);
    const code = (await first(db, `SELECT code FROM purchase_orders WHERE id=?`, [id]))?.code;
    created.push({ id, code, warehouse_id: g.warehouse_id, supplier_id: g.supplier_id });
  }
  return { created };
}

// ---- 出入库流水台账（审计全量 stock_logs，JOIN 单据号溯源）----
const LOG_TYPE_LABEL = {
  purchase:'采购入库', purchase_cancel:'采购作废', purchase_return:'采购退货',
  sale:'销售出库', sale_cancel:'销售作废', sale_return:'销售退货',
  transfer_in:'调拨入库', transfer_out:'调拨出库',
  adjust:'库存调整', stocktake:'盘点调整', initial:'期初建账'
};
export async function listStockLogs(db, owner, f = {}) {
  const pid = Number(f.product_id) || 0, wid = Number(f.warehouse_id) || 0, typ = (f.type || '').trim();
  const days = Math.min(Math.max(Number(f.days) || 90, 1), 3650);
  const page = Math.max(Number(f.page) || 1, 1), pageSize = Math.min(Math.max(Number(f.pageSize) || 100, 1), 500);
  const cut = Date.now() - days * 86400000;
  const where = ['l.owner=?', 'l.created_at>=?']; const args = [owner, cut];
  if (pid) { where.push('l.product_id=?'); args.push(pid); }
  if (wid) { where.push('l.warehouse_id=?'); args.push(wid); }
  if (typ) { where.push('l.type=?'); args.push(typ); }
  const W = where.join(' AND ');
  const total = await first(db, `SELECT COUNT(*) c FROM stock_logs l WHERE ${W}`, args);
  const rows = await all(db, `
    SELECT l.id,l.type,l.qty_change,l.ref_id,l.created_at,
      p.name AS product_name, p.sku AS sku,
      w.name AS warehouse_name,
      COALESCE(so.code, po.code, tr.code, st.code, sr.code, pr.code) AS ref_code
    FROM stock_logs l
    LEFT JOIN products p ON p.id=l.product_id
    LEFT JOIN warehouses w ON w.id=l.warehouse_id
    LEFT JOIN sales_orders so ON so.id=l.ref_id AND so.owner=l.owner AND l.type IN ('sale','sale_cancel')
    LEFT JOIN purchase_orders po ON po.id=l.ref_id AND po.owner=l.owner AND l.type IN ('purchase','purchase_cancel')
    LEFT JOIN transfers tr ON tr.id=l.ref_id AND tr.owner=l.owner AND l.type IN ('transfer_in','transfer_out')
    LEFT JOIN stock_takes st ON st.id=l.ref_id AND st.owner=l.owner AND l.type='stocktake'
    LEFT JOIN sales_returns sr ON sr.id=l.ref_id AND sr.owner=l.owner AND l.type='sale_return'
    LEFT JOIN purchase_returns pr ON pr.id=l.ref_id AND pr.owner=l.owner AND l.type='purchase_return'
    WHERE ${W}
    ORDER BY l.created_at DESC, l.id DESC
    LIMIT ? OFFSET ?`, [...args, pageSize, (page - 1) * pageSize]);
  return { rows, total: total ? total.c : 0, page, pageSize, labels: LOG_TYPE_LABEL };
}

// ---- 资金收支报表（payments 收付款聚合，作废记录不计）----
export async function reportCashFlow(db, owner, days = 30) {
  days = Math.min(Math.max(Number(days) || 30, 1), 3650);
  const cut = Date.now() - days * 86400000;
  const sum = await first(db, `
    SELECT COALESCE(SUM(CASE WHEN dir='receive' AND voided=0 THEN amount END),0) AS income,
           COALESCE(SUM(CASE WHEN dir='pay' AND voided=0 THEN amount END),0) AS expense
    FROM payments WHERE owner=? AND created_at>=?`, [owner, cut]);
  const byDay = await all(db, `
    SELECT date(created_at/1000 + ${TZ_SHIFT_SEC},'unixepoch') AS day,
      COALESCE(SUM(CASE WHEN dir='receive' AND voided=0 THEN amount END),0) AS income,
      COALESCE(SUM(CASE WHEN dir='pay' AND voided=0 THEN amount END),0) AS expense
    FROM payments WHERE owner=? AND created_at>=? GROUP BY day ORDER BY day`, [owner, cut]);
  const byMethod = await all(db, `
    SELECT method,
      COALESCE(SUM(CASE WHEN dir='receive' AND voided=0 THEN amount END),0) AS income,
      COALESCE(SUM(CASE WHEN dir='pay' AND voided=0 THEN amount END),0) AS expense
    FROM payments WHERE owner=? AND created_at>=? GROUP BY method ORDER BY (income+expense) DESC`, [owner, cut]);
  const income = Number(sum.income || 0), expense = Number(sum.expense || 0);
  return { days, income, expense, net: income - expense, byDay, byMethod };
}

// ---- 库存健康度报表（v3.0）：库龄分桶 / 呆滞资金 / 周转天数 ----
// 库龄 = 距「最后一次出库」的天数；从无出库记录的商品用建档时间起算。
export async function reportInventoryHealth(db, owner, { slowDays = 90, windowDays = 90, top = 10 } = {}) {
  slowDays = Math.min(Math.max(Number(slowDays) || 90, 1), 3650);
  windowDays = Math.min(Math.max(Number(windowDays) || 90, 1), 3650);
  const now = Date.now();
  const inv = await all(db, `
    SELECT i.product_id, i.qty, p.name, p.sku, p.unit, p.cost_price, p.sale_price, p.created_at, p.safety_stock
    FROM inventory i JOIN products p ON p.id=i.product_id
    WHERE i.owner=? AND p.owner=? AND i.qty<>0`, [owner, owner]);
  // 窗口内出库量（用于周转天数）
  const outRows = await all(db, `
    SELECT product_id, SUM(-qty_change) AS out_qty
    FROM stock_logs WHERE owner=? AND qty_change<0 AND created_at>=?
    GROUP BY product_id`, [owner, now - windowDays * DAY_MS]);
  const outMap = new Map(outRows.map(r => [Number(r.product_id), Number(r.out_qty || 0)]));
  // 全历史最后一次出库时间（用于库龄）
  const lastRows = await all(db, `
    SELECT product_id, MAX(created_at) AS last_ts FROM stock_logs
    WHERE owner=? AND qty_change<0 GROUP BY product_id`, [owner]);
  const lastMap = new Map(lastRows.map(r => [Number(r.product_id), Number(r.last_ts || 0)]));

  const agg = new Map();
  for (const r of inv) {
    const pid = Number(r.product_id);
    const a = agg.get(pid) || { product_id: pid, name: r.name, sku: r.sku, unit: r.unit, cost: Number(r.cost_price || 0), qty: 0 };
    a.qty += Number(r.qty || 0);
    agg.set(pid, a);
  }
  const buckets = [
    { key: 'lt30', label: '30天内有动销', test: d => d <= 30 },
    { key: 'd30_90', label: '30-90天未动', test: d => d > 30 && d <= 90 },
    { key: 'd90_180', label: '90-180天未动', test: d => d > 90 && d <= 180 },
    { key: 'gt180', label: '180天以上未动', test: d => d > 180 },
  ];
  const bucketStat = new Map(buckets.map(b => [b.key, { key: b.key, label: b.label, count: 0, qty: 0, value: 0 }]));
  let totalQty = 0, totalValue = 0, cogsWindow = 0, slowQty = 0, slowValue = 0, slowCount = 0;
  const items = [];
  for (const a of agg.values()) {
    const value = Number((a.qty * a.cost).toFixed(2));
    if (a.qty <= 0) continue; // 只统计正库存（负库存属异常数据，不计入资金占用）
    const lastTs = lastMap.get(a.product_id) || Number(inv.find(x => Number(x.product_id) === a.product_id)?.created_at || now);
    const ageDays = Math.max(0, Math.floor((now - lastTs) / DAY_MS));
    const outQty = outMap.get(a.product_id) || 0;
    cogsWindow += outQty * a.cost;
    totalQty += a.qty; totalValue += value;
    const bk = buckets.find(b => b.test(ageDays)) || buckets[3];
    const st = bucketStat.get(bk.key);
    st.count++; st.qty += a.qty; st.value += value;
    if (ageDays > slowDays) { slowQty += a.qty; slowValue += value; slowCount++; }
    items.push({ product_id: a.product_id, name: a.name, sku: a.sku, unit: a.unit, qty: Number(a.qty.toFixed(3)),
      cost: a.cost, value, age_days: ageDays, last_out_at: lastTs || null, out_qty_window: outQty });
  }
  const aging = buckets.map(b => {
    const s = bucketStat.get(b.key);
    return { ...s, qty: Number(s.qty.toFixed(3)), value: Number(s.value.toFixed(2)),
      ratio: totalValue > 0 ? Number((s.value / totalValue * 100).toFixed(1)) : 0 };
  });
  // 周转天数 = 当前库存货值 / (窗口日均出库成本)；无出库则不可计算
  const avgDailyCogs = cogsWindow / windowDays;
  const turnoverDays = avgDailyCogs > 0 ? Math.round(totalValue / avgDailyCogs) : null;
  items.sort((x, y) => y.value - x.value);
  return {
    now, slow_days: slowDays, window_days: windowDays,
    total_qty: Number(totalQty.toFixed(3)),
    total_value: Number(totalValue.toFixed(2)),
    sku_count: items.length,
    aging,
    slow: {
      count: slowCount, qty: Number(slowQty.toFixed(3)), value: Number(slowValue.toFixed(2)),
      ratio_value: totalValue > 0 ? Number((slowValue / totalValue * 100).toFixed(1)) : 0,
    },
    turnover: { days: turnoverDays, cogs_window: Number(cogsWindow.toFixed(2)), avg_daily_cogs: Number(avgDailyCogs.toFixed(2)) },
    top_slow: items.slice(0, top),
  };
}

// ---- 经营驾驶舱聚合（v3.23）：一次请求返回驾驶舱全部决策数据，减少前端并发 ----
// 复用既有报表函数（overview/salesByDay/profit/cashFlow/inventoryHealth/agingReport/lowStock/topProducts），
// 并补两笔驾驶舱专属口径：①本月经营费用（expenses 表，用于算净利）②在修服务工单数。
export async function reportCockpit(db, owner) {
  const now = Date.now();
  // v3.61：驾驶舱「本月经营费用」同样按站点时区取月初
  const month0 = monthStartTs(now, SITE_TZ_OFFSET_MIN);
  const svcOpen = (await first(db,
    `SELECT COUNT(*) c FROM service_orders WHERE owner=? AND status IN ('progress','settle','done')`, [owner])).c;
  const monthExpense = Number((await first(db,
    `SELECT COALESCE(SUM(amount),0) s FROM expenses WHERE owner=? AND voided=0 AND created_at>=?`,
    [owner, month0])).s || 0);
  const [overview, sales14, profit, cash, inventory, ar, ap, lowStock, topProducts] = await Promise.all([
    reportOverview(db, owner),
    reportSalesByDay(db, owner, 14),
    reportProfit(db, owner, month0, now),
    reportCashFlow(db, owner, 30),
    reportInventoryHealth(db, owner, { slowDays: 90, windowDays: 90, top: 8 }),
    agingReport(db, owner, 'receive'),
    agingReport(db, owner, 'pay'),
    reportLowStock(db, owner, 10),
    reportTopProducts(db, owner, 5),
  ]);
  // 本月净利 = 毛利 - 本月费用（毛利已扣退货；费用仅取 confirmed 且本月）
  const netProfit = Number((Number(profit.gross) - monthExpense).toFixed(2));
  return {
    now, month0,
    overview,
    sales14,
    profit: { ...profit, month_expense: monthExpense, net_profit: netProfit },
    cash,
    inventory,
    ar, ap,
    low_stock: lowStock,
    top_products: topProducts,
    service_open: Number(svcOpen || 0),
  };
}

/* ================= v3.27 待办中心（全端共用聚合） =================
   把「今天该处理什么」一次算清，供网页端工作台与安卓端「待办」页共用同一口径，
   避免两端各写一套 SQL 导致数字对不上（同类问题在 v3.23 驾驶舱上已踩过一次）。
   返回 items 数组，每项：{key,label,count,amount,level,page,hint}
     level: danger=需立即处理 / warn=尽快 / info=知悉即可
     page : 建议跳转的前端页 id（两端各自映射到自家路由）
   金额类 amount 仅在收款/付款/待确认单据上有意义，其余为 0。 */
export async function reportTodos(db, owner) {
  const now = Date.now();
  const p8 = 8 * 3600 * 1000;                                   // 北京时间偏移
  const day = new Date(now + p8).toISOString().slice(0, 10);     // 今天
  const day30 = new Date(now + p8 + 30 * 86400000).toISOString().slice(0, 10);
  const [sDraft, sDueCus, sDueRetail, pDraft, pUnpaid, tDraft, stkCounting, stkReview, expB, lowS, highS, cFollow, svcOpen, sWaitShip, pWaitIn, appPending, msgUnread] = await Promise.all([
    first(db, `SELECT COUNT(*) AS n, COALESCE(SUM(total),0) AS amt FROM sales_orders WHERE owner=? AND status='draft' AND deleted_at IS NULL`, [owner]),
    // 应收：必须挂到具体客户才算「客户欠款」，口径与 reportCockpit.receivable / 账龄分析保持一致。
    // 匿名零售单（customer_id IS NULL）不是会计意义上的应收，单列一项，避免与驾驶舱数字对不上。
    first(db, `SELECT COUNT(*) AS n, COALESCE(SUM(total-settle),0) AS amt FROM sales_orders
               WHERE owner=? AND status='confirmed' AND total>settle AND customer_id IS NOT NULL AND deleted_at IS NULL`, [owner]),
    first(db, `SELECT COUNT(*) AS n, COALESCE(SUM(total-settle),0) AS amt FROM sales_orders
               WHERE owner=? AND status='confirmed' AND total>settle AND customer_id IS NULL AND deleted_at IS NULL`, [owner]),
    first(db, `SELECT COUNT(*) AS n, COALESCE(SUM(total),0) AS amt FROM purchase_orders WHERE owner=? AND status='draft' AND deleted_at IS NULL`, [owner]),
    first(db, `SELECT COUNT(*) AS n, COALESCE(SUM(total-settle),0) AS amt FROM purchase_orders
               WHERE owner=? AND status='confirmed' AND total>settle AND deleted_at IS NULL`, [owner]),
    first(db, `SELECT COUNT(*) AS n FROM transfers WHERE owner=? AND status='draft' AND deleted_at IS NULL`, [owner]),
    first(db, `SELECT COUNT(*) AS n FROM stock_takes WHERE owner=? AND status='counting'`, [owner]),
    first(db, `SELECT COUNT(*) AS n FROM stock_takes WHERE owner=? AND status='reviewing'`, [owner]),
    first(db, `SELECT
                 SUM(CASE WHEN expire_at < ? THEN 1 ELSE 0 END) AS expired,
                 SUM(CASE WHEN expire_at >= ? AND expire_at <= ? THEN 1 ELSE 0 END) AS expiring
               FROM product_batches
               WHERE owner=? AND qty>0 AND status=1 AND IFNULL(expire_at,'')<>''`,
      [day, day, day30, owner]),
    // 低库存口径与 reportLowStock 保持完全一致（含 safety_stock=0 且零库存者）
    first(db, `SELECT COUNT(*) AS n FROM products p WHERE p.owner=? AND p.deleted_at IS NULL
               AND (SELECT COALESCE(SUM(qty),0) FROM inventory WHERE product_id=p.id) <= p.safety_stock`, [owner]),
    // 高库存口径：设置过库存上限(max_stock>0)且当前库存 >= 上限
    first(db, `SELECT COUNT(*) AS n FROM products p WHERE p.owner=? AND p.deleted_at IS NULL AND p.max_stock > 0
               AND (SELECT COALESCE(SUM(qty),0) FROM inventory WHERE product_id=p.id) >= p.max_stock`, [owner]),
    first(db, `SELECT COUNT(*) AS n FROM customers WHERE owner=? AND deleted_at IS NULL AND next_follow_at IS NOT NULL AND next_follow_at<=?`, [owner, now]),
    first(db, `SELECT COUNT(*) AS n FROM service_orders WHERE owner=? AND status IN ('open','progress','settle')`, [owner]),
    // v3.72 待出库销售单：已确认但未标记出库（shipped_at IS NULL）
    first(db, `SELECT COUNT(*) AS n, COALESCE(SUM(total),0) AS amt FROM sales_orders
               WHERE owner=? AND status='confirmed' AND shipped_at IS NULL AND deleted_at IS NULL`, [owner]),
    // v3.72 待入库采购单：已确认但未标记入库（received_at IS NULL）
    first(db, `SELECT COUNT(*) AS n, COALESCE(SUM(total),0) AS amt FROM purchase_orders
               WHERE owner=? AND status='confirmed' AND received_at IS NULL AND deleted_at IS NULL`, [owner]),
    // 037 审批待办 + 消息未读（工作台红点合并）
    first(db, `SELECT COUNT(*) AS n FROM approval_flows WHERE owner=? AND status='pending'`, [owner]),
    first(db, `SELECT COUNT(*) AS n FROM messages WHERE owner=? AND is_read=0`, [owner]),
  ]);

  const items = [];
  const add = (key, label, count, level, page, hint, amount = 0) => {
    const n = Number(count || 0);
    if (!n) return;
    items.push({ key, label, count: n, amount: Number(Number(amount || 0).toFixed(2)), level, page, hint });
  };
  const expired = Number(expB?.expired || 0), expiring = Number(expB?.expiring || 0);
  const m = n => '¥' + Number(n || 0).toLocaleString('zh-CN', { maximumFractionDigits: 0 });

  add('batch_expired', '批次已过期', expired, 'danger', 'batches', '立即隔离，禁止出库');
  add('stk_review', '盘点待复核', stkReview?.n, 'danger', 'stocktakes', '复核后过账生成盈亏');
  add('sale_wait_ship', '待出库销售单', sWaitShip?.n, 'warn', 'sale', '已确认未出库，请安排发货', sWaitShip?.amt);
  add('pur_wait_in', '待入库采购单', pWaitIn?.n, 'warn', 'purchase', '已确认未入库，请收货入库', pWaitIn?.amt);
  add('sale_draft', '待确认销售单', sDraft?.n, 'warn', 'sale', '确认后才会扣库存', sDraft?.amt);
  add('pur_draft', '待确认采购单', pDraft?.n, 'warn', 'purchase', '确认后才会入库', pDraft?.amt);
  add('tr_draft', '待确认调拨单', tDraft?.n, 'warn', 'transfer', '确认后才会移库');
  add('stk_counting', '盘点进行中', stkCounting?.n, 'warn', 'stocktakes', '录入实盘数后提交复核');
  add('sale_due_cus', '客户欠款（应收）', sDueCus?.n, 'warn', 'finance', '口径与驾驶舱/账龄分析一致', sDueCus?.amt);
  add('sale_due_retail', '零售单未收款', sDueRetail?.n, 'warn', 'sale', '无客户单据，收款后请记收款', sDueRetail?.amt);
  add('pur_unpaid', '未付款采购单', pUnpaid?.n, 'warn', 'finance', '付款后记付款', pUnpaid?.amt);
  add('crm_follow', '客户待跟进', cFollow?.n, 'warn', 'crm', '已到计划跟进时间');
  add('batch_expiring', '批次临期（30 天内）', expiring, 'warn', 'batches', '优先出库或做效期处理');
  add('svc_open', '在修工单', svcOpen?.n, 'info', 'service', '待维修 / 维修中 / 待结算');
  add('low_stock', '低库存商品', lowS?.n, 'info', 'inventory', '低于安全库存，建议补货');
  add('high_stock', '高库存商品', highS?.n, 'info', 'inventory', '超过库存上限，建议促销或调拨');
  // 037 审批待办 + 消息未读（工作台红点合并待办+未读）
  add('approval_pending', '单据待审批', appPending?.n, 'warn', 'approvals', '提交审批的单据等待审核');
  add('msg_unread', '未读消息', msgUnread?.n, 'info', 'messages', '系统消息未读，点击查看');

  const total = items.reduce((s, x) => s + x.count, 0);
  const amount = items.reduce((s, x) => s + Number(x.amount || 0), 0);
  const urgent = items.filter(x => x.level === 'danger').reduce((s, x) => s + x.count, 0);
  return { now, day, items, kinds: items.length, total, amount: Number(amount.toFixed(2)), urgent, amount_text: m(amount) };
}

// ---- 单据撤单（基于 stock_logs 精确回滚，不依赖业务规则反推）----
// 单据被 cancel 后，对应 stock_logs 不可删（审计追溯），但需要"反向操作"把库存改回去：
// 1) 读 stock_logs WHERE ref_id=? AND owner=? 得到该单据引发的全部库存变化
// 2) 按 (product_id, warehouse_id) GROUP SUM qty_change 得到每 (商品,仓库) 的总净影响
// 3) 反号 UPDATE inventory（不能简单"删"原 qty，因为之后可能还有 adjust/sale 等，已累计的 qty 是被这些操作叠加后的状态——减净影响 = 还原到下单前）
// 4) 追加 type='cancel_*' 反向 stock_logs（与正向一一对应，反号）
export async function cancelOrder(db, owner, orderId, orderTable, refCol, cancelLogType) {
  // v3.49：取全行 —— 序列号回退要按 code(凭证号) 与 supplier_id 定位
  const order = await first(db, `SELECT * FROM ${orderTable} WHERE id=? AND owner=?`, [orderId, owner]);
  if (!order) return { error: 'not_found' };
  if (order.status === 'cancelled') return { error: 'already_cancelled' };
  if (order.status !== 'confirmed') return { error: 'not_confirmed' };

  // ref_id 是各业务表独立自增的 id，不同单据可能撞号（如 transfer#1 与 sale#1），
  // 回滚必须限定为本单据正向类型写出的流水，避免串扰他单日志。
  const baseTypes = orderTable === 'transfers'
    ? ['transfer_out', 'transfer_in']
    : orderTable === 'sales_orders' ? ['sale'] : ['purchase'];
  const typeClause = baseTypes.map(() => 'type = ?').join(' OR ');
  const logs = await all(db,
    `SELECT product_id, warehouse_id, qty_change FROM stock_logs WHERE ref_id=? AND owner=? AND (${typeClause})`,
    [orderId, owner, ...baseTypes]);
  void refCol; // transfer 的 ref_id 字段存的就是 transfer_id，与 cancelOrder 复用同一 ref_id 语义

  const stmts = [];
  const sum = new Map();
  for (const l of logs) {
    const k = `${l.product_id}|${l.warehouse_id}`;
    sum.set(k, (sum.get(k) || 0) + Number(l.qty_change || 0));
  }
  for (const [k, delta] of sum.entries()) {
    const [pid, wid] = k.split('|').map(Number);
    // v3.50：缺行也要落成负数 —— 原来只 UPDATE，该仓没有此商品行时
    //   匹配 0 行、静默不动，变成「单据说扣了、账上没动」的账实不符。
    stmts.push(db.prepare(`INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)
      ON CONFLICT(owner,product_id,warehouse_id) DO UPDATE SET qty = qty - ?`)
      .bind(owner, pid, wid, -Number(delta), Number(delta)));
    stmts.push(db.prepare(`INSERT INTO stock_logs(owner,product_id,warehouse_id,type,qty_change,ref_id,created_at) VALUES(?,?,?,?,?,?,?)`).bind(owner, pid, wid, cancelLogType, -delta, orderId, Date.now()));
  }
  // sales_orders / purchase_orders 有 settle 列（已收/已付缓存），作废时清零；transfers 无此列
  const hasSettle = orderTable === 'sales_orders' || orderTable === 'purchase_orders';
  stmts.push(db.prepare(`UPDATE ${orderTable} SET status='cancelled'${hasSettle ? ', settle=0' : ''} WHERE id=? AND owner=?`).bind(orderId, owner));

  // 批次台账同步回滚（v3.11 bug 修复）：销售出库走 FEFO 扣批(consumeBatchesFefo)、采购入库建批(addBatchStock)，
  // 单据作废时除回滚库存主量外，必须把该单产生的批次量反号冲回，并追加反向 batch_moves 流水（审计可追溯）。
  // transfers 不涉批次（无 addBatchStock/consumeBatchesFefo 调用），service 领料在工单作废逻辑另置。
  const batchRefTypes = orderTable === 'sales_orders' ? ['sale']
    : orderTable === 'purchase_orders' ? ['purchase'] : null;
  if (batchRefTypes) {
    const bWhere = batchRefTypes.map(() => 'ref_type = ?').join(' OR ');
    const bLogs = await all(db,
      `SELECT batch_id, product_id, warehouse_id, qty_change FROM batch_moves
       WHERE owner=? AND ref_id=? AND (${bWhere})`, [owner, orderId, ...batchRefTypes]);
    if (bLogs.length) {
      const now = Date.now();
      for (const bl of bLogs) {
        // qty_change 出批为负(回滚相加)、入批为正(回滚相减)，统一用 减去原值 实现反号
        stmts.push(db.prepare(
          `UPDATE product_batches SET qty = qty - ?, updated_at = ? WHERE id = ? AND owner = ?`)
          .bind(bl.qty_change, now, bl.batch_id, owner));
        stmts.push(db.prepare(
          `INSERT INTO batch_moves(owner,batch_id,product_id,warehouse_id,qty_change,ref_type,ref_id,created_at)
           VALUES(?,?,?,?,?,?,?,?)`)
          .bind(owner, bl.batch_id, bl.product_id, bl.warehouse_id, -bl.qty_change, cancelLogType, orderId, now));
      }
    }
  }

  await db.batch(stmts);
  // 整机销售回退（v3.2）：取消销售单时，把经该单售出的机器置回在库 instock（保留原仓库、清客户/日期/成交价）
  let machinesReverted = 0;
  if (orderTable === 'sales_orders') {
    const mrows = await all(db,
      `SELECT id FROM machines WHERE owner=? AND sold_sale_id=? AND status='sold'`, [owner, orderId]);
    if (mrows.length) {
      const mStmts = [];
      for (const mc of mrows) {
        mStmts.push(db.prepare(
          `UPDATE machines SET status='instock', customer_id=NULL, sale_date=NULL, sold_sale_id=NULL, sold_price=NULL
           WHERE id=? AND owner=? AND status='sold'`).bind(mc.id, owner));
      }
      await db.batch(mStmts);
      machinesReverted = mrows.length;
    }
  }
  // v3.49 序列号：按凭证号反查并回退（销售→回在库；采购→退供应商）。只写反向流水，不物理删。
  let serialsReverted = 0; const serialFailed = [];
  if (orderTable === 'sales_orders' || orderTable === 'purchase_orders') {
    const srb = await rollbackSerialsByRef(db, owner, {
      table: orderTable, code: order.code,
      partyId: orderTable === 'purchase_orders' ? (order.supplier_id || null) : null,
    });
    serialsReverted = (srb && srb.reverted) || 0;
    if (srb && srb.failed && srb.failed.length) serialFailed.push(...srb.failed);
  }
  await bumpRevision(db, owner);
  return { ok: true, reverted: sum.size, machinesReverted, serialsReverted, serialFailed };
}

export async function cancelPurchase(db, owner, orderId) {
  return cancelOrder(db, owner, orderId, 'purchase_orders', 'order_id', 'cancel_purchase');
}
export async function cancelSale(db, owner, orderId) {
  return cancelOrder(db, owner, orderId, 'sales_orders', 'order_id', 'cancel_sale');
}
export async function cancelTransfer(db, owner, orderId) {
  return cancelOrder(db, owner, orderId, 'transfers', 'transfer_id', 'cancel_transfer');
}

// ========== SaaS 多账套 / 邀请码 ==========
// 兼容说明：v1.0 单租户期间，业务表 owner 列 = user.id；v1.1 自动给每个 user 建一个 workspace(id=user.id)，原数据无缝沿用。

// 生成 8 位邀请码（大写字母+数字，去掉易混淆的 I/O/0/1）
function genInviteCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  const buf = new Uint8Array(8);
  crypto.getRandomValues(buf);
  for (let i = 0; i < 8; i++) s += chars[buf[i] % chars.length];
  return s;
}

// 注册后调用：为 user 建一个默认个人账套（id=user.id）+ 成员=owner
// 单租户兼容：workspace.id 直接 = user.id，老业务数据 owner 列无感
// ---- 纯邀请制 SaaS 入驻 / 账套生命周期 ----

// 系统当前是否有任何账套（空系统=首个用户可建企业账套成为老板）
export async function systemHasWorkspaces(db) {
  const r = await first(db, `SELECT COUNT(*) AS c FROM workspaces`);
  return (r && r.c > 0);
}

// 建账套（type=company/personal），status 默认 initial（期初建账中，业务被门禁）
export async function createWorkspaceOfType(db, userId, { name, type = 'company', contact = '', phone = '', address = '', industry = '' }) {
  if (!name) return { error: 'name_required' };
  const now = Date.now();
  const r = await run(db,
    `INSERT INTO workspaces(name, type, owner_user_id, status, contact, phone, address, industry, created_at)
     VALUES(?,?,?,?,?,?,?,?,?)`,
    [name, type, userId, 'initial', contact, phone, address, industry, now]);
  const wid = lid(r);
  await run(db,
    `INSERT INTO workspace_members(workspace_id, user_id, role, joined_at) VALUES(?,?,?,?)`,
    [wid, userId, 'owner', now]);
  return { id: wid };
}

// 已登录用户另建新账套（owner 为多分支/多账套扩展用），status=initial 需再走开账
export async function createWorkspace(db, userId, { name, type = 'company', contact = '', phone = '', address = '', industry = '' }) {
  return createWorkspaceOfType(db, userId, { name, type, contact, phone, address, industry });
}

// ================= 行业预置账套模板（v3.20：注册/开账按行业自动预置初始化数据）=================
// 每个行业给出开箱即用的「商品分类 + 仓库(网点)」清单。分类/仓库为空才预置（幂等），
// 已被用户手动维护过的不覆盖。owner=workspace id（D1 用账套 id 当 owner 隔离）
/* ================= 功能模块字典（v3.26） =================
 * 页面级模块粒度：与前端 NAV_GROUPS 的 pages[0] 一一对应。
 * 行业模板通过 `disabled` 声明「本行业默认不启用」的模块，其余全开——
 * 用「黑名单」而非「白名单」是为了保守：将来新增模块默认对所有行业可见，
 * 不会因为模板没更新而让老用户突然少功能。
 * 用户可随时在「系统工具 → 功能模块」里手动改（workspaces.features 存启用清单）。
 */
export const MODULES = [
  // gate: 'hard' = 服务端硬门禁（禁用后 API 一律 403，不可绕过）
  //       'soft' = 仅前端隐藏入口（工作台/AI/备份/权限属落地页与运维刚需，后端放行防自锁）
  { id: 'dash', label: '工作台', group: 'oper', gate: 'soft' },
  { id: 'reports', label: '报表分析', group: 'oper', gate: 'hard' },
  { id: 'wreport', label: '网点报表', group: 'oper', gate: 'hard' },
  { id: 'finance', label: '财务管理', group: 'oper', gate: 'hard' },
  { id: 'vouchers', label: '记账凭证', group: 'acct', gate: 'hard' },
  { id: 'accounts', label: '会计科目', group: 'acct', gate: 'hard' },
  { id: 'ledger', label: '明细账', group: 'acct', gate: 'hard' },
  { id: 'balances', label: '试算平衡', group: 'acct', gate: 'hard' },
  { id: 'bsheet', label: '资产负债表', group: 'acct', gate: 'hard' },
  { id: 'products', label: '商品管理', group: 'biz', gate: 'hard' },
  { id: 'purchase', label: '采购进货', group: 'biz', gate: 'hard' },
  { id: 'sale', label: '销售开单', group: 'biz', gate: 'hard' },
  { id: 'inventory', label: '库存管理', group: 'biz', gate: 'hard' },
  { id: 'racks', label: '货位管理', group: 'biz', gate: 'hard' },
  { id: 'crm', label: '客户关系', group: 'cust', gate: 'hard' },
  { id: 'service', label: '售后工单', group: 'cust', gate: 'hard' },
  { id: 'machines', label: '整机档案', group: 'cust', gate: 'hard' },
  { id: 'models', label: '机型/适配', group: 'cust', gate: 'hard' },
  { id: 'parties', label: '往来单位', group: 'cust', gate: 'hard' },
  { id: 'employees', label: '员工管理', group: 'hr', gate: 'hard' },
  { id: 'rbac', label: '角色与权限', group: 'hr', gate: 'soft' },
  { id: 'backup', label: '数据备份', group: 'sys', gate: 'soft' },
  { id: 'export', label: '数据导出', group: 'sys', gate: 'soft' },
];
export const MODULE_IDS = MODULES.map(m => m.id);
/** 硬门禁模块清单（服务端强制拦截的模块 id） */
export const HARD_GATE_IDS = MODULES.filter(m => m.gate === 'hard').map(m => m.id);

// ---------- 模块定制（v3.29）：重命名 / 排序 / 分组重命名 ----------
// 存储表：module_customizations（迁移 025_module_customization.sql），每账套一行，JSON 落字段。
// 注意：本段实现曾于 v3.33-v3.35 合并中丢失，导致 index.js / v329 测试引用悬空；此处按
// v329_custom_module.test.mjs 的契约补齐，使构建与定制功能恢复正常。
const MODULE_GROUPS = [...new Set(MODULES.map(m => m.group))];

/** 纯函数：把账套定制叠加到 MODULES 上，返回新数组（不改原数组） */
export function applyModuleCustomization(modules, cust) {
  cust = cust || {};
  const rename = cust.rename || {};
  const groupRename = cust.group_rename || {};
  const order = Array.isArray(cust.order) ? cust.order.filter(id => MODULE_IDS.includes(id)) : null;
  const mapped = modules.map(m => {
    const nm = { ...m };
    if (rename[m.id]) nm.label = String(rename[m.id]);
    if (groupRename[m.group]) nm.group = String(groupRename[m.group]);
    return nm;
  });
  if (!order || !order.length) return mapped;
  // order 中的模块按序前置，其余保持原相对顺序排末
  const inOrder = order.map(id => mapped.find(m => m.id === id)).filter(Boolean);
  const rest = mapped.filter(m => !order.includes(m.id));
  return [...inOrder, ...rest];
}

/** 读取账套模块定制；无记录返回默认空定制
 *
 * 🔴 读失败（典型：`module_customizations` 表缺失）**不抛异常**。
 * 本函数是 `/api/settings/modules` 首屏引导链路上的一环，一次缺表曾让整个 ERP 首页
 * 每次加载都 500（error code 1101），而前端 `loadFeatures()` 的 catch 又把它吞了 →
 * 界面照常显示、模块开关与行业术语静默失效、且在别的设备改了开关这台永远同步不过来。
 * 「缺表」不该升级成「整个应用打不开」，故此处降级为默认值。
 *
 * ⚠ 返回值是**数据契约**（前端定制编辑器直接消费），故只含定制本身三个字段；
 *   降级与否由 `moduleCustomHealth()` 单独探测，不污染契约、也不与既有断言冲突。
 */
export async function getModuleCustomization(db, wsid) {
  try {
    const row = await db.prepare(
      `SELECT rename, module_order, group_rename FROM module_customizations WHERE workspace_id=?`
    ).bind(wsid).first();
    if (!row) return { rename: {}, order: null, group_rename: {} };
    let rename = {}, order = null, group_rename = {};
    try { rename = row.rename ? JSON.parse(row.rename) : {}; } catch (e) { rename = {}; }
    try { order = row.module_order ? JSON.parse(row.module_order) : null; } catch (e) { order = null; }
    try { group_rename = row.group_rename ? JSON.parse(row.group_rename) : {}; } catch (e) { group_rename = {}; }
    return { rename: rename || {}, order, group_rename: group_rename || {} };
  } catch (e) {
    console.error('[schema] getModuleCustomization 降级（疑似缺表，功能将不可用）:',
      String((e && e.message) || e));
    return { rename: {}, order: null, group_rename: {} };
  }
}

/** 库结构哨兵：探测模块定制表是否真的可用
 *
 * 与上面那个「降级不抛」配套 —— 允许降级，但**不允许静默**。首屏接口把结果作为
 * `schema_ok` 回传，让「缺表」在接口层就可观测，而不是又一次变成界面上看不见的错。
 * 配套离线防线：`tools/schema_drift_check.py`（已纳入 acceptance.sh 第 7 段）。
 */
export async function moduleCustomHealth(db) {
  try {
    await db.prepare(`SELECT 1 FROM module_customizations LIMIT 1`).first();
    return { ok: true, err: '' };
  } catch (e) {
    return { ok: false, err: String((e && e.message) || e) };
  }
}

/** 写入账套模块定制；非法 key（非模块 id / 非合法分组）静默剔除，不报错 */
export async function setModuleCustomization(db, wsid, patch) {
  patch = patch || {};
  const rename = {};
  if (patch.rename && typeof patch.rename === 'object') {
    for (const k of Object.keys(patch.rename)) {
      if (MODULE_IDS.includes(k)) rename[k] = String(patch.rename[k]);
    }
  }
  const group_rename = {};
  if (patch.group_rename && typeof patch.group_rename === 'object') {
    for (const k of Object.keys(patch.group_rename)) {
      if (MODULE_GROUPS.includes(k)) group_rename[k] = String(patch.group_rename[k]);
    }
  }
  let order = null;
  if (Array.isArray(patch.order)) {
    const ids = patch.order.filter(id => MODULE_IDS.includes(id));
    order = ids.length ? ids : null;
  }
  await db.prepare(
    `INSERT INTO module_customizations(workspace_id, rename, module_order, group_rename, updated_at)
     VALUES(?,?,?,?,?)
     ON CONFLICT(workspace_id) DO UPDATE SET rename=excluded.rename, module_order=excluded.module_order, group_rename=excluded.group_rename, updated_at=excluded.updated_at`
  ).bind(wsid, JSON.stringify(rename), order ? JSON.stringify(order) : null, JSON.stringify(group_rename), Date.now()).run();
  return { ok: true, rename, order, group_rename };
}

// ---------- 自定义字段（v3.29 Custom Fields，EAV 存储，依赖迁移 022）----------
// 本段实现曾于 v3.33-v3.35 合并中丢失，现随 v329_custom_module.test.mjs 的契约补齐。
const CF_ENTITY_TYPES = ['product', 'customer', 'supplier'];
const CF_FIELD_TYPES = ['text', 'textarea', 'int', 'num', 'date', 'select', 'bool'];
const CF_KEY_RE = /^[a-z_][a-z0-9_]{0,39}$/;

function normCfDef(r) {
  let options = null;
  try { options = r.options_json ? JSON.parse(r.options_json) : null; } catch (e) { options = null; }
  return {
    id: r.id, owner: r.owner, entity_type: r.entity_type, key: r.field_key,
    label: r.label, type: r.field_type, options,
    required: !!r.required, show_in_list: !!r.show_in_list, sort_order: r.sort_order,
  };
}

export async function upsertCustomFieldDef(db, owner, entityType, def) {
  if (!CF_ENTITY_TYPES.includes(entityType)) return { error: 'bad_entity_type' };
  const key = String(def.key || '').trim();
  if (!CF_KEY_RE.test(key)) return { error: 'bad_key（仅 [a-z_] 开头，限 40 字符）' };
  const type = String(def.type || '');
  if (!CF_FIELD_TYPES.includes(type)) return { error: 'bad_type' };
  if (type === 'select' && (!Array.isArray(def.options) || !def.options.length)) return { error: 'select 需 options' };
  const label = String(def.label || key);
  const optionsJson = type === 'select' ? JSON.stringify(def.options) : null;
  const required = def.required ? 1 : 0;
  const showInList = def.show_in_list ? 1 : 0;
  // v3.45：支持显式 sort_order（数字，默认 100）。新增时写入；已存在时仅在显式传入才覆盖。
  const rawSort = def.sort_order;
  const hasSort = !(rawSort === undefined || rawSort === null || rawSort === '' || isNaN(Number(rawSort)));
  const sortOrder = hasSort ? Number(rawSort) : 100;
  const now = new Date().toISOString();
  const existing = await db.prepare(
    `SELECT id FROM custom_field_defs WHERE owner=? AND entity_type=? AND field_key=?`
  ).bind(owner, entityType, key).first();
  if (existing) {
    await db.prepare(
      `UPDATE custom_field_defs SET label=?, field_type=?, options_json=?, required=?, show_in_list=?, sort_order=COALESCE(?, sort_order), updated_at=?
       WHERE owner=? AND entity_type=? AND field_key=?`
    ).bind(label, type, optionsJson, required, showInList, hasSort ? sortOrder : null, now, owner, entityType, key).run();
    return { ok: true, id: existing.id, updated: true };
  }
  const r = await db.prepare(
    `INSERT INTO custom_field_defs(owner, entity_type, field_key, label, field_type, options_json, required, show_in_list, sort_order, created_at, updated_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?)`
  ).bind(owner, entityType, key, label, type, optionsJson, required, showInList, sortOrder, now, now).run();
  return { ok: true, id: lid(r) };
}

export async function listCustomFieldDefs(db, owner, entityType) {
  const rows = await db.prepare(
    `SELECT id, owner, entity_type, field_key, label, field_type, options_json, required, show_in_list, sort_order
     FROM custom_field_defs WHERE owner=? AND entity_type=? ORDER BY sort_order, id`
  ).bind(owner, entityType).all();
  return (rows.results || []).map(normCfDef);
}

export async function listAllCustomFieldDefs(db, owner) {
  const rows = await db.prepare(
    `SELECT id, owner, entity_type, field_key, label, field_type, options_json, required, show_in_list, sort_order
     FROM custom_field_defs WHERE owner=? ORDER BY sort_order, id`
  ).bind(owner).all();
  const out = {};
  for (const r of (rows.results || [])) (out[r.entity_type] = out[r.entity_type] || []).push(normCfDef(r));
  return out;
}

export async function deleteCustomFieldDef(db, owner, entityType, key) {
  // 删定义同时清空该字段全部值（EAV 孤儿清理）
  await db.prepare(
    `DELETE FROM entity_attributes WHERE owner=? AND entity_type=? AND field_key=?`
  ).bind(owner, entityType, key).run();
  await db.prepare(
    `DELETE FROM custom_field_defs WHERE owner=? AND entity_type=? AND field_key=?`
  ).bind(owner, entityType, key).run();
  return { ok: true };
}

export async function setEntityAttrs(db, owner, entityType, entityId, values, defs) {
  const defMap = {};
  for (const d of (defs || [])) defMap[d.key] = d;
  const now = new Date().toISOString();
  for (const k of Object.keys(values || {})) {
    const def = defMap[k];
    if (!def) continue; // 未知字段忽略
    const v = values[k];
    if (def.required && (v === '' || v === null || v === undefined)) {
      return { error: `必填字段 ${def.label || k} 不能为空` };
    }
    if (def.type === 'int' || def.type === 'num') {
      if (v !== '' && v !== null && v !== undefined && isNaN(Number(v))) return { error: `数字字段 ${def.label || k} 需填数字` };
    } else if (def.type === 'date') {
      if (v !== '' && v !== null && v !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(String(v))) {
        return { error: `日期字段 ${def.label || k} 格式错误（yyyy-MM-dd）` };
      }
    } else if (def.type === 'select') {
      const opts = def.options || [];
      if (v !== '' && v !== null && v !== undefined && !opts.includes(v)) return { error: `值 ${v} 不在选项内` };
    }
    if (v === '' || v === null || v === undefined) {
      await db.prepare(
        `DELETE FROM entity_attributes WHERE owner=? AND entity_type=? AND entity_id=? AND field_key=?`
      ).bind(owner, entityType, entityId, k).run();
      continue;
    }
    let valueText = null, valueNum = null;
    if (def.type === 'int' || def.type === 'num') valueNum = Number(v);
    else if (def.type === 'bool') valueText = v ? '1' : '0';
    else valueText = String(v);
    await db.prepare(
      `INSERT INTO entity_attributes(owner, entity_type, entity_id, field_key, value_text, value_num, updated_at)
       VALUES(?,?,?,?,?,?,?)
       ON CONFLICT(owner, entity_type, entity_id, field_key)
       DO UPDATE SET value_text=excluded.value_text, value_num=excluded.value_num, updated_at=excluded.updated_at`
    ).bind(owner, entityType, entityId, k, valueText, valueNum, now).run();
  }
  return { ok: true };
}

export async function getEntityAttrsBulk(db, owner, entityType, entityIds) {
  const out = {};
  if (!entityIds || !entityIds.length) return out;
  const defs = await listCustomFieldDefs(db, owner, entityType);
  const typeOf = {};
  for (const d of defs) typeOf[d.key] = d.type;
  const ph = entityIds.map(() => '?').join(',');
  const rows = await db.prepare(
    `SELECT entity_id, field_key, value_text, value_num FROM entity_attributes
     WHERE owner=? AND entity_type=? AND entity_id IN (${ph})`
  ).bind(owner, entityType, ...entityIds).all();
  for (const r of (rows.results || [])) {
    const t = typeOf[r.field_key];
    const val = (t === 'int' || t === 'num') ? r.value_num : r.value_text;
    (out[r.entity_id] = out[r.entity_id] || {})[r.field_key] = val;
  }
  return out;
}

export function attachExtraFields(rows, defs, ex) {
  const listKeys = new Set((defs || []).filter(d => d.show_in_list).map(d => d.key));
  return (rows || []).map(r => {
    const extra = {};
    const m = ex[r.id] || {};
    for (const k of listKeys) if (m[k] !== undefined && m[k] !== null) extra[k] = m[k];
    return { ...r, _extra: extra };
  });
}

// 模块组合助手：把「整组关闭」写成可读常量，避免每行业重复列举、漏项。
const ACCT_GROUP = ['vouchers', 'accounts', 'ledger', 'balances', 'bsheet']; // 会计总账五件套（依赖链：无凭证则其余无意义）
const SVC_GROUP = ['service', 'machines', 'models'];                          // 机械售后三件套（整机档案+机型适配+工单）
const SVC_BASE = ['machines', 'models'];                                      // 非机械行业至少关掉整机与机型适配
const uniq = a => [...new Set(a)];

/* 行业模板（v3.28 扩充至 20 个）
 * 字段：
 *   categories  开账预置商品分类
 *   warehouses  开账预置仓库/网点（kind: hub 中心库 / station 服务站 / plain 普通）
 *   disabled    本行业「默认不启用」的模块（黑名单语义：其余全开，新增模块默认对所有行业可见）
 *   terms       行业术语：页面与导航按行业显示不同叫法，降低跨行业学习成本
 *   note        产品侧一句话说明（前端行业选择卡展示）
 */
const INDUSTRY_T = (o) => Object.assign(
  { product: '商品', warehouse: '仓库', customer: '客户', supplier: '供应商', order: '订单' }, o);

const INDUSTRY_SEEDS = {
  '工程机械': {
    categories: ['整机', '整机配件', '油品耗材', '工装工具', '维修工时服务', '二手整机'],
    warehouses: [
      { name: '中心库', kind: 'hub', code: 'HUB' },
      { name: '服务站库房', kind: 'station', code: 'STA', parent: 'HUB' },
    ],
    disabled: [],                                        // 主打行业：全模块启用
    terms: INDUSTRY_T({ product: '配件', warehouse: '库房', order: '工单', service: '工单' }),
    note: '整机+配件+售后工单+服务提成，中心库/服务站两级网点',
  },
  '汽配维修': {
    categories: ['发动机件', '底盘件', '车身件', '电气件', '油液滤芯', '轮胎电瓶', '维修工时服务'],
    warehouses: [{ name: '配件总仓', kind: 'plain' }],
    disabled: ['wreport'],                               // 单店经营，无需网点报表
    terms: INDUSTRY_T({ product: '配件', warehouse: '配件仓', customer: '车主', order: '维修单' }),
    note: '车型适配 + 维修领料 + 工时费',
  },
  '整车销售': {
    categories: ['整车', '试驾车', '展车', '精品附件', '金融服务', '保险代办'],
    warehouses: [{ name: '整车库', kind: 'plain' }, { name: '精品库', kind: 'plain' }],
    disabled: uniq(['wreport', 'racks']),
    terms: INDUSTRY_T({ product: '车型', warehouse: '车库', customer: '购车人', order: '购车合同' }),
    note: '整车档案（车架号/去向）+ 交车开票',
  },
  '五金建材': {
    categories: ['紧固件', '五金工具', '水暖管件', '电工电气', '涂料辅料', '劳保用品'],
    warehouses: [{ name: '建材总仓', kind: 'plain' }],
    disabled: uniq([...SVC_BASE, 'wreport', ...ACCT_GROUP]),
    terms: INDUSTRY_T({ product: '五金件', warehouse: '建材仓', customer: '装修队', order: '出货单' }),
    note: '规格型号多、按件/按米/按米² 多单位换算',
  },
  '家居家装': {
    categories: ['沙发软床', '板式家具', '实木家具', '床垫软饰', '灯具灯饰', '定制橱柜'],
    warehouses: [{ name: '成品仓', kind: 'plain' }, { name: '工程仓', kind: 'plain' }],
    disabled: uniq([...SVC_BASE, 'wreport', ...ACCT_GROUP, 'racks']),
    terms: INDUSTRY_T({ product: '家具', warehouse: '成品仓', customer: '业主', order: '定单' }),
    note: '大件商品、定制周期、上门安装跟踪',
  },
  '家电数码': {
    categories: ['手机', '电脑办公', '影音家电', '厨卫电器', '智能穿戴', '配件耗材'],
    warehouses: [{ name: '总仓', kind: 'plain' }, { name: '样机区', kind: 'plain' }],
    disabled: uniq([...SVC_BASE, 'wreport', 'racks', ...ACCT_GROUP]),
    terms: INDUSTRY_T({ product: '机型', warehouse: '总仓', customer: '顾客', order: '零售单' }),
    note: '序列号管理、以旧换新、延保服务',
  },
  '医药药械': {
    categories: ['处方药', '非处方药', '中成药', '医疗器械', '耗材敷料', '保健食品'],
    warehouses: [{ name: '药库', kind: 'plain' }, { name: '冷藏库', kind: 'plain' }],
    disabled: uniq(['wreport', 'machines', 'models']),
    terms: INDUSTRY_T({ product: '药品', warehouse: '药库', customer: '购药单位', order: '销售单' }),
    note: '批号/效期强管控 + GSP 追溯（批次效期模块必开）',
  },
  '食品生鲜': {
    categories: ['蔬菜水果', '肉禽蛋品', '水产海鲜', '米面粮油', '调味干货', '预制半成品'],
    warehouses: [{ name: '常温库', kind: 'plain' }, { name: '冷冻库', kind: 'plain' }],
    disabled: uniq([...SVC_BASE, 'wreport', 'racks', 'models']),
    terms: INDUSTRY_T({ product: '食材', warehouse: '冷库', order: '配送单' }),
    note: '效期/损耗管理、FEFO 先到期先出',
  },
  '餐饮': {
    categories: ['食材原料', '酒水饮料', '一次性用品', '调料干货', '其他'],
    warehouses: [{ name: '门店后厨仓', kind: 'plain' }],
    disabled: uniq([...SVC_GROUP, 'wreport', 'racks', ...ACCT_GROUP]),
    terms: INDUSTRY_T({ product: '原料', warehouse: '后厨仓', order: '领料单' }),
    note: '后厨领料、日盘点、酒水单独计量',
  },
  '超市便利': {
    categories: ['粮油副食', '零食饮料', '日用百货', '生鲜', '冷冻冷藏', '其他'],
    warehouses: [{ name: '门店仓', kind: 'plain' }],
    disabled: uniq([...SVC_GROUP, 'wreport', 'racks', ...ACCT_GROUP]),
    terms: INDUSTRY_T({ product: '商品', warehouse: '门店仓', order: '小票单' }),
    note: '条码收银、临期促销、多门店调拨',
  },
  '服装鞋帽': {
    categories: ['上衣', '裤装', '裙装', '鞋靴', '内衣配件', '其他'],
    warehouses: [{ name: '总仓', kind: 'plain' }],
    disabled: uniq([...SVC_GROUP, 'wreport', ...ACCT_GROUP]),
    terms: INDUSTRY_T({ product: '款式', warehouse: '总仓', order: '配货单' }),
    note: '颜色/尺码多规格，按款号+色码管理',
  },
  '珠宝饰品': {
    categories: ['黄金首饰', '铂金首饰', '钻石珠宝', '银饰', '玉石翡翠', '配件包装'],
    warehouses: [{ name: '总仓', kind: 'plain' }, { name: '门店柜台', kind: 'plain' }],
    disabled: uniq([...SVC_GROUP, 'wreport', 'racks']),
    terms: INDUSTRY_T({ product: '饰品', warehouse: '柜台', customer: '顾客', order: '销售单' }),
    note: '一物一码、克重计价、以旧换新',
  },
  '图书文具': {
    categories: ['教辅教材', '社科文学', '少儿读物', '办公文具', '纸品耗材', '体育用品'],
    warehouses: [{ name: '库房', kind: 'plain' }],
    disabled: uniq([...SVC_GROUP, 'wreport', ...ACCT_GROUP]),
    terms: INDUSTRY_T({ product: '图书', warehouse: '库房', order: '批发单' }),
    note: 'ISBN 检索、出版社/版次、按册/按套',
  },
  '化工塑料': {
    categories: ['基础原料', '塑料粒子', '助剂辅料', '包装容器', '危化品', '实验试剂'],
    warehouses: [{ name: '原料库', kind: 'plain' }, { name: '危化品库', kind: 'plain' }],
    disabled: uniq([...SVC_BASE, 'wreport', 'racks']),
    terms: INDUSTRY_T({ product: '化工品', warehouse: '原料库', order: '送货单' }),
    note: '吨/桶/袋多计量、危化品分区存放',
  },
  '印刷包装': {
    categories: ['印刷成品', '包装材料', '纸张', '油墨版材', '辅料耗材', '外协加工'],
    warehouses: [{ name: '成品仓', kind: 'plain' }, { name: '原辅料仓', kind: 'plain' }],
    disabled: uniq([...SVC_BASE, 'wreport', 'racks', ...ACCT_GROUP]),
    terms: INDUSTRY_T({ product: '印刷品', warehouse: '成品仓', order: '生产单' }),
    note: '按印张计价、订单批号追溯',
  },
  '农产品农资': {
    categories: ['种子种苗', '化肥尿素', '农药植保', '农机器具', '饲料兽药', '地膜农膜'],
    warehouses: [{ name: '农资仓', kind: 'plain' }, { name: '田间临时点', kind: 'plain' }],
    disabled: uniq(['wreport', ...ACCT_GROUP]),
    terms: INDUSTRY_T({ product: '农资', warehouse: '农资仓', customer: '农户', order: '销售单' }),
    note: '季节性囤货、赊销台账、按亩/袋计量',
  },
  '物流仓储': {
    categories: ['仓储服务', '运输服务', '装卸服务', '包装材料', '代垫费用', '其他服务'],
    warehouses: [{ name: '库区A', kind: 'plain' }, { name: '库区B', kind: 'plain' }],
    disabled: uniq(['service', 'machines', 'models', 'crm', 'purchase']),
    terms: INDUSTRY_T({ product: '服务项', warehouse: '库区', customer: '发货客户', order: '委托单' }),
    note: '服务化商品、按重/按方计费、多库区货位',
  },
  '电商': {
    categories: ['爆款主营', '长尾商品', '包装耗材', '赠品配件', '其他'],
    warehouses: [{ name: '发货仓', kind: 'plain' }, { name: '退货仓', kind: 'plain' }],
    disabled: uniq([...SVC_GROUP, 'wreport', ...ACCT_GROUP]),
    terms: INDUSTRY_T({ product: 'SKU', warehouse: '发货仓', customer: '买家', order: '订单' }),
    note: 'SKU 多平台铺货、退货频繁、发货时效',
  },
  '批发零售': {
    categories: ['食品饮料', '日用百货', '家清个护', '酒水', '生鲜冻品', '其他'],
    warehouses: [{ name: '总仓', kind: 'plain' }],
    disabled: uniq([...SVC_GROUP, 'wreport', ...ACCT_GROUP]),
    terms: INDUSTRY_T({ product: '商品', warehouse: '总仓', customer: '客户', order: '销售单' }),
    note: '通用进销存，分级批发价',
  },
  '其他': {
    categories: [],
    warehouses: [],
    disabled: uniq([...SVC_GROUP, 'wreport', ...ACCT_GROUP]),   // 通用商贸兜底
    terms: INDUSTRY_T({}),
    note: '通用商贸兜底模板，可自由启停模块',
  },
};

// 返回行业清单（供前端下拉与后端校验）
export function listIndustries() {
  return Object.keys(INDUSTRY_SEEDS);
}
// v3.26：行业清单带「默认关闭模块」，供注册页提示与前端预判
// v3.28：补充行业术语、一句话说明与禁用模块中文名，供前端做行业选择卡与术语替换
export function listIndustriesDetail() {
  const labelOf = id => (MODULES.find(m => m.id === id) || {}).label || id;
  return Object.keys(INDUSTRY_SEEDS).map(name => {
    const t = INDUSTRY_SEEDS[name] || {};
    const off = uniq(t.disabled || []).filter(id => MODULE_IDS.includes(id));
    return {
      name,
      disabled: off,
      disabled_labels: off.map(labelOf),
      enabled_count: MODULE_IDS.length - off.length,
      total_count: MODULE_IDS.length,
      categories: (t.categories || []).length,
      warehouses: (t.warehouses || []).length,
      terms: t.terms || INDUSTRY_T({}),
      note: t.note || '',
    };
  });
}

/** 行业术语表（v3.28）：未知行业回落到通用叫法，保证前端永远有值可用 */
export function industryTerms(industry) {
  const t = INDUSTRY_SEEDS[normIndustry(industry)];
  return (t && t.terms) || INDUSTRY_T({});
}
/** 行业一句话说明 */
export function industryNote(industry) {
  const t = INDUSTRY_SEEDS[normIndustry(industry)];
  return (t && t.note) || '';
}

// 归一化行业（未知/空 → 其他），保证永远有模板兜底
export function normIndustry(ind) {
  const s = String(ind || '').trim();
  return Object.prototype.hasOwnProperty.call(INDUSTRY_SEEDS, s) ? s : '其他';
}

// 按行业为账套预置分类+仓库。幂等：仅当该账套分类/仓库均为空才插入，避免污染用户手动结构。
// 返回 { ok:true, categories, warehouses, seeded }；seeded=false 表示已有数据跳过
export async function seedWorkspaceByIndustry(db, workspaceId, industry) {
  const tpl = INDUSTRY_SEEDS[normIndustry(industry)];
  const created = { categories: [], warehouses: [] };

  // 分类：仅当账套还没有任何分类时预置
  const catCnt = await first(db, `SELECT COUNT(*) AS c FROM categories WHERE owner=?`, [workspaceId]);
  if (catCnt && catCnt.c === 0) {
    for (let i = 0; i < tpl.categories.length; i++) {
      const name = tpl.categories[i];
      try { created.categories.push(await createCategory(db, workspaceId, name, i)); }
      catch (e) { /* 同 owner 同名冲突静默跳过 */ }
    }
  }

  // 仓库：仅当账套还没有任何仓库时预置（工程机械需先建 hub 再挂 station）
  const whCnt = await first(db, `SELECT COUNT(*) AS c FROM warehouses WHERE owner=?`, [workspaceId]);
  if (whCnt && whCnt.c === 0) {
    const hubIds = {};
    for (const w of tpl.warehouses) {
      try {
        const pid = w.parent === 'HUB' && hubIds.hub ? hubIds.hub : null;
        const res = await createWarehouse(db, workspaceId, w.name, '', { kind: w.kind || 'plain', code: w.code, parent_id: pid });
        const wid = (typeof res === 'object' && res !== null) ? res.id : res;
        if (wid) {
          created.warehouses.push(wid);
          if ((w.kind === 'hub' || w.code === 'HUB') && !hubIds.hub) hubIds.hub = wid;
        }
      } catch (e) { /* 冲突静默 */ }
    }
  }

  return { ok: true, seeded: (created.categories.length || created.warehouses.length) > 0, ...created };
}

/* ================= 账套功能模块开关（v3.26） =================
 * 存储：workspaces.features = JSON 数组（启用的模块 id）。
 * 语义：NULL / 空串 / 空数组 → 「全开」（向后兼容所有老账套，绝不让老用户丢功能）。
 *       非空数组 → 仅列表内模块可见。
 */
/** 行业模板 → 默认启用模块清单 */
export function featuresForIndustry(industry) {
  const tpl = INDUSTRY_SEEDS[normIndustry(industry)];
  const disabled = new Set((tpl && tpl.disabled) || []);
  return MODULE_IDS.filter(id => !disabled.has(id));
}
/** 行业模板 → 默认禁用模块清单（供前端提示用） */
export function disabledForIndustry(industry) {
  const tpl = INDUSTRY_SEEDS[normIndustry(industry)];
  return [...((tpl && tpl.disabled) || [])];
}
/** 解析 features 字符串；返回 null 表示「全开」。v3.28 起导出，供请求级门禁复用（免二次查库） */
export function parseFeatures(raw) {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim();
  if (!s) return null;
  let arr;
  try { arr = JSON.parse(s); } catch (e) { return null; }
  if (!Array.isArray(arr)) return null;
  const set = new Set(arr.map(x => String(x)));
  const list = MODULE_IDS.filter(id => set.has(id));
  return list.length ? list : null; // 空数组 = 全开（避免用户误清空后一个模块都看不到）
}
/** 读账套启用模块：{ features: string[]|null, all: boolean, disabled: string[] } */
export async function getWorkspaceFeatures(db, owner) {
  const row = await first(db, `SELECT features FROM workspaces WHERE id=?`, [owner])
    || await first(db, `SELECT features FROM workspaces WHERE owner_user_id=? LIMIT 1`, [owner]);
  const features = parseFeatures(row && row.features);
  const all = features === null;
  const enabled = all ? [...MODULE_IDS] : features;
  const disabled = MODULE_IDS.filter(id => !enabled.includes(id));
  return { features: all ? null : features, all, enabled, disabled };
}
/** 写账套启用模块。传 null/['*'] 表示恢复全开。返回 { features, all, enabled, disabled } */
export async function setWorkspaceFeatures(db, owner, list) {
  let toStore = null;
  if (Array.isArray(list) && list.length && !(list.length === 1 && (list[0] === '*' || list[0] === 'all'))) {
    const set = new Set(list.map(x => String(x)));
    const picked = MODULE_IDS.filter(id => set.has(id));
    // 全选时也存 null（全开语义），保持存储简洁
    toStore = picked.length >= MODULE_IDS.length ? null : (picked.length ? picked : null);
  }
  await run(db, `UPDATE workspaces SET features=? WHERE id=?`, [toStore ? JSON.stringify(toStore) : null, owner]);
  await bumpRevision(db, owner);
  const enabled = toStore || [...MODULE_IDS];
  return {
    features: toStore, all: !toStore, enabled,
    disabled: MODULE_IDS.filter(id => !enabled.includes(id)),
  };
}

/* ================= 货位编码规则（v3.26） =================
 * 存储：workspaces.rack_rule = JSON { prefix:'', sep:'-', pad:0 }
 * 默认（无配置）= 历史行为 `A-1-2-3`（不补零），保证老账套货位码不变。
 */
const DEFAULT_RACK_RULE = { prefix: '', sep: '-', pad: 0 };
function normRackRule(raw) {
  if (!raw) return { ...DEFAULT_RACK_RULE };
  let o;
  try { o = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (e) { return { ...DEFAULT_RACK_RULE }; }
  if (!o || typeof o !== 'object') return { ...DEFAULT_RACK_RULE };
  const pad = Math.max(0, Math.min(4, Number(o.pad) || 0));
  const sep = o.sep === undefined ? '-' : String(o.sep).slice(0, 3);
  return { prefix: String(o.prefix || '').slice(0, 8), sep, pad };
}
export async function getRackRule(db, owner) {
  const row = await first(db, `SELECT rack_rule FROM workspaces WHERE id=?`, [owner]);
  return normRackRule(row && row.rack_rule);
}
export async function setRackRule(db, owner, rule) {
  const r = normRackRule(rule);
  await run(db, `UPDATE workspaces SET rack_rule=? WHERE id=?`, [JSON.stringify(r), owner]);
  return r;
}
/** 按规则格式化货位码（唯一出口，所有展示/导出/标签都走它） */
export function formatRackCode(rule, zone, row, col, level) {
  const r = normRackRule(rule);
  const p = n => { const v = String(Number(n) || 0); return r.pad > 0 ? v.padStart(r.pad, '0') : v; };
  const parts = [String(zone || 'A').toUpperCase(), p(row), p(col), p(level)];
  const head = r.prefix ? r.prefix + r.sep : '';   // 前缀与其后段位保持同一分隔符
  return head + parts.join(r.sep);
}

// 查账套状态（null=无此账套/非成员）
export async function getWorkspaceStatus(db, workspaceId, userId) {
  const r = await first(db,
    `SELECT w.status, w.owner_user_id, w.industry, w.features, w.rack_rule, m.role FROM workspaces w
     JOIN workspace_members m ON m.workspace_id=w.id
     WHERE w.id=? AND m.user_id=?`, [workspaceId, userId]);
  return r ? r : null;
}

// 校验账套是否已开账（业务门禁）：未开账返回 {needOpen:true}；已开账返回 {opened:true}
export async function ensureOpened(db, workspaceId, userId) {
  const st = await getWorkspaceStatus(db, workspaceId, userId);
  if (!st) return { error: 'not_member' };
  if (st.status !== 'opened') return { needOpen: true };
  return { opened: true };
}

// 开账：owner 将账套从 initial 置为 opened，锁定期初。须存在至少 1 个仓库。
export async function openWorkspace(db, workspaceId, userId) {
  const st = await getWorkspaceStatus(db, workspaceId, userId);
  if (!st) return { error: 'not_member' };
  if (st.role !== 'owner') return { error: 'owner_only' };
  if (st.status === 'opened') return { error: 'already_opened' };
  // 至少一个仓库
  const wh = await first(db, `SELECT COUNT(*) AS c FROM warehouses WHERE owner=?`, [workspaceId]);
  if (!wh || wh.c === 0) return { error: 'need_warehouse' };
  await run(db, `UPDATE workspaces SET status='opened', opened_at=? WHERE id=?`, [Date.now(), workspaceId]);
  return { ok: true };
}

// ==================== 期初开账（v3.30） ====================
// 每账套免费开账 10 次：开账记录存 workspace_settings(key='opening_records')，无需 D1 迁移。
export const FREE_OPENING_QUOTA = 10;
const OPENING_KEY = 'opening_records';
/** 开账历史（时间倒序） */
export async function listOpenings(db, owner) {
  const rec = await getWorkspaceSetting(db, owner, OPENING_KEY, []);
  return Array.isArray(rec) ? rec : [];
}
/** 开账配额：{limit, used, remaining, records, last} */
export async function openingQuota(db, owner) {
  const records = await listOpenings(db, owner);
  const used = records.length;
  return {
    limit: FREE_OPENING_QUOTA,
    used,
    remaining: Math.max(0, FREE_OPENING_QUOTA - used),
    records,
    last: records.length ? records[records.length - 1] : null,
  };
}
/** 记一次开账（含配额校验）；超限返回 {error:'quota_exceeded'} */
export async function recordOpening(db, owner, info = {}) {
  const q = await openingQuota(db, owner);
  if (q.remaining <= 0) return { error: 'quota_exceeded', ...q };
  const records = q.records.slice();
  records.push({
    at: Date.now(),
    seq: q.used + 1,
    user_id: info.user_id || null,
    user_name: info.user_name || '',
    mode: info.mode || 'opening',       // opening=期初开账 | plain=仅开账 | reopen=重新开账
    total_debit: Number(info.total_debit || 0),
    total_credit: Number(info.total_credit || 0),
    stock_items: Number(info.stock_items || 0),
    stock_amount: Number(info.stock_amount || 0),
  });
  await setWorkspaceSetting(db, owner, OPENING_KEY, records);
  return { ok: true, limit: q.limit, used: records.length, remaining: Math.max(0, q.limit - records.length), seq: records.length };
}
/** 期初开账快照：最近一次提交的期初余额与库存，用于审计回显 */
export async function getOpeningSnapshot(db, owner) {
  return await getWorkspaceSetting(db, owner, 'opening_snapshot', null);
}
export async function setOpeningSnapshot(db, owner, snap) {
  return setWorkspaceSetting(db, owner, 'opening_snapshot', snap);
}
/** 期初库存数量登记（覆盖语义：目标数量 - 现有数量 = 增量，复用 adjustInventory 留痕 stock_logs） */
export async function setOpeningStocks(db, owner, stocks = []) {
  let saved = 0, amount = 0; const skipped = [];
  for (const s of (Array.isArray(stocks) ? stocks : [])) {
    const pid = Number(s && (s.product_id || s.productId));
    const wid = Number(s && (s.warehouse_id || s.warehouseId));
    const qty = Number(s && (s.qty !== undefined ? s.qty : s.quantity));
    if (!pid || !wid || !Number.isFinite(qty) || qty < 0) { skipped.push({ pid, wid }); continue; }
    const cur = await first(db,
      `SELECT qty FROM inventory WHERE owner=? AND product_id=? AND warehouse_id=?`, [owner, pid, wid]);
    const delta = +(qty - Number(cur?.qty || 0)).toFixed(4);
    if (!delta) { saved++; continue; }
    const r = await adjustInventory(db, owner, pid, wid, delta, '期初开账');
    saved++; amount += Number(s.amount || 0);
    if (r && r.warning) skipped.push({ pid, wid, warning: r.warning });
  }
  return { ok: true, saved, amount: +amount.toFixed(2), skipped };
}

// 更新账套资料（期初建账向导）
export async function updateWorkspaceProfile(db, workspaceId, { name, contact, phone, address, industry }) {
  const cur = await first(db, `SELECT name, contact, phone, address, industry FROM workspaces WHERE id=?`, [workspaceId]);
  const merged = {
    name: name ?? cur?.name,
    contact: contact ?? cur?.contact ?? '',
    phone: phone ?? cur?.phone ?? '',
    address: address ?? cur?.address ?? '',
    industry: industry ?? cur?.industry ?? '',
  };
  await run(db,
    `UPDATE workspaces SET name=?, contact=?, phone=?, address=?, industry=? WHERE id=?`,
    [merged.name, merged.contact, merged.phone, merged.address, merged.industry, workspaceId]);
  return { ok: true };
}

// 兼容旧账号（v1.0 遗留或异常账号）：登录时若该用户尚无任何账套成员关系，则补一个个人账套，保证能进入系统。
// 注意：纯邀请制新注册用户不经过此路径；此函数只给老账号/极端情况保底。
export async function bootstrapLegacyWorkspace(db, userId, userName) {
  const cnt = await first(db, `SELECT COUNT(*) AS c FROM workspace_members WHERE user_id=?`, [userId]);
  if (cnt && cnt.c > 0) return { workspaceId: null, skipped: true };
  // 复用 id=userId 的个人账套，便于老数据兼容
  const exist = await first(db, `SELECT id FROM workspaces WHERE id=?`, [userId]);
  if (exist) return { workspaceId: userId, skipped: true };
  const now = Date.now();
  await run(db,
    `INSERT INTO workspaces(id, name, type, owner_user_id, status, created_at) VALUES(?,?,?,?,?,?)`,
    [userId, `${userName}的个人账套`, 'personal', userId, 'opened', now]);
  await run(db,
    `INSERT INTO workspace_members(workspace_id, user_id, role, joined_at) VALUES(?,?,?,?)`,
    [userId, userId, 'owner', now]);
  return { workspaceId: userId, skipped: false };
}

// 列出我的所有账套
export async function listMyWorkspaces(db, userId) {
  const rows = await all(db,
    `SELECT w.id, w.name, w.type, w.owner_user_id, w.status, w.opened_at, w.created_at, w.industry, w.features, w.rack_rule, m.role
     FROM workspaces w JOIN workspace_members m ON m.workspace_id=w.id
     WHERE m.user_id=? ORDER BY w.id`,
    [userId]);
  // v3.26：把 features 解析成 enabled 数组回带前端（null = 全开），避免首屏多一次请求
  for (const w of rows) {
    const parsed = parseFeatures(w.features);
    w.features_enabled = parsed === null ? null : parsed;
    w.features_raw = w.features || null;
    delete w.features;
    delete w.rack_rule;
  }
  return rows;
}

// 查询成员角色（鉴权用）
export async function getMemberRole(db, workspaceId, userId) {
  const r = await first(db, `SELECT role FROM workspace_members WHERE workspace_id=? AND user_id=?`, [workspaceId, userId]);
  return r ? r.role : null;
}

/* ============= RBAC 权限引擎（017） =============
   角色 key 仍存于 workspace_members.role（owner/admin/operator/viewer + 自定义）。
   role_perms(rbac_perms) 表存「角色 key × 模块 → 授权动作串」。
   分层：owner=超管恒放行；其余按矩阵(显式存则以矩阵为准)否则按内置默认策略。
   动作全集 RBAC_ACTIONS: view查看 create新建 edit编辑 audit审核/过账/复核 delete删除
   模块 RBAC_MODULES 映射到系统业务域；除这些域外的细节点仍由 owner/admin 粗门禁兜底。
*/
export const RBAC_ACTIONS = ['view', 'create', 'edit', 'audit', 'delete'];
export const RBAC_MODULES = [
  ['sale',       '销售开单'],
  ['purchase',   '采购进货'],
  ['inventory',  '库存/调拨/盘点/批次'],
  ['warehouse',  '网点仓库'],
  ['products',   '商品档案'],
  ['finance',    '财务管理'],
  ['crm',        '客户关系'],
  ['service',    '售后工单'],
  ['machines',   '整机档案'],
  ['models',     '机型/适配'],
  ['parties',    '往来单位'],
  ['employees',  '员工/组织人事'],
  ['rbac',       '角色与权限'],
  ['reports',    '报表/导出'],
  ['backup',     '数据备份/恢复'],
  ['settings',   '账套与基础设置'],
];
// 内置角色默认策略（无显式矩阵记录时生效；owner 恒全放行）
// 内置角色默认策略（无显式矩阵记录时生效；owner 恒全放行）
// v3.18：operator 默认放开全动作（含 audit/delete）——保留开箱即用的完整业务流，
//        想收紧由 owner 走矩阵下放；viewer 恒只读（后端动作级强制），owner/admin 可再收紧。
const RBAC_BUILTIN_DEFAULT = {
  admin:    { all: ['view','create','edit','audit','delete'], deny: ['rbac'] },
  operator: { all: ['view','create','edit','audit','delete'], deny: [] },
  viewer:   { all: ['view'],                                  deny: [] },
};
// 全动作集合（给矩阵/默认策略展开用）
const RBAC_ALL_ACTIONS = RBAC_ACTIONS.join(',');
// 默认允许的动作子集（owner 恒全放行由 hasPerm 特判；admin/operator 全动作；viewer 只 view）
function builtinGrantedActions(roleKey, module) {
  if (roleKey === 'admin') return RBAC_BUILTIN_DEFAULT.admin.deny.includes(module) ? '' : RBAC_ALL_ACTIONS;
  if (roleKey === 'operator') return RBAC_ALL_ACTIONS;
  if (roleKey === 'viewer') return 'view';
  return '';
}
// 读单模块矩阵 actions（显式记录 or null）
async function getPermRow(db, owner, roleKey, module) {
  const r = await first(db, `SELECT actions FROM rbac_perms WHERE owner=? AND role_key=? AND module=?`, [owner, roleKey, module]);
  return r ? r.actions : null;
}
// 判定 角色在某模块是否拥有动作 action（后端鉴权入口）
export async function hasPerm(db, owner, roleKey, module, action) {
  if (!owner || !roleKey) return false;
  if (roleKey === 'owner') return true;                 // 超管恒放行
  if (!RBAC_MODULES.some(m => m[0] === module)) return true; // 未纳入 RBAC 域 → 保持宽松(老门禁兜底)
  const rowActs = await getPermRow(db, owner, roleKey, module);
  const acts = rowActs !== null ? rowActs : builtinGrantedActions(roleKey, module);
  if (acts === '*' || acts === RBAC_ALL_ACTIONS) return true;
  return acts.split(',').map(s => s.trim()).filter(Boolean).includes(action);
}
// 某角色在某模块的授权动作数组
export async function roleModuleActions(db, owner, roleKey, module) {
  if (roleKey === 'owner') return RBAC_ACTIONS.slice();
  if (!RBAC_MODULES.some(m => m[0] === module)) return RBAC_ACTIONS.slice();
  const rowActs = await getPermRow(db, owner, roleKey, module);
  const acts = rowActs !== null ? rowActs : builtinGrantedActions(roleKey, module);
  if (acts === '*') return RBAC_ACTIONS.slice();
  return acts.split(',').map(s => s.trim()).filter(Boolean);
}
// 列出账套所有角色（内置+自定义）及其内置标识
export async function listRbacRoles(db, owner) {
  const customs = await all(db, `SELECT role_key,name,builtin,active FROM rbac_roles WHERE owner=? ORDER BY builtin DESC,id`, [owner]);
  const preset = [
    { role_key: 'owner',   name: '老板',     builtin: 1, active: 1 },
    { role_key: 'admin',   name: '管理员',   builtin: 1, active: 1 },
    { role_key: 'operator',name: '员工',     builtin: 1, active: 1 },
    { role_key: 'viewer',  name: '只读',     builtin: 1, active: 1 },
  ];
  // 自定义角色若覆盖了内置 name（改名）则用自定义
  for (const c of customs) {
    const idx = preset.findIndex(p => p.role_key === c.role_key);
    if (idx >= 0) { preset[idx] = { ...preset[idx], ...c, builtin: c.builtin || 1 }; }
    else preset.push({ role_key: c.role_key, name: c.name, builtin: c.builtin || 0, active: c.active ?? 1 });
  }
  return preset;
}
// 账套内某角色的模块→动作 map（给前端 summary 一次拉取）
export async function rolePermMap(db, owner, roleKey) {
  const map = {};
  for (const [mod] of RBAC_MODULES) map[mod] = await roleModuleActions(db, owner, roleKey, mod);
  return map;
}
// 写角色权限矩阵（一次提交整行模块集合）owner/admin 可配(admin 不得改 owner)
export async function setRbacPerms(db, owner, actorRole, roleKey, matrix) {
  if (actorRole !== 'owner' && actorRole !== 'admin') return { error: 'forbidden' };
  if (roleKey === 'owner') return { error: 'owner_locked' }; // 老板权限不可配(恒全放行)
  const ts = Date.now();
  const stmts = [];
  for (const [module, actions] of Object.entries(matrix || {})) {
    if (!RBAC_MODULES.some(m => m[0] === module)) continue;
    const a = (Array.isArray(actions) ? actions : []).join(',');
    stmts.push(db.prepare(
      `INSERT INTO rbac_perms(owner,role_key,module,actions,updated_at) VALUES(?,?,?,?,?)
       ON CONFLICT(owner,role_key,module) DO UPDATE SET actions=?, updated_at=?`
    ).bind(owner, roleKey, module, a, ts, a, ts));
  }
  if (stmts.length) await db.batch(stmts);
  await bumpRevision(db, owner);
  return { ok: true };
}
// 当前用户权限摘要（登录后 /api/rbac/summary 返回：菜单可见性 + 按钮显隐依据）
export async function currentUserPermSummary(db, owner, userId) {
  const roleKey = await getMemberRole(db, owner, userId) || 'viewer';
  const map = await rolePermMap(db, owner, roleKey);
  return { role: roleKey, modules: map };
}
// 给账套成员改角色（owner/admin 可；admin 不得改 owner；不得把人改成 owner）
export async function assignMemberRole(db, owner, actorUserId, targetUserId, newRole) {
  const actor = await first(db, `SELECT role FROM workspace_members WHERE workspace_id=? AND user_id=?`, [owner, actorUserId]);
  if (!actor || (actor.role !== 'owner' && actor.role !== 'admin')) return { error: 'forbidden' };
  if (newRole === 'owner') return { error: 'owner_assign_disallowed' };
  const them = await first(db, `SELECT role FROM workspace_members WHERE workspace_id=? AND user_id=?`, [owner, targetUserId]);
  if (!them) return { error: 'not_member' };
  if (actor.role !== 'owner' && them.role === 'owner') return { error: 'forbidden' };
  if (them.role === newRole) return { ok: true };
  await run(db, `UPDATE workspace_members SET role=? WHERE workspace_id=? AND user_id=?`, [newRole, owner, targetUserId]);
  await bumpRevision(db, owner);
  return { ok: true };
}

/* ============= HR 人力资源管理（017：员工/部门/岗位） =============
   与 RBAC 权限联动：employees/departments 模块域 action 控制谁能看/管。
   员工可与登录账号打通：user_id 指向 users.id（须同时是账套成员才可登入本账套）。
*/
// ---- 部门（树）----
export async function listDepartments(db, owner) {
  const rows = await all(db, `SELECT d.*,
      (SELECT COUNT(*) FROM employees e WHERE e.department_id=d.id AND e.owner=d.owner) AS emp_count
     FROM departments d WHERE d.owner=? ORDER BY d.parent_id,d.sort,d.id`, [owner]);
  return rows;
}
export async function listDepartmentsTree(db, owner) {
  const rows = await listDepartments(db, owner);
  const map = new Map(rows.map(r => [r.id, { ...r, children: [] }]));
  const roots = [];
  for (const r of rows) {
    const node = map.get(r.id);
    const pid = r.parent_id;
    if (pid && map.has(pid)) map.get(pid).children.push(node);
    else roots.push(node);
  }
  return roots;
}
export async function createDepartment(db, owner, { name, parent_id = 0, sort = 0 }) {
  const p = Number(parent_id || 0);
  if (!name || !String(name).trim()) return { error: 'name_required' };
  if (p) { const parent = await first(db, `SELECT id FROM departments WHERE owner=? AND id=?`, [owner, p]); if (!parent) return { error: 'bad_parent' }; }
  const r = await run(db, `INSERT INTO departments(owner,name,parent_id,sort,created_at) VALUES(?,?,?,?,?)`,
    [owner, String(name).trim(), p, Number(sort) || 0, Date.now()]);
  await bumpRevision(db, owner);
  return { ok: true, id: lid(r) };
}
export async function updateDepartment(db, owner, id, { name, parent_id, sort, leader_id }) {
  const cur = await first(db, `SELECT id FROM departments WHERE owner=? AND id=?`, [owner, id]); if (!cur) return { error: 'not_found' };
  const sets = []; const a = [];
  if (name !== undefined) { sets.push('name=?'); a.push(String(name).trim() || ''); }
  if (parent_id !== undefined) {
    const p = Number(parent_id || 0);
    if (p === id) return { error: 'self_parent' };
    if (p) { const parent = await first(db, `SELECT id FROM departments WHERE owner=? AND id=?`, [owner, p]); if (!parent) return { error: 'bad_parent' }; }
    sets.push('parent_id=?'); a.push(p);
  }
  if (sort !== undefined) { sets.push('sort=?'); a.push(Number(sort) || 0); }
  if (leader_id !== undefined) { sets.push('leader_id=?'); a.push(leader_id ? Number(leader_id) : null); }
  if (sets.length) { a.push(id, owner); await run(db, `UPDATE departments SET ${sets.join(',')} WHERE id=? AND owner=?`, a); }
  await bumpRevision(db, owner);
  return { ok: true };
}
export async function deleteDepartment(db, owner, id) {
  const sub = await first(db, `SELECT id FROM departments WHERE owner=? AND parent_id=?`, [owner, id]);
  if (sub) return { error: 'has_children' };
  const emp = await first(db, `SELECT id FROM employees WHERE owner=? AND department_id=?`, [owner, id]);
  if (emp) return { error: 'has_employees' };
  await run(db, `DELETE FROM departments WHERE owner=? AND id=?`, [owner, id]);
  await bumpRevision(db, owner);
  return { ok: true };
}
// ---- 岗位字典 ----
export async function listPositions(db, owner) {
  return all(db, `SELECT p.*,(SELECT COUNT(*) FROM employees e WHERE e.position_id=p.id AND e.owner=p.owner) AS emp_count
    FROM positions p WHERE p.owner=? ORDER BY p.category,p.id`, [owner]);
}
export async function createPosition(db, owner, { name, category = '业务' }) {
  if (!name || !String(name).trim()) return { error: 'name_required' };
  const r = await run(db, `INSERT INTO positions(owner,name,category,created_at) VALUES(?,?,?,?)`,
    [owner, String(name).trim(), category || '业务', Date.now()]);
  await bumpRevision(db, owner);
  return { ok: true, id: lid(r) };
}
export async function deletePosition(db, owner, id) {
  const emp = await first(db, `SELECT id FROM employees WHERE owner=? AND position_id=?`, [owner, id]);
  if (emp) return { error: 'has_employees' };
  await run(db, `DELETE FROM positions WHERE owner=? AND id=?`, [owner, id]);
  await bumpRevision(db, owner);
  return { ok: true };
}
// ---- 员工档案 ----
const EMP_JOIN = `FROM employees e
    LEFT JOIN departments d ON d.id=e.department_id
    LEFT JOIN positions p ON p.id=e.position_id
    LEFT JOIN users u ON u.id=e.user_id
    LEFT JOIN workspace_members wm ON wm.user_id=e.user_id AND wm.workspace_id=e.owner`;
export async function listEmployees(db, owner, { dept, pos, status, keyword, page = 1, pageSize = 30 } = {}) {
  const cond = ['e.owner=?']; const args = [owner];
  if (dept) { cond.push('e.department_id=?'); args.push(Number(dept)); }
  if (pos) { cond.push('e.position_id=?'); args.push(Number(pos)); }
  if (status) { cond.push('e.employee_status=?'); args.push(String(status)); }
  if (keyword) { cond.push('(e.name LIKE ? OR e.emp_no LIKE ? OR e.phone LIKE ? OR e.email LIKE ?)'); const k = `%${keyword}%`; args.push(k, k, k, k); }
  const total = (await first(db, `SELECT COUNT(*) AS c FROM employees e WHERE ${cond.join(' AND ')}`, args))?.c || 0;
  const rows = await all(db, `SELECT e.id,e.emp_no,e.name,e.avatar_key,e.gender,e.phone,e.email,e.department_id,e.position_id,e.hire_date,e.birthday,e.id_number,e.address,e.user_id,e.employee_status,e.remark,e.created_at,e.updated_at,
      d.name AS dept_name,p.name AS pos_name,u.email AS user_email,u.name AS user_name,wm.role AS user_role
    ${EMP_JOIN} WHERE ${cond.join(' AND ')} ORDER BY e.employee_status='active' DESC, e.id DESC LIMIT ? OFFSET ?`,
    [...args, pageSize, (page - 1) * pageSize]);
  return { total, page, pageSize, rows };
}
export async function getEmployee(db, owner, id) {
  return first(db, `SELECT e.*,d.name AS dept_name,p.name AS pos_name,u.email AS user_email,u.name AS user_name,wm.role AS user_role
    ${EMP_JOIN} WHERE e.owner=? AND e.id=?`, [owner, id]);
}
export async function createEmployee(db, owner, e) {
  const name = e.name && String(e.name).trim();
  if (!name) return { error: 'name_required' };
  // 校验 user_id 关联存在(若给)
  let uid = null;
  if (e.user_id) {
    const u = await getUserById(db, Number(e.user_id));
    if (!u) return { error: 'bad_user' };
    const already = await first(db, `SELECT id FROM employees WHERE owner=? AND user_id=?`, [owner, Number(e.user_id)]);
    if (already) return { error: 'user_bound' };
    uid = Number(e.user_id);
  }
  const ts = Date.now();
  const r = await run(db,
    `INSERT INTO employees(owner,emp_no,name,gender,phone,email,department_id,position_id,hire_date,birthday,id_number,address,avatar_key,user_id,employee_status,remark,created_at,updated_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [owner, e.emp_no ? String(e.emp_no).trim() : '', name, e.gender || '', e.phone || '', e.email || '',
      e.department_id ? Number(e.department_id) : null, e.position_id ? Number(e.position_id) : null,
      e.hire_date || null, e.birthday || null, e.id_number || '', e.address || '', e.avatar_key || '', uid,
      e.employee_status || 'active', e.remark || '', ts, ts]);
  await bumpRevision(db, owner);
  return { ok: true, id: lid(r) };
}
export async function updateEmployee(db, owner, id, e) {
  const cur = await first(db, `SELECT id FROM employees WHERE owner=? AND id=?`, [owner, id]); if (!cur) return { error: 'not_found' };
  const sets = []; const a = [];
  const text = ['emp_no','name','gender','phone','email','id_number','address','avatar_key','remark'];
  const nums = ['department_id','position_id','hire_date','birthday','user_id'];
  for (const k of text) if (e[k] !== undefined) { sets.push(`${k}=?`); a.push(k === 'name' ? String(e[k]).trim() : (e[k] || '')); }
  for (const k of nums) if (e[k] !== undefined) { sets.push(`${k}=?`); a.push(e[k] === '' || e[k] === null || e[k] === undefined ? null : Number(e[k])); }
  if (e.employee_status !== undefined) { sets.push('employee_status=?'); a.push(String(e.employee_status)); }
  if (sets.length) { sets.push('updated_at=?'); a.push(Date.now()); a.push(id, owner); await run(db, `UPDATE employees SET ${sets.join(',')} WHERE id=? AND owner=?`, a); }
  await bumpRevision(db, owner);
  return { ok: true };
}
export async function deleteEmployee(db, owner, id) {
  await run(db, `DELETE FROM employees WHERE owner=? AND id=?`, [owner, id]);
  await bumpRevision(db, owner);
  return { ok: true };
}
// 可选关联的账套成员用户（未被其它员工档案占用），用于「建档并关联登录账号」
export async function availableMemberUsers(db, owner, { keyword = '' } = {}) {
  const cond = [`wm.workspace_id=?`]; const args = [owner];
  if (keyword) { cond.push(`(u.name LIKE ? OR u.email LIKE ?)`); const k = `%${keyword}%`; args.push(k, k); }
  cond.push(`NOT EXISTS (SELECT 1 FROM employees e WHERE e.user_id=wm.user_id AND e.owner=wm.workspace_id)`);
  return all(db, `SELECT wm.user_id,u.name,u.email,wm.role FROM workspace_members wm JOIN users u ON u.id=wm.user_id
    WHERE ${cond.join(' AND ')} ORDER BY u.id LIMIT 100`, args);
}
// 人事概要：部门/岗位/在职/离职/本月入职 等统计（人事页头卡）
export async function hrSummary(db, owner) {
  const dept = (await first(db, `SELECT COUNT(*) AS c FROM departments WHERE owner=?`, [owner]))?.c || 0;
  const pos = (await first(db, `SELECT COUNT(*) AS c FROM positions WHERE owner=?`, [owner]))?.c || 0;
  const emp = (await first(db, `SELECT COUNT(*) AS c FROM employees WHERE owner=?`, [owner]))?.c || 0;
  const active = (await first(db, `SELECT COUNT(*) AS c FROM employees WHERE owner=? AND employee_status='active'`, [owner]))?.c || 0;
  const resigned = (await first(db, `SELECT COUNT(*) AS c FROM employees WHERE owner=? AND employee_status='resigned'`, [owner]))?.c || 0;
  const bound = (await first(db, `SELECT COUNT(*) AS c FROM employees WHERE owner=? AND user_id IS NOT NULL`, [owner]))?.c || 0;
  const byDept = await all(db, `SELECT d.name AS name, COUNT(e.id) AS c FROM departments d
    LEFT JOIN employees e ON e.department_id=d.id AND e.owner=d.owner WHERE d.owner=? GROUP BY d.id,d.name ORDER BY c DESC LIMIT 8`, [owner]);
  const byStatus = await all(db, `SELECT employee_status AS s, COUNT(*) AS c FROM employees WHERE owner=? GROUP BY employee_status`, [owner]);
  return { departments: dept, positions: pos, total: emp, active, resigned, bound_account: bound, byDept, byStatus };
}

// 生成邀请码（owner/admin）
export async function createInvite(db, workspaceId, userId, { role = 'operator', max_uses = 1, ttl_days = 7, baseUrl = '' } = {}) {
  const callerRole = await getMemberRole(db, workspaceId, userId);
  if (callerRole !== 'owner' && callerRole !== 'admin') return { error: 'forbidden' };
  // 生成唯一 8 位 code（极少数情况冲突时重试）
  let code = genInviteCode();
  for (let i = 0; i < 5; i++) {
    const exist = await first(db, `SELECT id FROM invite_codes WHERE code=?`, [code]);
    if (!exist) break;
    code = genInviteCode();
  }
  const expires_at = Date.now() + ttl_days * 86400000;
  const r = await run(db,
    `INSERT INTO invite_codes(code, workspace_id, role, created_by, max_uses, expires_at, created_at) VALUES(?,?,?,?,?,?,?)`,
    [code, workspaceId, role, userId, max_uses, expires_at, Date.now()]);
  // P3-3：邀请短链不再硬编码生产域名 —— 传入 baseUrl（调用方按当前请求 origin 提供）时用实际域名，
  // 未传则回退相对路径，避免本地/预览环境生成指向生产域名的死链。
  const _base = String(baseUrl || '').replace(/\/+$/, '');
  return { id: lid(r), code, role, max_uses, expires_at, url: `${_base}/?invite=${code}` };
}

// 用邀请码加入账套（注册新用户后调用：校验码 + 加入 + 计数 + 记录）
export async function redeemInvite(db, userId, code) {
  const inv = await first(db,
    `SELECT i.id, i.workspace_id, i.role, i.max_uses, i.used_count, i.expires_at, i.revoked, w.name AS workspace_name
     FROM invite_codes i JOIN workspaces w ON w.id=i.workspace_id WHERE i.code=?`,
    [code]);
  if (!inv) return { error: 'invalid_code' };
  if (inv.revoked) return { error: 'revoked' };
  if (inv.expires_at && inv.expires_at < Date.now()) return { error: 'expired' };
  if (inv.used_count >= inv.max_uses) return { error: 'exhausted' };
  // 已加入？
  const already = await first(db, `SELECT id FROM workspace_members WHERE workspace_id=? AND user_id=?`, [inv.workspace_id, userId]);
  if (already) return { error: 'already_member', workspace_id: inv.workspace_id };
  // 加入 + 计数 + 记录
  const stmts = [
    db.prepare(`INSERT INTO workspace_members(workspace_id, user_id, role, joined_at) VALUES(?,?,?,?)`).bind(inv.workspace_id, userId, inv.role, Date.now()),
    db.prepare(`UPDATE invite_codes SET used_count = used_count + 1 WHERE id=?`).bind(inv.id),
    db.prepare(`INSERT INTO invite_redemptions(code_id, user_id, workspace_id, created_at) VALUES(?,?,?,?)`).bind(inv.id, userId, inv.workspace_id, Date.now()),
  ];
  await db.batch(stmts);
  return { ok: true, workspace_id: inv.workspace_id, role: inv.role, workspace_name: inv.workspace_name };
}

// 校验邀请码有效性（注册前：告知账套信息以便展示，不消费码）
export async function peekInvite(db, code) {
  const inv = await first(db,
    `SELECT i.id, i.workspace_id, i.role, i.max_uses, i.used_count, i.expires_at, i.revoked, w.name AS workspace_name
     FROM invite_codes i JOIN workspaces w ON w.id=i.workspace_id WHERE i.code=?`, [code]);
  if (!inv) return { error: 'invalid_code' };
  if (inv.revoked) return { error: 'revoked' };
  if (inv.expires_at && inv.expires_at < Date.now()) return { error: 'expired' };
  if (inv.used_count >= inv.max_uses) return { error: 'exhausted' };
  return { ok: true, workspace_name: inv.workspace_name, role: inv.role, workspace_id: inv.workspace_id };
}

// 列出账套成员（owner/admin）
export async function listWorkspaceMembers(db, workspaceId, userId) {
  const role = await getMemberRole(db, workspaceId, userId);
  if (role !== 'owner' && role !== 'admin') return { error: 'forbidden' };
  return all(db,
    `SELECT m.user_id, m.role, m.joined_at, u.email, u.name, u.biz_name
     FROM workspace_members m JOIN users u ON u.id=m.user_id
     WHERE m.workspace_id=? ORDER BY m.role, m.user_id`,
    [workspaceId]);
}

// 列出账套下的活跃邀请码（owner/admin）
export async function listActiveInvites(db, workspaceId, userId) {
  const role = await getMemberRole(db, workspaceId, userId);
  if (role !== 'owner' && role !== 'admin') return { error: 'forbidden' };
  return all(db,
    `SELECT id, code, role, max_uses, used_count, expires_at, created_at, revoked FROM invite_codes WHERE workspace_id=? ORDER BY created_at DESC`,
    [workspaceId]);
}

// 撤销邀请码
export async function revokeInvite(db, workspaceId, userId, codeId) {
  const role = await getMemberRole(db, workspaceId, userId);
  if (role !== 'owner' && role !== 'admin') return { error: 'forbidden' };
  await run(db, `UPDATE invite_codes SET revoked=1 WHERE id=? AND workspace_id=?`, [codeId, workspaceId]);
  return { ok: true };
}

// ---------- 全局注册码（v3.11：管理员发放，客户凭码自助开户）----------
// 与 invite_codes 的区别：注册码不挂某账套，客户凭码自建独立 owner 账套。

// 生成 10 位注册码（大写字母+数字，去易混淆 I/O/0/1，带可读分段）
function genRegisterCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  const buf = new Uint8Array(10);
  crypto.getRandomValues(buf);
  for (let i = 0; i < 10; i++) s += chars[buf[i] % chars.length];
  return s;
}

// 生成注册码（管理员通道；生成方通常无登录用户，created_by 可为空）
export async function createRegisterCode(db, { note = '', max_uses = 1, ttl_hours = 168, created_by = null } = {}) {
  // 唯一性重试
  let code = genRegisterCode();
  for (let i = 0; i < 5; i++) {
    const exist = await first(db, `SELECT id FROM register_codes WHERE code=?`, [code]);
    if (!exist) break;
    code = genRegisterCode();
  }
  const expires_at = ttl_hours > 0 ? Date.now() + ttl_hours * 3600000 : null;
  const r = await run(db,
    `INSERT INTO register_codes(code, note, max_uses, used_count, expires_at, revoked, created_by, created_at)
     VALUES(?,?,?,0,?,0,?,?)`,
    [code, note, max_uses, expires_at, created_by, Date.now()]);
  return { id: lid(r), code, note, max_uses, expires_at };
}

// 校验并消费注册码（注册时调用；有效则原子消费并返回 ok）
export async function redeemRegisterCode(db, code) {
  const c = await first(db, `SELECT * FROM register_codes WHERE code=?`, [String(code).toUpperCase().trim()]);
  if (!c) return { error: 'invalid_code' };
  if (c.revoked) return { error: 'revoked' };
  if (c.expires_at && c.expires_at < Date.now()) return { error: 'expired' };
  if (c.used_count >= c.max_uses) return { error: 'exhausted' };
  const upd = await run(db, `UPDATE register_codes SET used_count = used_count + 1 WHERE id=? AND used_count < max_uses`, [c.id]);
  const changed = upd && upd.meta ? Number(upd.meta.changes ?? 0) : 0;
  if (!(changed > 0)) return { error: 'exhausted' };   // 并发竞争兜底
  return { ok: true, code: c.code, note: c.note, id: c.id };
}

// 列出所有注册码（管理员）
export async function listRegisterCodes(db) {
  return all(db, `SELECT id, code, note, max_uses, used_count, expires_at, revoked, created_by, created_at FROM register_codes ORDER BY created_at DESC`);
}

// 撤销注册码（软撤销；撤销后不可再用）
export async function revokeRegisterCode(db, code) {
  const r = await run(db, `UPDATE register_codes SET revoked=1 WHERE code=?`, [String(code).toUpperCase().trim()]);
  const changed = r && r.meta && (r.meta.changes ?? r.meta.changes);
  return changed > 0 ? { ok: true } : { error: 'not_found' };
}

// 退出账套（不能退出 owner 账套）
export async function leaveWorkspace(db, workspaceId, userId) {
  const role = await getMemberRole(db, workspaceId, userId);
  if (!role) return { error: 'not_member' };
  if (role === 'owner') return { error: 'owner_cannot_leave' };
  await run(db, `DELETE FROM workspace_members WHERE workspace_id=? AND user_id=?`, [workspaceId, userId]);
  return { ok: true };
}

// 查询账套详情（含 owner 信息 + 当前用户角色）
export async function getWorkspaceInfo(db, workspaceId, userId) {
  const role = await getMemberRole(db, workspaceId, userId);
  if (!role) return { error: 'not_member' };
  const ws = await first(db,
    `SELECT w.id, w.name, w.type, w.owner_user_id, w.status, w.opened_at, w.created_at,
            w.contact, w.phone, w.address, w.industry,
            u.name AS owner_name, u.email AS owner_email
     FROM workspaces w JOIN users u ON u.id=w.owner_user_id WHERE w.id=?`,
    [workspaceId]);
  return { workspace: ws, role };
}

/* ================= 应收应付资金闭环（收款 / 付款 / 账龄） ================= */
// 支持三类单证：sale(销售) purchase(采购) service(售后工单,receive 维修应收)
// 未结金额：dir=receive → 订单 total - settle（已收）；dir=pay → purchase 订单 total - settle（已付）
// service 工单收款口径：已领料开工(progress)起的工单才允许收款；settle 字段即已收额，settle>=total 视为结清。
const OK_TABLES = { sale: 'sales_orders', purchase: 'purchase_orders', service: 'service_orders' };
const OK_DIR_TAB = { sale: 'customers', purchase: 'suppliers', service: 'customers' };
async function unsettled(db, owner, dir, orderKind, orderId) {
  const tbl = OK_TABLES[orderKind];
  if (!tbl) return { error: 'bad_order_kind' };
  // receive 只接 sale/service，pay 只接 purchase
  if (dir === 'pay' && orderKind !== 'purchase') return { error: 'bad_order_kind' };
  if (dir === 'receive' && orderKind === 'purchase') return { error: 'bad_order_kind' };
  // 各单证表归属列不同：sale/service 有 customer_id，purchase 有 supplier_id
  const colSel = orderKind === 'purchase' ? 'total, settle, status, supplier_id'
    : 'total, settle, status, customer_id';
  const row = await first(db,
    `SELECT ${colSel} FROM ${tbl} WHERE id=? AND owner=?`,
    [orderId, owner]);
  if (!row) return { error: 'not_found' };
  if (orderKind === 'service') {
    // 工单未领料开工(open)不产生应收；取消/完工(done)但未收完仍可补收
    if (row.status === 'cancelled') return { error: 'order_cancelled' };
    if (row.status === 'open') return { error: 'not_confirmed' };
  } else {
    if (row.status !== 'confirmed') return { error: row.status === 'cancelled' ? 'order_cancelled' : 'not_confirmed' };
  }
  const total = Number(row.total || 0), settled = Number(row.settle || 0);
  return { order: row, total, settled, due: Math.max(0, +(total - settled).toFixed(2)) };
}

// 记录一笔收款/付款单：核销某张已确认订单/进行中工单的部分或全部未结金额
export async function createPayment(db, owner, { dir, order_kind, order_id, party_id, amount, method = '', note = '' }) {
  dir = dir === 'pay' ? 'pay' : 'receive';
  // order_kind 支持 sale|purchase|service；其余值兜底为 sale（历史行为）
  if (order_kind !== 'purchase' && order_kind !== 'service') order_kind = 'sale';
  amount = Number(amount);
  if (!(amount > 0)) return { error: 'amount_required' };
  const u = await unsettled(db, owner, dir, order_kind, order_id);
  if (u.error) return u;
  if (u.due < amount) return { error: 'over_payment', due: u.due };
  // party_id 未传时自动取订单上的往来单位
  if (!party_id) party_id = dir === 'receive' ? u.order.customer_id : u.order.supplier_id;
  // 有往来单位时校验属于本人（service 收款对客户）
  if (party_id) {
    const ptab = OK_DIR_TAB[order_kind];
    const p = await first(db, `SELECT id FROM ${ptab} WHERE id=? AND owner=?`, [party_id, owner]);
    if (!p) return { error: 'party_not_found' };
  }
  const tbl = OK_TABLES[order_kind];
  const stmts = [
    db.prepare(`INSERT INTO payments(owner,dir,order_kind,order_id,party_id,amount,method,note,created_at) VALUES(?,?,?,?,?,?,?,?,?)`)
      .bind(owner, dir, order_kind, order_id, party_id || null, amount, method, note, Date.now()),
    db.prepare(`UPDATE ${tbl} SET settle = COALESCE(settle,0) + ? WHERE id=? AND owner=?`).bind(amount, order_id, owner),
  ];
  await db.batch(stmts);
  await bumpRevision(db, owner);
  return { ok: true, dir, order_kind, order_id, amount };
}

// 撤销一笔收款/付款单（冲销：减订单 settle + 标记流水作废）
export async function voidPayment(db, owner, paymentId) {
  const p = await first(db, `SELECT id, dir, order_kind, order_id, amount, voided FROM payments WHERE id=? AND owner=?`, [paymentId, owner]);
  if (!p) return { error: 'not_found' };
  if (p.voided) return { error: 'already_voided' };
  const tbl = OK_TABLES[p.order_kind] || 'sales_orders';
  await db.batch([
    db.prepare(`UPDATE ${tbl} SET settle = MAX(0, COALESCE(settle,0) - ?) WHERE id=? AND owner=?`).bind(p.amount, p.order_id, owner),
    db.prepare(`UPDATE payments SET voided=1 WHERE id=?`).bind(paymentId),
  ]);
  await bumpRevision(db, owner);
  return { ok: true };
}

export async function listPayments(db, owner, { dir, party_id, order_id, limit = 100 } = {}) {
  let sql = `SELECT p.*,
      CASE WHEN p.order_kind='purchase' THEN sup.name ELSE cus.name END AS party_name,
      CASE p.order_kind WHEN 'sale' THEN so.code WHEN 'service' THEN w.code ELSE po.code END AS order_code,
      CASE p.order_kind WHEN 'sale' THEN so.total WHEN 'service' THEN w.total END AS order_total
    FROM payments p
    LEFT JOIN customers cus ON cus.id=p.party_id AND p.order_kind IN ('sale','service')
    LEFT JOIN suppliers sup ON sup.id=p.party_id AND p.order_kind='purchase'
    LEFT JOIN sales_orders so ON so.id=p.order_id AND p.order_kind='sale'
    LEFT JOIN purchase_orders po ON po.id=p.order_id AND p.order_kind='purchase'
    LEFT JOIN service_orders w ON w.id=p.order_id AND p.order_kind='service'
    WHERE p.owner=?`;
  const args = [owner];
  if (dir === 'receive' || dir === 'pay') { sql += ` AND p.dir=?`; args.push(dir); }
  if (party_id) { sql += ` AND p.party_id=?`; args.push(party_id); }
  if (order_id) { sql += ` AND p.order_id=?`; args.push(order_id); }
  sql += ` ORDER BY p.id DESC LIMIT ?`;
  args.push(limit);
  return all(db, sql, args);
}

// 某客户/供应商未结余额 + 已结总额
// 客户应收口径：确认销售单应计(+total) - 确认销售退货应冲(-total)；已收 settle 不变。
export async function partyBalance(db, owner, kind, partyId) {
  const isCus = kind === 'customer' || kind === 'customers';   // v3.82：兼容路由复数口径
  const tOrd = isCus ? 'sales_orders' : 'purchase_orders';
  const idCol = isCus ? 'customer_id' : 'supplier_id';
  const p = await first(db, `SELECT id FROM ${isCus ? 'customers' : 'suppliers'} WHERE id=? AND owner=?`, [partyId, owner]);
  if (!p) return { error: 'not_found' };
  const rows = await all(db, `SELECT total, settle FROM ${tOrd} WHERE owner=? AND ${idCol}=? AND status='confirmed'`, [owner, partyId]);
  let receivable = 0, settled = 0;
  for (const r of rows) { receivable += Number(r.total || 0); settled += Number(r.settle || 0); }
  if (isCus) {
    // 冲减该客户已确认的销售退货金额
    const ret = await first(db,
      `SELECT COALESCE(SUM(total),0) AS t FROM sales_returns WHERE owner=? AND customer_id=? AND status='confirmed'`,
      [owner, partyId]);
    receivable -= Number(ret?.t || 0);
    // 并入售后工单维修应收（v3.1）：进行中/待结算/完工但未取消、归属该客户的工单款
    const sv = await all(db,
      `SELECT total, settle FROM service_orders
       WHERE owner=? AND customer_id=? AND status IN ('progress','settle','done')`,
      [owner, partyId]);
    for (const r of sv) { receivable += Number(r.total || 0); settled += Number(r.settle || 0); }
  }
  if (receivable < 0) receivable = 0;
  return { party_id: partyId, total: +receivable.toFixed(2), settled: +settled.toFixed(2), due: +(receivable - settled).toFixed(2) };
}

/* ================= v3.74 运营层能力（迁移035） ================= */

// 信用额度校验：kind customer|supplier；due 为该单位当前未结余额，本单后超 credit_limit 返回拦截错误
export async function creditCheckForOrder(db, owner, kind, partyId, orderTotal) {
  if (!partyId) return null;
  const tbl = kind === 'supplier' ? 'suppliers' : 'customers';
  const p = await first(db, `SELECT id, name, credit_limit FROM ${tbl} WHERE id=? AND owner=?`, [partyId, owner]);
  if (!p) return null;
  const limit = Number(p.credit_limit || 0);
  if (!(limit > 0)) return null; // 0=不限额
  const bal = await partyBalance(db, owner, kind, partyId);
  const due = Number(bal?.due || 0);
  const after = due + Number(orderTotal || 0);
  if (after > limit + 0.001) {
    return { error: 'credit_exceeded', party_id: partyId, party_name: p.name || '', limit, due: +due.toFixed(2),
      order_total: +Number(orderTotal || 0).toFixed(2), after: +after.toFixed(2) };
  }
  return null;
}

// 设置客户/供应商信用额度（0=取消限额）
export async function setPartyCreditLimit(db, owner, kind, partyId, creditLimit) {
  // v3.82：路由传复数 'customers'/'suppliers' 时，旧判断恒落到 customers → 数据串表。
  const tbl = (kind === 'supplier' || kind === 'suppliers') ? 'suppliers' : 'customers';
  const r = await run(db, `UPDATE ${tbl} SET credit_limit=? WHERE id=? AND owner=?`,
    [Math.max(0, Number(creditLimit || 0)), partyId, owner]);
  return { ok: changesOf(r) > 0 };
}

// 往来单位信用概览：额度 + 未结余额 + 使用率（往来列表/报表共用）
export async function creditOverview(db, owner, kind) {
  const tbl = kind === 'supplier' ? 'suppliers' : 'customers';
  const rows = await all(db, `SELECT id, name, credit_limit FROM ${tbl} WHERE owner=?`, [owner]);
  const out = [];
  for (const r of rows) {
    const bal = await partyBalance(db, owner, kind, r.id);
    const due = Number(bal?.due || 0);
    const limit = Number(r.credit_limit || 0);
    out.push({
      party_id: r.id, name: r.name || '', credit_limit: limit, due: +due.toFixed(2),
      usage: limit > 0 ? Math.min(100, +(due / limit * 100).toFixed(1)) : 0,
      exceeded: limit > 0 && due > limit + 0.001,
    });
  }
  return out;
}

// 月度经营目标 CRUD（ym='YYYY-MM'）
export async function listMonthlyGoals(db, owner, { year = 0, limit = 24 } = {}) {
  let sql = `SELECT * FROM monthly_goals WHERE owner=?`;
  const params = [owner];
  if (year) { sql += ` AND ym LIKE ?`; params.push(`${year}-%`); }
  sql += ` ORDER BY ym DESC LIMIT ?`;
  params.push(limit);
  return all(db, sql, params);
}
export async function saveMonthlyGoal(db, owner, ym, { sale_goal, gross_goal, collection_goal } = {}) {
  const ex = await first(db, `SELECT id FROM monthly_goals WHERE owner=? AND ym=?`, [owner, ym]);
  const now = Date.now();
  if (ex) {
    await run(db, `UPDATE monthly_goals SET sale_goal=?, gross_goal=?, collection_goal=?, updated_at=? WHERE id=?`,
      [Number(sale_goal || 0), Number(gross_goal || 0), Number(collection_goal || 0), now, ex.id]);
    return { ok: true, id: ex.id };
  }
  const r = await run(db,
    `INSERT INTO monthly_goals(owner,ym,sale_goal,gross_goal,collection_goal,created_at,updated_at) VALUES(?,?,?,?,?,?,?)`,
    [owner, ym, Number(sale_goal || 0), Number(gross_goal || 0), Number(collection_goal || 0), now, now]);
  return { ok: true, id: lid(r) };
}
export async function deleteMonthlyGoal(db, owner, id) {
  const r = await run(db, `DELETE FROM monthly_goals WHERE id=? AND owner=?`, [id, owner]);
  return { ok: changesOf(r) > 0 };
}

// 目标进度：销售=已确认销售单总额，毛利=已确认销售单 profit 合计，回款=当月收款核销（payments receive 非作废）
export async function goalProgress(db, owner, ym) {
  const g = await first(db, `SELECT * FROM monthly_goals WHERE owner=? AND ym=?`, [owner, ym]);
  const [y, m] = String(ym).split('-').map(s => Number(s));
  const msFrom = Date.parse(`${y}-${String(m).padStart(2, '0')}-01T00:00:00+08:00`);
  const nm = m === 12 ? 1 : m + 1, ny = m === 12 ? y + 1 : y;
  const msTo = Date.parse(`${ny}-${String(nm).padStart(2, '0')}-01T00:00:00+08:00`);
  const saleRow = await first(db,
    `SELECT COALESCE(SUM(total),0) AS v FROM sales_orders WHERE owner=? AND status='confirmed' AND created_at>=? AND created_at<?`,
    [owner, msFrom, msTo]);
  const grossRow = await first(db,
    `SELECT COALESCE(SUM(profit),0) AS v FROM sales_orders WHERE owner=? AND status='confirmed' AND created_at>=? AND created_at<?`,
    [owner, msFrom, msTo]);
  const colRow = await first(db,
    `SELECT COALESCE(SUM(amount),0) AS v FROM payments WHERE owner=? AND dir='receive' AND voided=0 AND created_at>=? AND created_at<?`,
    [owner, msFrom, msTo]);
  const sale = Number(saleRow?.v || 0), gross = Number(grossRow?.v || 0), collection = Number(colRow?.v || 0);
  return {
    ym, has_goal: !!g,
    sale_goal: Number(g?.sale_goal || 0), gross_goal: Number(g?.gross_goal || 0), collection_goal: Number(g?.collection_goal || 0),
    sale: +sale.toFixed(2), gross: +gross.toFixed(2), collection: +collection.toFixed(2),
    sale_pct: Number(g?.sale_goal || 0) > 0 ? Math.min(999, +(sale / Number(g.sale_goal) * 100).toFixed(1)) : 0,
    gross_pct: Number(g?.gross_goal || 0) > 0 ? Math.min(999, +(gross / Number(g.gross_goal) * 100).toFixed(1)) : 0,
    collection_pct: Number(g?.collection_goal || 0) > 0 ? Math.min(999, +(collection / Number(g.collection_goal) * 100).toFixed(1)) : 0,
  };
}

// 到期提醒汇总：发票核销台账口径（status<>void 且未核销余额>0 且有合法到期日）
export async function dueSummary(db, owner, { days = 7, todayInput = '', tz = SITE_TZ_OFFSET_MIN } = {}) {
  const nowTs = Date.now();
  const todayStr = resolveToday(todayInput, nowTs, tz);
  const todayMs = Date.parse(`${todayStr}T00:00:00+08:00`) + 8 * 3600 * 1000; // 站点本地日零点
  const DAY = 86400000;
  const rows = await all(db,
    `SELECT id, code, order_code, direction, party_kind, party_id, customer_name, amount, settled_amt, due_date
     FROM invoices WHERE owner=? AND status<>'void'`, [owner]);
  const dueSoon = [], overdue = [];
  for (const r of rows) {
    const remain = Number(r.amount || 0) - Number(r.settled_amt || 0);
    if (!(remain > 0.001)) continue;
    const d = String(r.due_date || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    const dueMs = Date.parse(`${d}T00:00:00+08:00`) + 8 * 3600 * 1000;
    const diff = Math.floor((dueMs - todayMs) / DAY);
    const item = { id: r.id, code: r.code, order_code: r.order_code || '', direction: r.direction,
      party_kind: r.party_kind, party_id: r.party_id, party: r.customer_name || '',
      amount: +Number(r.amount || 0).toFixed(2), remain: +remain.toFixed(2), due_date: d, diff_days: diff };
    if (diff < 0) { item.overdue_days = -diff; overdue.push(item); }
    else if (diff <= days) { item.due_days = diff; dueSoon.push(item); }
  }
  overdue.sort((a, b) => b.overdue_days - a.overdue_days);
  dueSoon.sort((a, b) => a.due_days - b.due_days);
  const cr = await first(db, `SELECT COUNT(*) c FROM collection_records WHERE owner=?`, [owner]);
  return {
    days,
    overdue: overdue.slice(0, 50), due_soon: dueSoon.slice(0, 50),
    overdue_count: overdue.length,
    overdue_amount: +overdue.reduce((s, r) => s + r.remain, 0).toFixed(2),
    due_soon_count: dueSoon.length,
    due_soon_amount: +dueSoon.reduce((s, r) => s + r.remain, 0).toFixed(2),
    collection_count: Number(cr?.c || 0),
  };
}

// 催收/催付记录
export async function addCollectionRecord(db, owner, data) {
  const now = Date.now();
  const r = await run(db,
    `INSERT INTO collection_records(owner,party_kind,party_id,party_name,direction,amount,invoice_id,invoice_code,method,note,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
    [owner, data.party_kind || 'customer', data.party_id || 0, data.party_name || '', data.direction || 'out',
      Number(data.amount || 0), data.invoice_id || null, data.invoice_code || '', data.method || '电话', data.note || '', now]);
  return { ok: true, id: lid(r) };
}
export async function listCollectionRecords(db, owner, { direction = '', party_id = 0, limit = 200 } = {}) {
  let sql = `SELECT * FROM collection_records WHERE owner=?`;
  const args = [owner];
  if (direction) { sql += ` AND direction=?`; args.push(direction); }
  if (party_id) { sql += ` AND party_id=?`; args.push(Number(party_id)); }
  sql += ` ORDER BY created_at DESC LIMIT ?`; args.push(limit);
  return all(db, sql, args);
}

// 账龄报表：按往来单位聚合未结金额 + 账龄分桶
export async function agingReport(db, owner, dir) {
  const isReceive = dir !== 'pay';
  const tOrd = isReceive ? 'sales_orders' : 'purchase_orders';
  const idCol = isReceive ? 'customer_id' : 'supplier_id';
  const tblParty = isReceive ? 'customers' : 'suppliers';
  const now = Date.now(), DAY = 86400000;
  const rows = await all(db,
    `SELECT o.id AS order_id, o.${idCol} AS party_id, o.total, o.settle, o.created_at,
            p.name AS party_name, p.phone
     FROM ${tOrd} o LEFT JOIN ${tblParty} p ON p.id=o.${idCol}
     WHERE o.owner=? AND o.status='confirmed' AND o.${idCol} IS NOT NULL`,
    [owner]);
  const map = new Map();
  for (const r of rows) {
    const pid = r.party_id;
    if (!pid) continue;
    if (!map.has(pid)) map.set(pid, { party_id: pid, party_name: r.party_name || '', phone: r.phone || '', due_total: 0, b30: 0, b60: 0, b90: 0, b90p: 0 });
    const m = map.get(pid);
    const due = +(Number(r.total) - Number(r.settle)).toFixed(2);
    if (due <= 0) continue;
    m.due_total += due;
    const age = now - Number(r.created_at || now);
    if (age <= 30 * DAY) m.b30 += due;
    else if (age <= 60 * DAY) m.b60 += due;
    else if (age <= 90 * DAY) m.b90 += due;
    else m.b90p += due;
  }
  const list = [...map.values()];
  if (isReceive) {
    // 并入售后工单维修应收（v3.1）：进行中/待结算/完工但未取消的工单，按其创建时间分桶
    const svcRows = await all(db,
      `SELECT o.customer_id AS pid, o.total, o.settle, o.created_at, c.name AS party_name
       FROM service_orders o LEFT JOIN customers c ON c.id=o.customer_id
       WHERE o.owner=? AND o.customer_id IS NOT NULL AND o.status IN ('progress','settle','done')`, [owner]);
    for (const r of svcRows) {
      const due = +(Number(r.total || 0) - Number(r.settle || 0)).toFixed(2);
      if (due <= 0) continue;
      const pid = r.pid;
      let m = map.get(pid);
      if (!m) { m = { party_id: pid, party_name: r.party_name || '', phone: '', due_total: 0, b30: 0, b60: 0, b90: 0, b90p: 0 }; map.set(pid, m); }
      m.due_total += due;
      const age = Date.now() - Number(r.created_at || Date.now());
      if (age <= 30 * DAY) m.b30 += due;
      else if (age <= 60 * DAY) m.b60 += due;
      else if (age <= 90 * DAY) m.b90 += due;
      else m.b90p += due;
    }
    // 冲减应收账龄：各客户已确认退货金额从 overdue 中扣（不从单桶扣，退货视为对该客户的整体冲减）
    const rets = await all(db,
      `SELECT customer_id AS pid, COALESCE(SUM(total),0) AS t FROM sales_returns
       WHERE owner=? AND status='confirmed' AND customer_id IS NOT NULL GROUP BY customer_id`, [owner]);
    for (const rt of rets) {
      const m = map.get(rt.pid);
      if (m) { m.due_total -= Number(rt.t || 0); if (m.due_total < 0) m.due_total = 0; }
    }
  } else {
    // 冲减应付账龄（v3.70）：各供应商已确认进货退货金额从应付中扣（退货=供应商退款冲减应付）
    const rets = await all(db,
      `SELECT supplier_id AS pid, COALESCE(SUM(total),0) AS t FROM purchase_returns
       WHERE owner=? AND status='confirmed' AND supplier_id IS NOT NULL GROUP BY supplier_id`, [owner]);
    for (const rt of rets) {
      const m = map.get(rt.pid);
      if (m) { m.due_total -= Number(rt.t || 0); if (m.due_total < 0) m.due_total = 0; }
    }
  }
  list.sort((a, b) => b.due_total - a.due_total);
  for (const m of list) { m.due_total = +m.due_total.toFixed(2); m.b30 = +m.b30.toFixed(2); m.b60 = +m.b60.toFixed(2); m.b90 = +m.b90.toFixed(2); m.b90p = +m.b90p.toFixed(2); }
  return { dir, rows: list, total_due: +list.reduce((s, m) => s + m.due_total, 0).toFixed(2) };
}

// 销售确认时若为赊销（有客户）且 pay_method 为空/赊，无需额外动作 —— 应收以 total 为准，收款单核销。
// 撤销已确认订单时清空 settle，避免残留挂账金额
export async function resetSettleOnCancel(db, orderTable, orderId, owner) {
  await run(db, `UPDATE ${orderTable} SET settle=0 WHERE id=? AND owner=?`, [orderId, owner]);
}

// ========== 库存盘点（v1.3 → v1.4 增强：抽盘/分区/多仓/审批/差异报表） ==========
// 盘点单状态机：draft(草稿) → counting(盘点中) → reviewing(待复核) → completed(已过账) | cancelled(已撤销)
// kind=full 全盘(快照该仓库存≠0 全部商品)；kind=partial 抽盘/分区(仅快照 scope 指定的商品清单)
// 多仓：一次传 warehouse_ids 数组 → 每仓各建一单，共享同一 batch_no(组单号)。

function escScopeArr(scope) {
  // scope 形如 [1,2,3] 或 {type:'ids',ids:[...]} 或字符串逗号分隔 → 归一为数字数组
  if (!scope) return null;
  if (Array.isArray(scope)) return scope.map(Number).filter(n => Number.isFinite(n) && n > 0);
  if (typeof scope === 'object' && scope !== null && Array.isArray(scope.ids)) return scope.ids.map(Number).filter(n => Number.isFinite(n) && n > 0);
  const str = String(scope).trim();
  if (!str || str === '[]' || str === 'null') return null;
  return str.split(/[,，\s]+/).map(Number).filter(n => Number.isFinite(n) && n > 0);
}

// 为单仓建一张盘点单并快照明细；返回 { id, code, itemCount }
async function createSingleTake(db, owner, { warehouse_id, kind, section, scope, operator_name, note, batch_no }) {
  const code = await nextCode(db, owner, 'stock_takes', 'PD');
  const r = await run(db,
    `INSERT INTO stock_takes(owner,code,warehouse_id,status,kind,section,scope,batch_no,operator_name,note,created_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
    [owner, code, warehouse_id, 'counting', kind || 'full', section || null,
      scope && scope.length ? JSON.stringify(scope) : null, batch_no || null, operator_name || null, note || '', Date.now()]);
  const takeId = lid(r);
  // 快照：full=该仓库存≠0 全部；partial=仅 scope 清单（库存可为 0，便于盘账外/抽盘）
  let inv;
  if (kind === 'partial' && scope && scope.length) {
    const marks = scope.map(() => '?').join(',');
    inv = await all(db,
      `SELECT i.product_id, i.qty, r.zone||'-'||r.row||'-'||r.col||'-'||r.level AS rack_code
       FROM inventory i
       LEFT JOIN racks r ON r.owner=i.owner AND r.warehouse_id=i.warehouse_id AND r.product_id=i.product_id
       WHERE i.owner=? AND i.warehouse_id=? AND i.product_id IN (${marks})
       UNION
       SELECT p.id AS product_id, 0 AS qty, NULL AS rack_code
       FROM products p
       WHERE p.owner=? AND p.machine_model_id IS NULL
         AND p.id IN (${marks})
         AND NOT EXISTS (SELECT 1 FROM inventory x WHERE x.owner=p.owner AND x.warehouse_id=? AND x.product_id=p.id)
       ORDER BY product_id`,
      [owner, warehouse_id, ...scope, owner, ...scope, warehouse_id]);
  } else {
    inv = await all(db,
      `SELECT i.product_id, i.qty, r.zone||'-'||r.row||'-'||r.col||'-'||r.level AS rack_code
       FROM inventory i
       LEFT JOIN racks r ON r.owner=i.owner AND r.warehouse_id=i.warehouse_id AND r.product_id=i.product_id
       WHERE i.owner=? AND i.warehouse_id=? AND i.qty<>0 ORDER BY i.product_id`,
      [owner, warehouse_id]);
  }
  const stmts = inv.map(it => db.prepare(
    `INSERT INTO stock_take_items(take_id,product_id,expected_qty,rack_code) VALUES(?,?,?,?)`)
    .bind(takeId, it.product_id, it.qty, it.rack_code || null));
  if (stmts.length) await db.batch(stmts);
  return { id: takeId, code: 'PD-' + takeId, itemCount: inv.length };
}

export async function createStockTake(db, owner, { warehouse_ids, warehouse_id, kind = 'full', section, scope, operator_name, note = '' }) {
  const whIds = warehouse_ids && warehouse_ids.length ? warehouse_ids.map(Number) : (warehouse_id ? [Number(warehouse_id)] : []);
  if (!whIds.length) return { error: 'warehouse_required' };
  for (const wid of whIds) {
    const wh = await first(db, `SELECT id FROM warehouses WHERE id=? AND owner=?`, [wid, owner]);
    if (!wh) return { error: 'warehouse_not_found' };
  }
  const ids = escScopeArr(scope);
  if (kind === 'partial' && (!ids || !ids.length)) return { error: 'scope_required' }; // 抽盘必须给商品范围
  const batchNo = whIds.length > 1 ? ('PB-' + String(Date.now()).slice(-8) + '-' + whIds.join('')) : null;
  const created = [];
  for (const wid of whIds) {
    const one = await createSingleTake(db, owner, { warehouse_id: wid, kind, section, scope: ids, operator_name, note, batch_no: batchNo });
    created.push(one);
  }
  await bumpRevision(db, owner);
  return { ids: created.map(c => c.id), codes: created.map(c => c.code), itemCount: created.reduce((s, c) => s + c.itemCount, 0) };
}

export async function listStockTakes(db, owner, { status, kind, warehouse_id, batch_no, page = 1, pageSize = 30 } = {}) {
  const cond = ['st.owner=?'];
  const args = [owner];
  if (status) { cond.push('st.status=?'); args.push(status); }
  if (kind) { cond.push('st.kind=?'); args.push(kind); }
  if (warehouse_id) { cond.push('st.warehouse_id=?'); args.push(Number(warehouse_id)); }
  if (batch_no) { cond.push('st.batch_no=?'); args.push(batch_no); }
  args.push(pageSize, (page - 1) * pageSize);
  const rows = await all(db,
    `SELECT st.*, w.name AS warehouse_name,
            (SELECT COUNT(*) FROM stock_take_items WHERE take_id=st.id) AS item_count,
            (SELECT COUNT(*) FROM stock_take_items WHERE take_id=st.id AND counted_qty IS NOT NULL) AS counted_count,
            (SELECT COUNT(*) FROM stock_take_items WHERE take_id=st.id
              AND counted_qty IS NOT NULL AND ABS(counted_qty-expected_qty)>0.0001) AS diff_count
     FROM stock_takes st LEFT JOIN warehouses w ON w.id=st.warehouse_id
     WHERE ${cond.join(' AND ')} ORDER BY st.id DESC LIMIT ? OFFSET ?`, args);
  return { rows, page, pageSize };
}

export const getStockTake = (db, id, owner) =>
  first(db, `SELECT st.*, w.name AS warehouse_name FROM stock_takes st LEFT JOIN warehouses w ON w.id=st.warehouse_id WHERE st.id=? AND st.owner=?`, [id, owner]);

export async function getStockTakeItems(db, id, owner) {
  const rows = await all(db,
    `SELECT i.*, p.name AS product_name, p.unit, p.sku, p.cost_price, p.category_id,
            p.serial_tracked, c.name AS category_name
     FROM stock_take_items i
     JOIN stock_takes st ON st.id=i.take_id AND st.owner=?
     LEFT JOIN products p ON p.id=i.product_id
     LEFT JOIN categories c ON c.id=p.category_id
     WHERE i.take_id=?
     ORDER BY i.id`, [owner, id]);
  // v3.97：明细上挂的整机件（盘亏=丢的件 / 盘盈=找回的件）以数组回给前端，免得各处再 parse。
  // 落库是逗号分隔（与 sales/purchase/borrow 明细同口径），**不是 JSON** ——
  //   存 JSON 再喂 normSerialList 会被切出 '["V397-01"' 这种带括号的假 SN。
  for (const r of rows) r.serial_nos = normSerialList(r.serial_nos);
  return rows;
}

// 录入实盘数 / 盘亏报损原因 / 库位 / 整机件（仅 counting 状态可改；reviewing 后锁定）
export async function setStockTakeItemCount(db, owner, itemId, { counted, loss_reason, serial_nos } = {}) {
  const it = await first(db,
    `SELECT i.id, i.take_id, t.status, t.owner FROM stock_take_items i
     JOIN stock_takes t ON t.id=i.take_id AND t.owner=? WHERE i.id=?`, [owner, itemId]);
  if (!it || it.owner !== owner) return { error: 'not_found' };
  if (it.status !== 'counting') return { error: 'locked' }; // reviewing/completed/cancelled 均锁定
  const sets = []; const args = [];
  if (counted !== undefined) {
    const c = (counted === '' || counted === null || counted === undefined) ? null : Number(counted);
    if (c !== null && !(c >= 0)) return { error: 'bad_value' };
    sets.push('counted_qty=?'); args.push(c);
  }
  if (loss_reason !== undefined) { sets.push('loss_reason=?'); args.push(loss_reason === '' ? null : String(loss_reason).slice(0, 100)); }
  if (serial_nos !== undefined) {
    // v3.97：只存「选了哪几件」，合法性（是否在库/是否同商品同仓/数量对不对）到过账前统一校验 ——
    //   因为实盘数与选件常常先后来回改，此处硬拦反而挡住正常录入。
    const list = normSerialList(serial_nos);
    const uniq = [...new Set(list)];
    if (uniq.length !== list.length) return { error: 'serial_duplicate', sns: list };
    sets.push('serial_nos=?'); args.push(uniq.length ? uniq.join(',') : null);
  }
  if (!sets.length) return { error: 'nothing' };
  args.push(itemId);
  await run(db, `UPDATE stock_take_items SET ${sets.join(',')} WHERE id=?`, args);
  return { ok: true };
}

// 提交复核：counting → reviewing（锁定录入），记录提交时间。未盘项视为账面不变(差异0)。
export async function submitStockTakeForReview(db, owner, id) {
  const t = await getStockTake(db, id, owner);
  if (!t) return { error: 'not_found' };
  if (t.status !== 'counting') return { error: t.status === 'completed' ? 'already' : t.status === 'cancelled' ? 'cancelled' : 'not_counting' };
  // 若单仓批次组单，同 batch_no 的其它单不可在尚有未提交时独立过账 —— 但允许逐仓提交
  const diffCount = await first(db,
    `SELECT COUNT(*) AS c FROM stock_take_items i WHERE i.take_id=? AND i.counted_qty IS NOT NULL AND ABS(i.counted_qty-i.expected_qty)>0.0001`, [id]);
  await run(db, `UPDATE stock_takes SET status='reviewing', submitted_at=? WHERE id=? AND owner=?`, [Date.now(), id, owner]);
  await bumpRevision(db, owner);
  return { ok: true, diff_count: diffCount ? Number(diffCount.c) : 0 };
}

// 复核驳回：reviewing → counting（允许继续改）
export async function rejectStockTake(db, owner, id, reason = '') {
  const t = await getStockTake(db, id, owner);
  if (!t) return { error: 'not_found' };
  if (t.status !== 'reviewing') return { error: 'not_reviewing' };
  await run(db, `UPDATE stock_takes SET status='counting', note=COALESCE(note,'') || ? WHERE id=? AND owner=?`,
    [(reason ? ('\n[驳回] ' + reason.slice(0, 300)) : ''), id, owner]);
  await bumpRevision(db, owner);
  return { ok: true };
}

// 过账（复核通过）：reviewing → completed。每条已实盘且差异≠0 的商品按 delta 过账 + 记流水。
// loss_reason 自动落到 stock_logs.ref_type?（stock_logs 无该列）—— 原因记入 item.loss_reason 供报表查询。
export async function completeStockTake(db, owner, id, { reviewer, loss_note } = {}) {
  const t = await getStockTake(db, id, owner);
  if (!t) return { error: 'not_found' };
  if (t.status === 'completed') return { error: 'already' };
  if (t.status === 'cancelled') return { error: 'cancelled' };
  if (t.status !== 'reviewing') return { error: 'not_reviewed' }; // 必须先提交复核才能过账
  // v3.97：序列号校验**前置**（库存一改就无法干净回滚），执行放到过账之后
  const sp = await planStockTakeSerials(db, owner, t);
  if (sp.error) return sp;
  const items = await all(db,
    `SELECT i.*, p.cost_price FROM stock_take_items i JOIN stock_takes st ON st.id=i.take_id AND st.owner=?
     LEFT JOIN products p ON p.id=i.product_id WHERE i.take_id=?`,
    [owner, id]);
  const stmts = [];
  let adjusted = 0, gain = 0, loss = 0, lossAmount = 0, gainAmount = 0;
  const warnings = [];
  const batchProducts = new Set();
  const lossByReason = {};   // v3.16b：报损原因 -> {qty, amount}
  const totalItems = items.length;
  for (const it of items) {
    if (it.counted_qty === null || it.counted_qty === undefined) continue; // 未盘跳过（视为 0 差异）
    const expected = Number(it.expected_qty || 0);
    const counted = Number(it.counted_qty || 0);
    const delta = +(counted - expected).toFixed(4);
    if (delta === 0) continue;
    const cost = Number(it.cost_price || 0) || 0;
    if (delta > 0) { gain += delta; gainAmount += delta * cost; } else {
      loss += -delta; lossAmount += -delta * cost;
      const reason = (it.loss_reason || '未填').trim() || '未填';
      if (!lossByReason[reason]) lossByReason[reason] = { qty: 0, amount: 0 };
      lossByReason[reason].qty += -delta; lossByReason[reason].amount += -delta * cost;
    }
    adjusted++;
    // 批次商品：走 reconcileBatchDelta 同步维护批次(盘盈计入盘点批 / 盘亏FEFO含过期清账)，
    // 否则直接改 inventory.qty 会让批次台账与总库存漂移。
    if (await isBatchProduct(db, owner, it.product_id)) {
      batchProducts.add(it.product_id);
      const rb = await reconcileBatchDelta(db, owner, it.product_id, t.warehouse_id, delta, 'stocktake', id,
        { batchNo: (delta > 0 ? '盘点盘盈-' : '盘点盘亏-') + t.code, note: t.code, cost });
      if (rb.warning) warnings.push(`商品#${it.product_id}: ${rb.warning}`);
      continue;
    }
    stmts.push(db.prepare(`INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)
      ON CONFLICT(owner,product_id,warehouse_id) DO UPDATE SET qty = qty + ?`)
      .bind(owner, it.product_id, t.warehouse_id, delta, delta));
    stmts.push(db.prepare(`INSERT INTO stock_logs(owner,product_id,warehouse_id,type,qty_change,ref_id,created_at) VALUES(?,?,?,?,?,?,?)`)
      .bind(owner, it.product_id, t.warehouse_id, 'stocktake', delta, id, Date.now()));
  }
  const sets = ["status='completed'", 'completed_at=?', 'reviewed_by=?'];
  const a = [Date.now(), reviewer || t.reviewer || null];
  if (loss_note !== undefined) { sets.push('loss_note=?'); a.push(loss_note === '' ? null : String(loss_note).slice(0, 500)); }
  a.push(id, owner);
  stmts.push(db.prepare(`UPDATE stock_takes SET ${sets.join(',')} WHERE id=? AND owner=?`).bind(...a));
  // v3.16b：过账完成自动固化差异报告（落库可历史追溯/打印）
  stmts.push(buildStockTakeReportInsert(db, owner, id, t.code, {
    totalItems, adjusted, gain, loss, gainAmount, lossAmount, lossByReason, reviewer: reviewer || t.reviewer || null,
  }));
  if (stmts.length) await db.batch(stmts);
  // v3.97：库存已按实盘调完 → 再把选定的整机件跟着跃迁（盘亏置 lost / 盘盈回收 instock）
  const sc = await commitStockTakeSerials(db, owner, t, sp.plan, reviewer || t.reviewer || '');
  await bumpRevision(db, owner);
  const r = { ok: true, adjusted_items: adjusted, gain: +gain.toFixed(2), loss: +loss.toFixed(2), gain_amount: +gainAmount.toFixed(2), loss_amount: +lossAmount.toFixed(2), batch_items: batchProducts.size };
  r.serials = {
    lost: (sp.plan || []).filter(x => x.to === 'lost').length,
    restored: (sp.plan || []).filter(x => x.to === 'instock').length,
    done: sc.done, sns: sc.sns,
  };
  if (sc.failed.length) { r.serials.failed = sc.failed; warnings.push(`有 ${sc.failed.length} 件序列号状态未能回写`); }
  const allWarn = warnings.concat(sp.warnings || []);
  if (allWarn.length) r.warnings = allWarn;
  return r;
}

// 构造盘点差异报告的 INSERT statement（v3.16b：过账时固化，供历史追溯/打印）
function buildStockTakeReportInsert(db, owner, takeId, code, o) {
  const netQty = +(o.gain - o.loss).toFixed(2);
  const netAmount = +(o.gainAmount - o.lossAmount).toFixed(2);
  const reasonsArr = Object.entries(o.lossByReason).map(([k, v]) => ({ reason: k, qty: +Number(v.qty).toFixed(2), amount: +Number(v.amount).toFixed(2) }));
  return db.prepare(`INSERT INTO stock_take_reports
    (owner, stock_take_id, report_no, total_items, diff_items, gain_qty, gain_amount, loss_qty, loss_amount,
     adj_qty, adj_amount, reason_breakdown, created_at, generated_by)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(owner, takeId, (code ? code + '-R' : 'R-' + takeId), o.totalItems, o.adjusted,
      +o.gain.toFixed(2), +o.gainAmount.toFixed(2), +o.loss.toFixed(2), +o.lossAmount.toFixed(2),
      netQty, netAmount, JSON.stringify(reasonsArr), Date.now(), o.reviewer || null);
}

// 盘点差异报告固化查询：按某盘点单取报告
export async function getStockTakeReport(db, owner, takeId) {
  const r = await first(db,
    `SELECT r.*, st.code AS take_code, st.batch_no, st.kind, st.operator_name, w.name AS warehouse_name
     FROM stock_take_reports r LEFT JOIN stock_takes st ON st.id=r.stock_take_id
     LEFT JOIN warehouses w ON w.id=st.warehouse_id
     WHERE r.stock_take_id=? AND r.owner=?`, [takeId, owner]);
  if (!r) return null;
  try { r.reason_breakdown = JSON.parse(r.reason_breakdown || '[]'); } catch (_) { r.reason_breakdown = []; }
  return r;
}
// 列报告（历史可查）：可按盘点单号/日期
export async function listStockTakeReports(db, owner, { page = 1, pageSize = 30, takeId } = {}) {
  const cond = ['r.owner=?']; const args = [owner];
  if (takeId) { cond.push('r.stock_take_id=?'); args.push(Number(takeId)); }
  const total = (await first(db, `SELECT COUNT(*) AS c FROM stock_take_reports r WHERE ${cond.join(' AND ')}`, args))?.c || 0;
  const rows = await all(db,
    `SELECT r.*, st.code AS take_code, st.batch_no, st.kind, w.name AS warehouse_name
     FROM stock_take_reports r LEFT JOIN stock_takes st ON st.id=r.stock_take_id
     LEFT JOIN warehouses w ON w.id=st.warehouse_id
     WHERE ${cond.join(' AND ')} ORDER BY r.id DESC LIMIT ? OFFSET ?`,
    [...args, pageSize, (page - 1) * pageSize]);
  for (const r of rows) { try { r.reason_breakdown = JSON.parse(r.reason_breakdown || '[]'); } catch (_) { r.reason_breakdown = []; } }
  return { total, page, pageSize, rows };
}

export async function cancelStockTake(db, owner, id) {
  const t = await getStockTake(db, id, owner);
  if (!t) return { error: 'not_found' };
  if (t.status === 'completed') return { error: 'completed_cannot_cancel' };
  if (t.status === 'cancelled') return { error: 'already' };
  await run(db, `UPDATE stock_takes SET status='cancelled' WHERE id=? AND owner=?`, [id, owner]);
  await bumpRevision(db, owner);
  return { ok: true };
}

// 差异汇总报表：按 (仓库/分类/状态/日期范围) 聚合已完成盘点单的盘盈盘亏数量与金额、报损原因分布
export async function stockTakeDiffReport(db, owner, { group = 'warehouse', from, to, status = 'completed' } = {}) {
  const cond = ['i.counted_qty IS NOT NULL', 'ABS(i.counted_qty-i.expected_qty)>0.0001', 'st.owner=?'];
  const args = [owner];
  if (status && status !== 'all') { cond.push('st.status=?'); args.push(status); }
  if (from) { cond.push('st.created_at>=?'); args.push(Number(from)); }
  if (to) { cond.push('st.created_at<=?'); args.push(Number(to)); }
  let sel, by;
  if (group === 'category') { sel = 'COALESCE(c.name,\'未分类\') AS key'; by = 'c.name'; }
  else if (group === 'warehouse') { sel = 'COALESCE(w.name,\'未知仓\') AS key'; by = 'w.name'; }
  else { sel = `CASE WHEN i.counted_qty>i.expected_qty THEN '盘盈' ELSE '盘亏' END AS key`; by = '1'; }
  const rows = await all(db,
    `SELECT ${sel},
            SUM(CASE WHEN i.counted_qty>i.expected_qty THEN (i.counted_qty-i.expected_qty) ELSE 0 END) AS gain_qty,
            SUM(CASE WHEN i.counted_qty<i.expected_qty THEN (i.expected_qty-i.counted_qty) ELSE 0 END) AS loss_qty,
            SUM((i.counted_qty-i.expected_qty)*COALESCE(p.cost_price,0)) AS amount_diff,
            SUM(CASE WHEN i.counted_qty<i.expected_qty AND i.loss_reason IS NOT NULL THEN 1 ELSE 0 END) AS reason_items,
            COUNT(*) AS items
     FROM stock_take_items i
     JOIN stock_takes st ON st.id=i.take_id
     JOIN products p ON p.id=i.product_id
     LEFT JOIN warehouses w ON w.id=st.warehouse_id
     LEFT JOIN categories c ON c.id=p.category_id
     WHERE ${cond.join(' AND ')} GROUP BY ${by} ORDER BY items DESC`, args);
  // 报损原因分布（独立 args，避免与上面分组查询的 args 混淆）
  const rCond = ['i.counted_qty IS NOT NULL', 'i.counted_qty<i.expected_qty', 'st.owner=?'];
  const rArgs = [owner];
  if (status && status !== 'all') { rCond.push('st.status=?'); rArgs.push(status); }
  if (from) { rCond.push('st.created_at>=?'); rArgs.push(Number(from)); }
  if (to) { rCond.push('st.created_at<=?'); rArgs.push(Number(to)); }
  const reasons = await all(db,
    `SELECT COALESCE(i.loss_reason,'未填') AS reason, COUNT(*) AS cnt, SUM(i.expected_qty-i.counted_qty) AS qty
     FROM stock_take_items i JOIN stock_takes st ON st.id=i.take_id
     WHERE ${rCond.join(' AND ')}
     GROUP BY reason ORDER BY cnt DESC`, rArgs);
  const totals = rows.reduce((s, r) => {
    s.gain_qty += Number(r.gain_qty || 0); s.loss_qty += Number(r.loss_qty || 0);
    s.amount_diff += Number(r.amount_diff || 0); s.items += Number(r.items || 0);
    return s;
  }, { gain_qty: 0, loss_qty: 0, amount_diff: 0, items: 0 });
  return { rows, reasons, totals: { ...totals, gain_qty: +totals.gain_qty.toFixed(2), loss_qty: +totals.loss_qty.toFixed(2), amount_diff: +totals.amount_diff.toFixed(2) } };
}


// ---------- 电子单据分享（公开签字）----------
// token 用 24 字节随机；DB 仅存 sha256(token) 防泄漏；公开接口按 token_hash 查 shared_docs
async function hashTokenHex(token) {
  const enc = new TextEncoder();
  const buf = await crypto.subtle.digest('SHA-256', enc.encode(token));
  return bytesToHex(new Uint8Array(buf));
}

// ---- 账套级 KV 设置（workspace_settings）----
// 通用 key-value；key='share_sign_roles' 存签字启用角色 JSON 数组（016）
export async function getWorkspaceSetting(db, owner, key, dft = null) {
  const row = await first(db, `SELECT value FROM workspace_settings WHERE owner=? AND key=?`, [owner, key]);
  if (!row) return dft;
  try { return JSON.parse(row.value); } catch (_) { return dft; }
}
export async function setWorkspaceSetting(db, owner, key, value) {
  const j = JSON.stringify(value);
  await run(db, `INSERT INTO workspace_settings(owner,key,value,updated_at) VALUES(?,?,?,?)
    ON CONFLICT(owner,key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`,
    [owner, key, j, Date.now()]);
  return { ok: true };
}
/* ================= 库存策略（账套级，v3.50） =================
 * 存储：workspace_settings(key='stock_policy') = { neg: 0|1 }
 *   neg=1 → 允许负库存出库：库存不足不再拦截，inventory 直接扣成负数。
 * 默认 neg=0，与 v3.33 之前的历史行为一致，存量账套零影响。
 *
 * 为什么做成「账套级长期策略」而不是继续用单次 force：
 *   单据确认前销售常常还不知道货到没到（先开单后补货是配件行业的常态），
 *   每单都弹一次「是否强制出库」——弹窗疲劳之后的肌肉记忆就是一路点确定，
 *   等于没有拦截。要么拦死、要么放行，二选一，别让人条件反射地跳过。
 *
 * 边界（不可放宽）：整机商品(machine_model_id)仍必须是在库实体机；
 *   序列号商品仍必须逐件指定在库件。这两类是"实物台账"，负数在物理上不成立——
 *   "卖一台不存在的机器"不叫负库存，叫假数据。
 */
const DEFAULT_STOCK_POLICY = { neg: 0 };
function normStockPolicy(raw) {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_STOCK_POLICY };
  return { neg: raw.neg ? 1 : 0 };
}
export async function getStockPolicy(db, owner) {
  return normStockPolicy(await getWorkspaceSetting(db, owner, 'stock_policy', null));
}
export async function setStockPolicy(db, owner, patch) {
  const cur = await getStockPolicy(db, owner);
  const next = normStockPolicy({ ...cur, ...(patch && typeof patch === 'object' ? patch : {}) });
  await setWorkspaceSetting(db, owner, 'stock_policy', next);
  await bumpRevision(db, owner);
  return next;
}
/** 本次出库是否放行负库存：单次 force（本次授权） 或 账套策略 neg=1（长期授权）。
 *  取策略失败一律回落到「不放行」—— 宁可拦住让人确认，也不能因为读库异常就悄悄扣成负数。 */
async function negAllowed(db, owner, force) {
  if (force) return true;
  try { return (await getStockPolicy(db, owner)).neg === 1; } catch (_) { return false; }
}

/* ============ 工作台布局（v3.52）：经营概况等区块可拖动排序、可隐藏 ============
 * 存 workspace_settings.dash_layout，账套级、零 DDL，三件套与 stock_policy 同构。
 * 为什么不是「前端 localStorage 一存了事」：工作台布局是**账套的**运营习惯
 * （老板看毛利、仓管看低库存、会计看应收），换台设备、换个人登录都该一致。
 * 键名与默认序都在服务端定义 —— 前端只认 id，新增区块时老账套的布局不会「少一块」。
 */
export const DASH_BLOCKS = [
  { id: 'quick',    label: '快速开单',          pin: true },   // pin：唯一的开单入口，不允许被藏掉
  { id: 'todo',     label: '待办事项' },
  { id: 'waitio',   label: '待出入库' },
  { id: 'kpi',      label: '经营概况' },
  { id: 'ai',       label: '小莓 AI 助手' },
  { id: 'trend14',  label: '近 14 日销售趋势' },
  { id: 'cash30',   label: '近 30 日资金流' },
  { id: 'profit',   label: '本月经营损益' },
  { id: 'aging',    label: '库存库龄分布' },
  { id: 'ar',       label: '应收账龄（客户）' },
  { id: 'ap',       label: '应付账龄（供应商）' },
  { id: 'lowstock', label: '低库存预警' },
  { id: 'top',      label: '销售 TOP 商品' },
  { id: 'health',   label: '库存健康分析' },   // v3.74 呆滞库存与周转率
  { id: 'goal',     label: '经营目标进度' },   // v3.74 月度目标（销售/毛利/回款）
  { id: 'due',      label: '应收应付到期提醒' }, // v3.74 到期/逾期 + 催收
  { id: 'brief',    label: '今日经营快报' },    // v3.75 今日销售/毛利/收款/开单/入库 vs 前7日均值
];
/** 经营概况里的 8 张指标卡（第二层可移动：区块内再拖） */
export const DASH_KPI_CARDS = [
  { id: 'today_sales', label: '今日销售额' },
  { id: 'net_profit',  label: '本月经营净利' },
  { id: 'ar_due',      label: '应收（客户）' },
  { id: 'ap_due',      label: '应付（供应商）' },
  { id: 'inv_value',   label: '库存货值' },
  { id: 'slow_value',  label: '呆滞货值' },
  { id: 'low_stock',   label: '低库存预警' },
  { id: 'high_stock',  label: '高库存预警' },   // v3.80：前端 DASH_DEF_KPI 早已渲染此卡并随布局回传，
                                                // 后端此前漏登记 → normDashLayout 把未知 id 剔除，
                                                // 用户存一次布局这张卡就消失（前后端清单漂移）
  { id: 'service_open',label: '在修工单' },
];
const DASH_BLOCK_IDS = DASH_BLOCKS.map(b => b.id);
const DASH_KPI_IDS = DASH_KPI_CARDS.map(c => c.id);
const DASH_PINNED = new Set(DASH_BLOCKS.filter(b => b.pin).map(b => b.id));

export function defaultDashLayout() {
  return { order: [...DASH_BLOCK_IDS], hidden: [], kpi_order: [...DASH_KPI_IDS], kpi_hidden: [] };
}
/** 规范化：剔除未知 id、去重、把「布局里没有的」补到末尾 ——
 *  这样以后新增区块会自动出现在老账套工作台上，而不是被老布局永久屏蔽。
 *  钉住的区块（quick）强制不可隐藏：把唯一开单入口藏掉不是「个性化」，是把自己锁在门外。 */
export function normDashLayout(raw) {
  if (!raw || typeof raw !== 'object') return defaultDashLayout();
  const uniq = (list, known) => {
    const seen = new Set(), out = [];
    for (const x of (Array.isArray(list) ? list : [])) {
      const id = String(x == null ? '' : x);
      if (!known.includes(id) || seen.has(id)) continue;
      seen.add(id); out.push(id);
    }
    return out;
  };
  const order = uniq(raw.order, DASH_BLOCK_IDS);
  for (const id of DASH_BLOCK_IDS) if (!order.includes(id)) order.push(id);
  const hidden = uniq(raw.hidden, DASH_BLOCK_IDS).filter(id => !DASH_PINNED.has(id));
  const kpi_order = uniq(raw.kpi_order, DASH_KPI_IDS);
  for (const id of DASH_KPI_IDS) if (!kpi_order.includes(id)) kpi_order.push(id);
  const kpi_hidden = uniq(raw.kpi_hidden, DASH_KPI_IDS);
  return { order, hidden, kpi_order, kpi_hidden };
}
export async function getDashLayout(db, owner) {
  return normDashLayout(await getWorkspaceSetting(db, owner, 'dash_layout', null));
}
export async function setDashLayout(db, owner, patch) {
  const src = (patch && typeof patch === 'object') ? patch : {};
  const save = async (next) => {
    await setWorkspaceSetting(db, owner, 'dash_layout', next);
    await bumpRevision(db, owner);
    return next;
  };
  // reset=true → 直接回默认，不走「并入当前」：用户点「恢复默认」的意图就是丢掉现有排版，
  // 若走合并逻辑，已隐藏的区块会被 cur.hidden 原样塞回来，按钮看着像没反应。
  if (src.reset) return save(defaultDashLayout());
  const cur = await getDashLayout(db, owner);   // 只读一次，四段字段共用
  const next = normDashLayout({
    order: src.order != null ? src.order : cur.order,
    hidden: src.hidden != null ? src.hidden : cur.hidden,
    kpi_order: src.kpi_order != null ? src.kpi_order : cur.kpi_order,
    kpi_hidden: src.kpi_hidden != null ? src.kpi_hidden : cur.kpi_hidden,
  });
  return save(next);
}
/** 供前端渲染编辑面板：区块与指标卡的 id/名称/可否隐藏 */
export function dashLayoutMeta() {
  return {
    blocks: DASH_BLOCKS.map(b => ({ id: b.id, label: b.label, pinned: !!b.pin })),
    kpi_cards: DASH_KPI_CARDS.map(c => ({ id: c.id, label: c.label })),
  };
}

// 启用的签字角色：默认三方全开；账套可关掉某方（则该角色不再要求签字、不再展示给签署方）
export async function getShareRoles(db, owner) {
  const enabled = await getWorkspaceSetting(db, owner, 'share_sign_roles', null);
  if (Array.isArray(enabled) && enabled.length) {
    // 白名单收敛 + 保序
    return SHARE_ROLES.filter(r => enabled.includes(r));
  }
  return SHARE_ROLES.slice();
}
export async function setShareRoles(db, owner, roles) {
  if (!Array.isArray(roles)) return { error: 'bad_roles' };
  const clean = SHARE_ROLES.filter(r => roles.includes(r)); // 至少留一
  if (!clean.length) return { error: 'at_least_one' };
  await setWorkspaceSetting(db, owner, 'share_sign_roles', clean);
  return { roles: clean };
}

// ---- 分享流转状态机 ----
// status: sent=待签字 / partial=部分签字 / signed=启用角色全部签完 / （撤销沿用 revoked=1）
const SHARE_ROLES = ['customer', 'handler', 'reviewer'];
const SHARE_ROLE_LABEL = { customer: '客户', handler: '经手人', reviewer: '复核' };
function shareRoleLabel(r) { return SHARE_ROLE_LABEL[r] || r; }
function shareStatusOfCount(n, enabledCount) {
  const need = Math.max(1, enabledCount || SHARE_ROLES.length);
  return n >= need ? 'signed' : (n > 0 ? 'partial' : 'sent');
}
async function shareSigCount(db, shareId) {
  const row = await first(db, `SELECT COUNT(*) AS c FROM shared_signatures WHERE share_id=?`, [shareId]);
  return row ? Number(row.c) : 0;
}
// 流转事件留痕：create / sign / revoke / regen
async function logShareEvent(db, shareId, event, role, actorName, detail, ip) {
  await run(db,
    `INSERT INTO shared_events(share_id,event,role,actor_name,detail,created_at,ip)
     VALUES(?,?,?,?,?,?,?)`,
    [shareId, event, role || null, actorName || '', detail || '', Date.now(), ip || '']);
}

// 同一订单不重复创建：返回旧 share 或新建。返回 { share, token } —— token 仅此瞬间可见，DB 仅存 hash
export async function createOrReuseShare(db, { owner, orderKind, orderId, createdBy, expiresAt = null, note = '', ip = '' }) {
  const rows = await all(db,
    `SELECT * FROM shared_docs WHERE owner=? AND order_kind=? AND order_id=? AND revoked=0 ORDER BY id DESC LIMIT 1`,
    [owner, orderKind, orderId]);
  if (rows.length) {
    // 已有：返回既有 share（token 不再可恢复，故仅作状态展示；如需新链则走 revoke 后创建）
    return { share: rows[0], token: null, reused: true };
  }
  const token = bytesToHex(crypto.getRandomValues(new Uint8Array(24)));
  const tokenHash = await hashTokenHex(token);
  const r = await run(db,
    `INSERT INTO shared_docs(owner,order_kind,order_id,token_hash,note,created_by,created_at,expires_at,status)
     VALUES(?,?,?,?,?,?,?,?,'sent')`,
    [owner, orderKind, orderId, tokenHash, note || '', createdBy || null, Date.now(), expiresAt || null]);
  const id = lid(r);
  const share = await first(db, `SELECT * FROM shared_docs WHERE id=?`, [id]);
  // 流转留痕：此前有被撤销的旧分享 -> regen（重新生成），否则 create
  const prev = await first(db,
    `SELECT COUNT(*) AS c FROM shared_docs WHERE owner=? AND order_kind=? AND order_id=? AND revoked=1`,
    [owner, orderKind, orderId]);
  const isRegen = Number(prev ? prev.c : 0) > 0;
  await logShareEvent(db, id, isRegen ? 'regen' : 'create', null, '',
    isRegen ? '重新生成分享链接（旧链接已失效）' : '创建分享链接', ip);
  return { share, token, reused: false };
}

// 公开：用 token 取单据快照（公开版：脱敏不暴露内部 id/owner/token），并包含"是否已签字"
export async function getShareByToken(db, token) {
  const tokenHash = await hashTokenHex(token);
  const s = await first(db, `SELECT * FROM shared_docs WHERE token_hash=?`, [tokenHash]);
  if (!s) return { error: 'not_found' };
  if (s.revoked) return { error: 'revoked' };
  if (s.expires_at && Date.now() > Number(s.expires_at)) return { error: 'expired' };
  // 拉订单快照（按 order_kind 分支）
  let snap = null;
  if (s.order_kind === 'sales') snap = await salePrintData(db, s.owner, s.order_id);
  else if (s.order_kind === 'purchases') snap = await purchasePrintData(db, s.owner, s.order_id);
  if (!snap) return { error: 'order_missing' };
  const sigs = await all(db,
    `SELECT role, signer_name, signed_at FROM shared_signatures WHERE share_id=?`, [s.id]);
  const events = await all(db,
    `SELECT event, role, actor_name, detail, created_at, ip FROM shared_events WHERE share_id=? ORDER BY id DESC`, [s.id]);
  const confirmations = await all(db,
    `SELECT confirm_type, name, comment, confirmed_at FROM share_confirmations WHERE share_id=? ORDER BY id DESC`, [s.id]);
  // 仅对启用角色计数：signed 需启用角色全部签完
  const enabledRoles = await getShareRoles(db, s.owner);
  const need = Math.max(1, enabledRoles.length);
  const status = shareStatusOfCount(sigs.length, enabledRoles.length);
  const neededRoles = enabledRoles;             // 前端据此渲染需签角色
  const requiredCount = need;
  return {
    doc: snap,
    share: { id: s.id, order_kind: s.order_kind, created_at: s.created_at, note: s.note, status, revoked: !!s.revoked,
             needed_roles: neededRoles, required_count: requiredCount },
    signatures: sigs,
    events,
    confirmations,
  };
}

// 公开：保存签字（限 < ~120KB base64 防滥用）
export async function signShare(db, token, { role, signerName, imageData, ip }) {
  if (!['customer', 'handler', 'reviewer'].includes(role)) return { error: 'bad_role' };
  // v3.35：签名页取消二次输入姓名（手写签名即凭证）；兼容旧调用，未传姓名时以角色名兜底
  const t = (signerName || '').trim() || shareRoleLabel(role);
  const img = imageData || '';
  if (!t) return { error: 'name_required' };
  if (!img.startsWith('data:image/png;base64,') || img.length > 120000) return { error: 'bad_signature' };
  const tokenHash = await hashTokenHex(token);
  const s = await first(db, `SELECT * FROM shared_docs WHERE token_hash=?`, [tokenHash]);
  if (!s) return { error: 'not_found' };
  if (s.revoked) return { error: 'revoked' };
  if (s.expires_at && Date.now() > Number(s.expires_at)) return { error: 'expired' };
  // BUG-6 修复：同一角色已签字则拒绝重复提交（防接口绕过 UI 覆盖重签）；
  // 三方签署完成后拒绝再改签（防 signed 态被任意重写签名内容）。
  const existing = await first(db, `SELECT id FROM shared_signatures WHERE share_id=? AND role=?`, [s.id, role]);
  if (existing) return { error: 'already_signed' };
  if (s.status === 'signed') return { error: 'already_completed' };
  await run(db,
    `INSERT INTO shared_signatures(share_id,role,signer_name,image_data,signed_at,ip)
     VALUES(?,?,?,?,?,?)`,
    [s.id, role, t, img, Date.now(), ip || '']);
  // 状态推进：仅需启用角色全部签完即 signed（016：可关闭某角色不再要求）
  const enabledRoles = await getShareRoles(db, s.owner);
  const doneCount = (await all(db, `SELECT role FROM shared_signatures WHERE share_id=?`, [s.id]))
    .filter(r => enabledRoles.includes(r.role)).length;
  const next = shareStatusOfCount(doneCount, enabledRoles.length);
  await run(db, `UPDATE shared_docs SET status=? WHERE id=?`, [next, s.id]);
  // 留痕：仅记录本次首签事件（重复签字已在上面被拒绝，不再产生时间线）
  await logShareEvent(db, s.id, 'sign', role, t, `提交「${shareRoleLabel(role)}」签字`, ip);
  return { ok: true };
}

// 内部：列出某订单的分享与签字汇总（出库方查看）
export async function listShareForOrder(db, owner, orderKind, orderId) {
  const shares = await all(db,
    `SELECT * FROM shared_docs WHERE owner=? AND order_kind=? AND order_id=? ORDER BY id DESC`,
    [owner, orderKind, orderId]);
  if (!shares.length) return { rows: [] };
  const ids = shares.map(s => s.id);
  // 简化：签名靠逐 share 拉，列表场景分享数有限（一般 1 个订单 1 个分享）
  const enabledRoles = await getShareRoles(db, owner);
  const need = Math.max(1, enabledRoles.length);
  const out = [];
  for (const s of shares) {
    const sigs = await all(db, `SELECT role, signer_name, signed_at, image_data FROM shared_signatures WHERE share_id=?`, [s.id]);
    const events = await all(db, `SELECT event, role, actor_name, detail, created_at, ip FROM shared_events WHERE share_id=? ORDER BY id DESC`, [s.id]);
    // 只统计启用角色里的签字数（016：关闭某角色后，历史该角色签名不再计入完成）
    const doneCount = sigs.filter(sg => enabledRoles.includes(sg.role)).length;
    out.push({ ...s, status: shareStatusOfCount(doneCount, enabledRoles.length), signatures: sigs, events,
               needed_roles: enabledRoles, required_count: need });
  }
  return { rows: out };
}

// 内部：撤销分享（不删数据，仅 revoked=1）
export async function revokeShare(db, owner, shareId, actorName = '') {
  await run(db, `UPDATE shared_docs SET revoked=1 WHERE id=? AND owner=?`, [shareId, owner]);
  await logShareEvent(db, shareId, 'revoke', null, actorName, '撤销分享链接', '');
  return { ok: true };
}

// BUG-FIX(v3.16)：批量撤销某订单下全部 active 分享（force 重新生成前清场）。
// 与单 share revoke 区别：本函数按 (owner, order_kind, order_id, revoked=0) 锁定整批。
export async function revokeAllActiveShares(db, owner, orderKind, orderId, actorName = '') {
  const rows = await all(db,
    `SELECT id FROM shared_docs WHERE owner=? AND order_kind=? AND order_id=? AND revoked=0`,
    [owner, orderKind, orderId]);
  for (const s of rows) {
    await run(db, `UPDATE shared_docs SET revoked=1 WHERE id=? AND owner=?`, [s.id, owner]);
    await logShareEvent(db, s.id, 'revoke', null, actorName, '撤销分享链接（force 重建）', '');
  }
  return { revoked: rows.length };
}

// ========== 销售退货（v1.5：原单红冲）==========
// 从已确认销售单发起退货；确认后回补库存 + 冲减应收 + 回冲毛利。
// 退货单自身留痕，不改原销售单，避免破坏审计链。

// 查询某已确认销售单"可退"明细（含已退数量累计，用于限量退货）
export async function returnableOfSale(db, owner, saleId) {
  const o = await getSale(db, saleId, owner);
  if (!o) return { error: 'not_found' };
  if (o.status !== 'confirmed') return { error: 'not_confirmed' };
  const items = await all(db,
    `SELECT si.id AS src_item_id, si.product_id, si.qty AS sold_qty, si.price, si.cost,
            p.name AS product_name, p.unit, p.serial_tracked,
            (SELECT COALESCE(SUM(sri.qty),0) FROM sales_return_items sri
               JOIN sales_returns sr ON sr.id=sri.return_id
               WHERE sri.src_item_id=si.id AND sr.owner=? AND sr.status='confirmed') AS returned_qty
     FROM sales_items si LEFT JOIN products p ON p.id=si.product_id
     WHERE si.order_id=? ORDER BY si.id`, [owner, saleId]);
  const list = items.map(it => {
    const sold = Number(it.sold_qty) || 0, ret = Number(it.returned_qty) || 0;
    const returnable = Math.max(0, +(sold - ret).toFixed(3));
    return { src_item_id: it.src_item_id, product_id: it.product_id, product_name: it.product_name || '',
             unit: it.unit || '', sold_qty: sold, returned_qty: ret, returnable,
             price: Number(it.price), cost: Number(it.cost),
             serial_tracked: Number(it.serial_tracked) === 1 ? 1 : 0 };
  });
  return { sale: { id: o.id, code: o.code, customer_id: o.customer_id, customer_name: o.customer_name || '',
                    warehouse_id: o.warehouse_id, warehouse_name: o.warehouse_name || '', total: Number(o.total) },
           returnable_total: list.reduce((s, x) => s + x.returnable * x.price, 0), items: list };
}

// 创建退货单（草稿）：saleId 可为空（无源直退）；warehouse_id 退回仓库
export async function createSaleReturn(db, owner, { source_sale_id = null, warehouse_id, customer_id = null, reason = '', note = '', created_by = null }, items) {
  if (!warehouse_id) return { error: 'warehouse_required' };
  const badRef = await assertItemRefs(db, owner, items, [['products', 'product_id', '商品']]);
  if (badRef) return badRef;
  const wh = await first(db, `SELECT id FROM warehouses WHERE id=? AND owner=?`, [warehouse_id, owner]);
  if (!wh) return { error: 'bad_warehouse' };
  // 无源直退也必须指定客户（否则应收无法归集）
  if (!source_sale_id && !customer_id) return { error: 'customer_required_for_direct' };
  // 有源退货：校验源单存在且已确认，客户自动取源单
  let autoCus = customer_id;
  if (source_sale_id) {
    const o = await getSale(db, source_sale_id, owner);
    if (!o) return { error: 'source_not_found' };
    if (o.status !== 'confirmed') return { error: 'source_not_confirmed' };
    if (!autoCus) autoCus = o.customer_id;
  }
  if (autoCus) {
    const c = await first(db, `SELECT id FROM customers WHERE id=? AND owner=?`, [autoCus, owner]);
    if (!c) return { error: 'bad_customer' };
  }
  const code = await nextCode(db, owner, 'sales_returns', 'RT');
  const r = await run(db,
    `INSERT INTO sales_returns(owner,code,source_sale_id,customer_id,warehouse_id,status,total,reason,note,created_at,created_by)
     VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
    [owner, code, source_sale_id, autoCus || null, warehouse_id, 'draft', 0, reason || '', note || '', Date.now(), created_by || null]);
  const rid = lid(r);
  // 写明细并做限量校验（有源时：累计已退 + 本次 ≤ 原售数量）；失败回滚草稿主行避免残留空单
  try {
    await writeReturnItems(db, owner, rid, items, source_sale_id);
  } catch (e) {
    await run(db, `DELETE FROM sales_return_items WHERE return_id=?`, [rid]);
    await run(db, `DELETE FROM sales_returns WHERE id=? AND owner=?`, [rid, owner]);
    throw e;
  }
  await recomputeReturn(db, rid);
  await bumpRevision(db, owner);
  return { id: rid, code };
}

async function writeReturnItems(db, owner, rid, items, sourceSaleId) {
  let itemsArr = items || [];
  for (const it of itemsArr) {
    const product_id = +it.product_id;
    const qty = +it.qty;
    if (!product_id || !(qty > 0)) continue;
    // 成本与价格：有源则从该商品源单行继承，无源则查商品现成本
    let price = +it.price || 0, cost = +it.cost || 0;
    if (sourceSaleId) {
      const src = await first(db,
        `SELECT si.price, si.cost, si.qty AS orig_qty, si.id AS src_id
         FROM sales_items si JOIN sales_orders so ON so.id=si.order_id
         WHERE si.order_id=? AND si.product_id=? AND so.owner=?`, [sourceSaleId, product_id, owner]);
      if (src) { price = +it.price || Number(src.price); cost = Number(src.cost); }
    } else {
      const p = await first(db, `SELECT cost_price FROM products WHERE id=? AND owner=?`, [product_id, owner]);
      if (!p) continue;
      cost = Number(p.cost_price) || 0;
    }
    // 有源限量：确保已确认退货 + 本次 ≤ 原售
    if (sourceSaleId) {
      const sold = await first(db,
        `SELECT COALESCE(SUM(si.qty),0) AS n FROM sales_items si
         JOIN sales_orders so ON so.id=si.order_id WHERE si.product_id=? AND si.order_id=? AND so.owner=?`,
        [product_id, sourceSaleId, owner]);
      const already = await first(db,
        `SELECT COALESCE(SUM(sri.qty),0) AS n FROM sales_return_items sri
         JOIN sales_returns sr ON sr.id=sri.return_id
         WHERE sri.product_id=? AND sr.source_sale_id=? AND sr.owner=? AND sr.status='confirmed'`,
        [product_id, sourceSaleId, owner]);
      const left = (Number(sold?.n || 0)) - (Number(already?.n || 0));
      if (qty > left) throw new Error('over_return:' + product_id);
    }
    await run(db,
      `INSERT INTO sales_return_items(return_id,product_id,qty,price,cost,src_item_id,serial_nos) VALUES(?,?,?,?,?,?,?)`,
      [rid, product_id, qty, price, cost, it.src_item_id || null, normSerialList(it.serial_nos).join(',')]);
  }
}

async function recomputeReturn(db, rid) {
  const items = await all(db, `SELECT qty, price FROM sales_return_items WHERE return_id=?`, [rid]);
  let total = 0;
  for (const it of items) total += Number(it.qty) * Number(it.price);
  await run(db, `UPDATE sales_returns SET total=? WHERE id=?`, [total, rid]);
}

export async function getSaleReturn(db, id, owner) {
  return first(db, `SELECT * FROM sales_returns WHERE id=? AND owner=?`, [id, owner]);
}
// 退货单详情（含客户/仓库/源单名，供前端展示）
export async function getSaleReturnDetail(db, id, owner) {
  return first(db,
    `SELECT sr.*, c.name AS customer_name, w.name AS warehouse_name, s.code AS source_code
     FROM sales_returns sr
     LEFT JOIN customers c ON c.id=sr.customer_id
     LEFT JOIN warehouses w ON w.id=sr.warehouse_id
     LEFT JOIN sales_orders s ON s.id=sr.source_sale_id
     WHERE sr.id=? AND sr.owner=?`, [id, owner]);
}
export async function getSaleReturnItems(db, rid) {
  return all(db, `SELECT sri.*, p.name AS product_name, p.unit
                  FROM sales_return_items sri LEFT JOIN products p ON p.id=sri.product_id
                  WHERE sri.return_id=? ORDER BY sri.id`, [rid]);
}
export async function listSaleReturns(db, owner, { status = '', page = 1, pageSize = 30 } = {}) {
  let sql = `SELECT sr.*, c.name AS customer_name, w.name AS warehouse_name, s.code AS source_code
             FROM sales_returns sr
             LEFT JOIN customers c ON c.id=sr.customer_id
             LEFT JOIN warehouses w ON w.id=sr.warehouse_id
             LEFT JOIN sales_orders s ON s.id=sr.source_sale_id
             WHERE sr.owner=?`;
  const args = [owner];
  if (status) { sql += ` AND sr.status=?`; args.push(status); }
  sql += ` ORDER BY sr.id DESC LIMIT ? OFFSET ?`;
  args.push(pageSize, (page - 1) * pageSize);
  const rows = await all(db, sql, args);
  return { rows, page, pageSize };
}

// 确认退货：回补库存 + 记 stock_logs(sale_return, +qty) + 冲减原销售单毛利语义（原单不改）
export async function confirmSaleReturn(db, owner, rid) {
  const o = await getSaleReturn(db, rid, owner);
  if (!o) return { error: 'not_found' };
  if (o.status === 'confirmed') return { error: 'already' };
  if (o.status === 'cancelled') return { error: 'cancelled' };
  const items = await all(db, `SELECT product_id, qty, serial_nos FROM sales_return_items WHERE return_id=?`, [rid]);
  if (!items.length) return { error: 'no_items' };
  // 仓库必须存在
  const wh = await first(db, `SELECT id FROM warehouses WHERE id=? AND owner=?`, [o.warehouse_id, owner]);
  if (!wh) return { error: 'bad_warehouse' };
  // v3.93 件状态回写：先规划（纯读校验），过账前就把不合法 SN 挡掉
  const sPlan = await planReturnSerials(db, owner, o, items, 'sale');
  if (sPlan.error) return sPlan;
  const stmts = [];
  for (const it of items) {
    stmts.push(db.prepare(
      `INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)
       ON CONFLICT(owner,product_id,warehouse_id) DO UPDATE SET qty = qty + ?`)
      .bind(owner, it.product_id, o.warehouse_id, Number(it.qty), Number(it.qty)));
    stmts.push(db.prepare(
      `INSERT INTO stock_logs(owner,product_id,warehouse_id,type,qty_change,ref_id,created_at) VALUES(?,?,?,?,?,?,?)`)
      .bind(owner, it.product_id, o.warehouse_id, 'sale_return', Number(it.qty), rid, Date.now()));
  }
  stmts.push(db.prepare(`UPDATE sales_returns SET status='confirmed', confirmed_at=? WHERE id=? AND owner=?`)
    .bind(Date.now(), rid, owner));
  await db.batch(stmts);
  // 件收回在库（换退货仓 + 清客户归属），不合法的一律在前置校验阶段已挡下
  const sSer = await commitReturnSerials(db, owner, o, sPlan.plan, 'sale', '');
  await bumpRevision(db, owner);
  return {
    ok: true,
    serials: { ...sSer, shortage: sPlan.shortage || 0, warnings: sPlan.warnings && sPlan.warnings.length ? sPlan.warnings : undefined },
  };
}

// 撤销未确认退货单（回补前撤销，无库存影响）
export async function cancelSaleReturn(db, owner, rid) {
  const o = await getSaleReturn(db, rid, owner);
  if (!o) return { error: 'not_found' };
  if (o.status === 'cancelled') return { error: 'already_cancelled' };
  if (o.status === 'confirmed') return { error: 'already_confirmed' };
  await run(db, `UPDATE sales_returns SET status='cancelled' WHERE id=? AND owner=?`, [rid, owner]);
  await bumpRevision(db, owner);
  return { ok: true };
}

// ================= 采购退货 / 进货退货（v1.7）=================
// 镜像销售退货：把不合格/多发/错发退回供应商。确认时扣减库存(type='purchase_return', 负向)。

// 某已确认采购单的可退清单：sold→purchased，returnable = 已购 - 已确认退货
export async function returnableOfPurchase(db, owner, purchaseId) {
  const o = await getPurchase(db, purchaseId, owner);
  if (!o) return { error: 'not_found' };
  if (o.status !== 'confirmed') return { error: 'not_confirmed' };
  const items = await all(db,
    `SELECT pi.id AS src_item_id, pi.product_id, pi.qty AS bought_qty, pi.price,
            p.name AS product_name, p.unit, p.serial_tracked,
            (SELECT COALESCE(SUM(pri.qty),0) FROM purchase_return_items pri
               JOIN purchase_returns pr ON pr.id=pri.return_id
               WHERE pri.src_item_id=pi.id AND pr.owner=? AND pr.status='confirmed') AS returned_qty
     FROM purchase_items pi LEFT JOIN products p ON p.id=pi.product_id
     WHERE pi.order_id=? ORDER BY pi.id`, [owner, purchaseId]);
  const list = items.map(it => {
    const bought = Number(it.bought_qty) || 0, ret = Number(it.returned_qty) || 0;
    const returnable = Math.max(0, +(bought - ret).toFixed(3));
    return { src_item_id: it.src_item_id, product_id: it.product_id, product_name: it.product_name || '',
             unit: it.unit || '', bought_qty: bought, returned_qty: ret, returnable,
             price: Number(it.price),
             serial_tracked: Number(it.serial_tracked) === 1 ? 1 : 0 };
  });
  return { purchase: { id: o.id, code: o.code, supplier_id: o.supplier_id,
                    warehouse_id: o.warehouse_id, total: Number(o.total) },
           returnable_total: list.reduce((s, x) => s + x.returnable * x.price, 0), items: list };
}

// 创建进货退货单(草稿)：source_purchase_id 可为空(无源直退需供应商)；warehouse_id 退货出库仓
export async function createPurchaseReturn(db, owner, { source_purchase_id = null, warehouse_id, supplier_id = null, reason = '', note = '', created_by = null }, items) {
  if (!warehouse_id) return { error: 'warehouse_required' };
  const badRef = await assertItemRefs(db, owner, items, [['products', 'product_id', '商品']]);
  if (badRef) return badRef;
  const wh = await first(db, `SELECT id FROM warehouses WHERE id=? AND owner=?`, [warehouse_id, owner]);
  if (!wh) return { error: 'bad_warehouse' };
  if (!source_purchase_id && !supplier_id) return { error: 'supplier_required_for_direct' };
  let autoSup = supplier_id;
  if (source_purchase_id) {
    const o = await getPurchase(db, source_purchase_id, owner);
    if (!o) return { error: 'source_not_found' };
    if (o.status !== 'confirmed') return { error: 'source_not_confirmed' };
    if (!autoSup) autoSup = o.supplier_id;
  }
  if (autoSup) {
    const s = await first(db, `SELECT id FROM suppliers WHERE id=? AND owner=?`, [autoSup, owner]);
    if (!s) return { error: 'bad_supplier' };
  }
  const code = await nextCode(db, owner, 'purchase_returns', 'PRT');
  const r = await run(db,
    `INSERT INTO purchase_returns(owner,code,source_purchase_id,supplier_id,warehouse_id,status,total,reason,note,created_at,created_by)
     VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
    [owner, code, source_purchase_id, autoSup || null, warehouse_id, 'draft', 0, reason || '', note || '', Date.now(), created_by || null]);
  const rid = lid(r);
  try {
    await writePurReturnItems(db, owner, rid, items, source_purchase_id);
  } catch (e) {
    // 限量校验失败(over_return)等：回滚已插入的草稿主行，避免残留空单
    await run(db, `DELETE FROM purchase_return_items WHERE return_id=?`, [rid]);
    await run(db, `DELETE FROM purchase_returns WHERE id=? AND owner=?`, [rid, owner]);
    throw e;
  }
  await recomputePurReturn(db, rid);
  await bumpRevision(db, owner);
  return { id: rid, code };
}

async function writePurReturnItems(db, owner, rid, items, srcPurId) {
  items = items || [];
  for (const it of items) {
    const product_id = +it.product_id;
    const qty = +it.qty;
    if (!product_id || !(qty > 0)) continue;
    let price = +it.price || 0;
    if (srcPurId) {
      const src = await first(db,
        `SELECT pi.price, pi.qty AS orig_qty, pi.id AS src_id
         FROM purchase_items pi JOIN purchase_orders po ON po.id=pi.order_id
         WHERE pi.order_id=? AND pi.product_id=? AND po.owner=?`, [srcPurId, product_id, owner]);
      if (src) price = +it.price || Number(src.price);
    } else {
      // 无源直退：价格用传入值，若空则查商品成本
      if (!price) {
        const p = await first(db, `SELECT cost_price FROM products WHERE id=? AND owner=?`, [product_id, owner]);
        price = Number(p?.cost_price) || 0;
      }
    }
    if (srcPurId) {
      const bought = await first(db,
        `SELECT COALESCE(SUM(pi.qty),0) AS n FROM purchase_items pi
         JOIN purchase_orders po ON po.id=pi.order_id WHERE pi.product_id=? AND pi.order_id=? AND po.owner=?`,
        [product_id, srcPurId, owner]);
      const already = await first(db,
        `SELECT COALESCE(SUM(pri.qty),0) AS n FROM purchase_return_items pri
         JOIN purchase_returns pr ON pr.id=pri.return_id
         WHERE pri.product_id=? AND pr.source_purchase_id=? AND pr.owner=? AND pr.status='confirmed'`,
        [product_id, srcPurId, owner]);
      const left = (Number(bought?.n || 0)) - (Number(already?.n || 0));
      if (qty > left) throw new Error('over_return:' + product_id);
    }
    await run(db,
      `INSERT INTO purchase_return_items(return_id,product_id,qty,price,src_item_id,serial_nos) VALUES(?,?,?,?,?,?)`,
      [rid, product_id, qty, price, it.src_item_id || null, normSerialList(it.serial_nos).join(',')]);
  }
}

async function recomputePurReturn(db, rid) {
  const items = await all(db, `SELECT qty, price FROM purchase_return_items WHERE return_id=?`, [rid]);
  let total = 0;
  for (const it of items) total += Number(it.qty) * Number(it.price);
  await run(db, `UPDATE purchase_returns SET total=? WHERE id=?`, [total, rid]);
}

export async function getPurchaseReturn(db, id, owner) {
  return first(db, `SELECT * FROM purchase_returns WHERE id=? AND owner=?`, [id, owner]);
}
export async function getPurchaseReturnDetail(db, id, owner) {
  return first(db,
    `SELECT pr.*, s.name AS supplier_name, w.name AS warehouse_name, po.code AS source_code
     FROM purchase_returns pr
     LEFT JOIN suppliers s ON s.id=pr.supplier_id
     LEFT JOIN warehouses w ON w.id=pr.warehouse_id
     LEFT JOIN purchase_orders po ON po.id=pr.source_purchase_id
     WHERE pr.id=? AND pr.owner=?`, [id, owner]);
}
export async function getPurchaseReturnItems(db, rid) {
  return all(db, `SELECT pri.*, p.name AS product_name, p.unit
                  FROM purchase_return_items pri LEFT JOIN products p ON p.id=pri.product_id
                  WHERE pri.return_id=? ORDER BY pri.id`, [rid]);
}
export async function listPurchaseReturns(db, owner, { status = '', page = 1, pageSize = 30 } = {}) {
  let sql = `SELECT pr.*, s.name AS supplier_name, w.name AS warehouse_name, po.code AS source_code
             FROM purchase_returns pr
             LEFT JOIN suppliers s ON s.id=pr.supplier_id
             LEFT JOIN warehouses w ON w.id=pr.warehouse_id
             LEFT JOIN purchase_orders po ON po.id=pr.source_purchase_id
             WHERE pr.owner=?`;
  const args = [owner];
  if (status) { sql += ` AND pr.status=?`; args.push(status); }
  sql += ` ORDER BY pr.id DESC LIMIT ? OFFSET ?`;
  args.push(pageSize, (page - 1) * pageSize);
  const rows = await all(db, sql, args);
  return { rows, page, pageSize };
}

// 确认退货：扣减库存 + stock_logs(purchase_return, -qty)
export async function confirmPurchaseReturn(db, owner, rid) {
  const o = await getPurchaseReturn(db, rid, owner);
  if (!o) return { error: 'not_found' };
  if (o.status === 'confirmed') return { error: 'already' };
  if (o.status === 'cancelled') return { error: 'cancelled' };
  const items = await all(db, `SELECT product_id, qty, serial_nos FROM purchase_return_items WHERE return_id=?`, [rid]);
  if (!items.length) return { error: 'no_items' };
  const wh = await first(db, `SELECT id FROM warehouses WHERE id=? AND owner=?`, [o.warehouse_id, owner]);
  if (!wh) return { error: 'bad_warehouse' };
  // v3.93 件退厂：先规划（纯读校验），过账前挡掉不合法 SN
  const pPlan = await planReturnSerials(db, owner, o, items, 'purchase');
  if (pPlan.error) return pPlan;
  const stmts = [];
  for (const it of items) {
    const neg = -Number(it.qty);
    stmts.push(db.prepare(
      `INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)
       ON CONFLICT(owner,product_id,warehouse_id) DO UPDATE SET qty = qty + ?`)
      .bind(owner, it.product_id, o.warehouse_id, neg, neg));
    stmts.push(db.prepare(
      `INSERT INTO stock_logs(owner,product_id,warehouse_id,type,qty_change,ref_id,created_at) VALUES(?,?,?,?,?,?,?)`)
      .bind(owner, it.product_id, o.warehouse_id, 'purchase_return', neg, rid, Date.now()));
  }
  stmts.push(db.prepare(`UPDATE purchase_returns SET status='confirmed', confirmed_at=? WHERE id=? AND owner=?`)
    .bind(Date.now(), rid, owner));
  await db.batch(stmts);
  const pSer = await commitReturnSerials(db, owner, o, pPlan.plan, 'purchase', '');
  await bumpRevision(db, owner);
  return {
    ok: true,
    serials: { ...pSer, shortage: pPlan.shortage || 0, warnings: pPlan.warnings && pPlan.warnings.length ? pPlan.warnings : undefined },
  };
}

// 撤销未确认进货退货单（未过账，无库存影响）
export async function cancelPurchaseReturn(db, owner, rid) {
  const o = await getPurchaseReturn(db, rid, owner);
  if (!o) return { error: 'not_found' };
  if (o.status === 'cancelled') return { error: 'already_cancelled' };
  if (o.status === 'confirmed') return { error: 'already_confirmed' };
  await run(db, `UPDATE purchase_returns SET status='cancelled' WHERE id=? AND owner=?`, [rid, owner]);
  await bumpRevision(db, owner);
  return { ok: true };
}

// ================= 往来对账单 / 对账门户（v1.9）=================

// 生成/复用某往来单位的对账短链（出库方内部用，需 owner）。返回 { id, token }
// 对账以"当前有效链"为准：若已有未撤销链，自动作废旧链并新发一条，保证始终返回可用的原始 token。
export async function createStatementLink(db, { owner, partyKind, partyId, createdBy = null, note = '' }) {
  if (!['customer', 'supplier'].includes(partyKind)) return { error: 'bad_kind' };
  // 校验单位存在
  const tbl = partyKind === 'customer' ? 'customers' : 'suppliers';
  const p = await first(db, `SELECT id FROM ${tbl} WHERE id=? AND owner=?`, [partyId, owner]);
  if (!p) return { error: 'not_found' };
  // 作废旧链（该单位对账以最新链为准）
  await run(db,
    `UPDATE statement_links SET revoked=1 WHERE owner=? AND party_kind=? AND party_id=? AND revoked=0`,
    [owner, partyKind, partyId]);
  const token = bytesToHex(crypto.getRandomValues(new Uint8Array(24)));
  const tokenHash = await hashTokenHex(token);
  const r = await run(db,
    `INSERT INTO statement_links(owner,party_kind,party_id,token_hash,note,created_by,created_at,revoked)
     VALUES(?,?,?,?,?,?,?,0)`,
    [owner, partyKind, partyId, tokenHash, note || '', createdBy || null, Date.now()]);
  return { id: lid(r), token, reused: false };
}

// 某往来单位的对账数据（内部/公共复用）。kind=customer(应收) | supplier(应付)
export async function statementForParty(db, owner, kind, partyId) {
  const isCus = kind === 'customer';
  const tblParty = isCus ? 'customers' : 'suppliers';
  const tOrd = isCus ? 'sales_orders' : 'purchase_orders';
  const idCol = isCus ? 'customer_id' : 'supplier_id';
  const p = await first(db, `SELECT * FROM ${tblParty} WHERE id=? AND owner=?`, [partyId, owner]);
  if (!p) return { error: 'not_found' };
  // 结余：confirmed 单 total 累加 - settle 累加
  const agg = await first(db,
    `SELECT COALESCE(SUM(total),0) AS total, COALESCE(SUM(settle),0) AS settled FROM ${tOrd}
     WHERE owner=? AND ${idCol}=? AND status='confirmed'`, [owner, partyId]);
  let total = Number(agg?.total || 0), settled = Number(agg?.settled || 0);
  let retTotal = 0;
  if (isCus) {
    const ret = await first(db,
      `SELECT COALESCE(SUM(total),0) AS t FROM sales_returns WHERE owner=? AND customer_id=? AND status='confirmed'`,
      [owner, partyId]);
    retTotal = Number(ret?.t || 0);
    total = Math.max(0, total - retTotal);
  }
  // 单据明细（confirmed，含已收/已付与欠款）
  const orders = await all(db,
    `SELECT o.id, o.code, o.total, o.settle, o.created_at, o.note
     FROM ${tOrd} o WHERE o.owner=? AND o.${idCol}=? AND o.status='confirmed' ORDER BY o.id`,
    [owner, partyId]);
  const orderRows = orders.map(o => ({
    id: o.id, code: o.code, date: o.created_at, total: Number(o.total || 0),
    settle: Number(o.settle || 0), due: +(Number(o.total || 0) - Number(o.settle || 0)).toFixed(2), note: o.note || '',
  }));
  // 收/付款历史（未作废）
  const payRows = await all(db,
    `SELECT id, dir, amount, method, note, created_at FROM payments
     WHERE owner=? AND party_id=? AND voided=0 AND dir=? ORDER BY id`,
    [owner, partyId, isCus ? 'receive' : 'pay']);
  // 退货（客户为销售退货冲应收；供应商无进货退货冲销在此体现为应付减少，故单列不冲应付）
  let returns = [];
  if (isCus) {
    returns = await all(db,
      `SELECT r.id, r.code, r.total, r.created_at, r.reason FROM sales_returns r
       WHERE r.owner=? AND r.customer_id=? AND r.status='confirmed' ORDER BY r.id`,
      [owner, partyId]);
  }
  const due = Math.max(0, total - settled);
  return {
    owner_ws: null, // 不向外部暴露
    kind,
    party: { id: p.id, name: p.name || '', contact: p.contact || '', phone: p.phone || '',
             address: p.address || '', tier_name: p.tier_name || '' },
    total: +total.toFixed(2), settled: +settled.toFixed(2), return_total: +retTotal.toFixed(2),
    due: +due.toFixed(2), direction: isCus ? '应收' : '应付',
    order_count: orderRows.length, orders: orderRows, payments: payRows.map(r => ({ id: r.id, dir: r.dir,
      amount: Number(r.amount), method: r.method || '', note: r.note || '', date: r.created_at })), returns,
    generated_at: Date.now(),
  };
}

// 用 token 取某单位对账快照（公开：脱敏，不带 owner）。返回 statement 或 {error}
export async function getStatementByToken(db, token) {
  const tokenHash = await hashTokenHex(token);
  const s = await first(db, `SELECT * FROM statement_links WHERE token_hash=?`, [tokenHash]);
  if (!s) return { error: 'not_found' };
  if (s.revoked) return { error: 'revoked' };
  const st = await statementForParty(db, s.owner, s.party_kind, s.party_id);
  if (st.error) return st;
  return { ...st, generated_at: Date.now() };
}

// 出库方列出某单位的对账链接（内部用）
export async function listStatementLinks(db, owner, partyKind, partyId) {
  return all(db, `SELECT * FROM statement_links WHERE owner=? AND party_kind=? AND party_id=? ORDER BY id DESC`,
    [owner, partyKind, partyId]);
}
// 撤销对账链接
export async function revokeStatementLink(db, owner, linkId) {
  await run(db, `UPDATE statement_links SET revoked=1 WHERE id=? AND owner=?`, [linkId, owner]);
  return { ok: true };
}

// ================= 商品 CSV/批量导入（v2.1）=================
// v3.46 字段统一后的列顺序（见 web/index.html openBulkImport）：
//   rows: [{name, code, spec, category, unit, cost_price, sale_price, safety_stock, initQty, warehouseId}]
// 兼容旧列名：material_code / sku / barcode / model 任一均可作为「商品编码 / 规格」来源。
// 返回 { ok, created, items:[{name,id}], skipped:[{name,reason}] }
export async function createBulkProducts(db, owner, rows, catName2Id) {
  const created = [], skipped = [];
  if (!Array.isArray(rows)) return { ok: false, error: 'bad_rows', created, skipped };
  // catName2Id: 可选预建分类映射(名称->id)，缺省按需自建
  for (const r of rows) {
    const name = String(r.name || '').trim();
    if (!name) { skipped.push({ name: r.raw || '(空行)', reason: '缺少商品名称' }); continue; }
    // v3.46 统一：商品编码三合一 + 规格机型型号二合一
    const ncode = normProductCode(r);
    const nspec = normProductSpec(r) || { spec: '', model: '' };
    const sku = ncode.sku;
    // 去重：同 owner 下同商品编码（或同名）跳过
    if (sku) {
      const dup = await first(db, `SELECT id,name FROM products WHERE owner=? AND (sku=? OR material_code=?)`, [owner, sku, sku]);
      if (dup) { skipped.push({ name, reason: `商品编码已存在(${dup.name})` }); continue; }
    } else {
      const dup = await first(db, `SELECT id,name FROM products WHERE owner=? AND name=?`, [owner, name]);
      if (dup) { skipped.push({ name, reason: `同名商品已存在(${dup.name})` }); continue; }
    }
    // 分类：按名称取/建
    let catId = null;
    const catName = String(r.category || '').trim();
    if (catName) {
      if (catName2Id && catName2Id[catName]) catId = catName2Id[catName];
      else {
        const c = await first(db, `SELECT id FROM categories WHERE owner=? AND name=? COLLATE NOCASE`, [owner, catName]);
        if (c) catId = c.id;
        else catId = await createCategory(db, owner, catName, 0);
      }
    }
    const now = Date.now();
    const pid = lid(await run(db,
      `INSERT INTO products(owner,sku,name,category_id,spec,model,unit,cost_price,sale_price,image_key,barcode,material_code,safety_stock,retail_price,wholesale_price,min_sale_price,max_stock,created_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [owner, sku, name, catId, nspec.spec, nspec.model,
       String(r.unit || '').trim() || '个',
       +r.cost_price || 0, +r.sale_price || 0, null, ncode.barcode,
       ncode.material_code,
       +r.safety_stock || 0,
       +r.retail_price || 0, +r.wholesale_price || 0, +r.min_sale_price || 0, +r.max_stock || 0,
       now]));
    // 期初库存（可选）
    const iq = +r.initQty || 0;
    if (iq && r.warehouseId) {
      await run(db,
        `INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)
         ON CONFLICT(owner,product_id,warehouse_id) DO UPDATE SET qty = qty + ?`,
        [owner, pid, r.warehouseId, iq, iq]);
      await run(db,
        `INSERT INTO stock_logs(owner,product_id,warehouse_id,type,qty_change,ref_id,created_at)
         VALUES(?,?,?,?,?,0,?)`,
        [owner, pid, r.warehouseId, 'initial', iq, now]);
    }
    created.push({ name, id: pid });
  }
  await bumpRevision(db, owner);
  return { ok: true, created, skipped, created_count: created.length, skipped_count: skipped.length };
}


// ================= 3D货架 / 库位（v2.2）=================
const RACK_ROW = 4, RACK_COL = 6, RACK_LEVEL = 4, RACK_ZONE = 1; // 货架几何：区/排/列/层 规格
function rackCode(z, r, c, l) { return z + '-' + r + '-' + c + '-' + l; }

// 列出某仓(或全部)每个有库存货品的货位（未排布返回 rack=null）
export async function listRacks(db, owner, { warehouseId = null } = {}) {
  const where = ['p.owner = ?'];
  const params = [owner];
  if (warehouseId) { where.push('i.warehouse_id = ?'); params.push(+warehouseId); }
  const rows = await all(db, `
    SELECT i.warehouse_id, w.name AS warehouse_name,
           p.id AS product_id, p.name, p.sku, p.material_code, p.unit, p.cost_price,
           COALESCE(i.qty,0) AS qty,
           r.id AS rack_id, r.zone, r.row, r.col, r.level,
           r.label, r.capacity, r.status, r.note,
           CASE WHEN r.id IS NULL THEN NULL ELSE (r.zone||'-'||r.row||'-'||r.col||'-'||r.level) END AS _code_raw
    FROM inventory i
    JOIN products p ON p.id = i.product_id AND p.owner = ?
    JOIN warehouses w ON w.id = i.warehouse_id AND w.owner = ?
    LEFT JOIN racks r ON r.owner=? AND r.warehouse_id=i.warehouse_id AND r.product_id=i.product_id
    WHERE ${where.join(' AND ')} AND COALESCE(i.qty,0) <> 0
    ORDER BY w.id, r.zone, r.row, r.col, r.level, p.name`, [owner, owner, owner, ...params]);
  // 按账套规则统一格式化（唯一出口，保证 3D 货架 / 标签 / 导出 / 盘点 口径一致）
  const rule = await getRackRule(db, owner);
  for (const r of rows) {
    r.rack_code = r.rack_id ? formatRackCode(rule, r.zone, r.row, r.col, r.level) : null;
    r.status = r.status || 'normal';
    r.capacity = Number(r.capacity || 0);
  }
  return rows;
}

// 自动排布：为该仓(或全部)无货位的货品分配空位。owner 隔离。返回 { assigned, total }
export async function autoRack(db, owner, { warehouseId = null } = {}) {
  const base = 'SELECT i.warehouse_id, i.product_id, COALESCE(i.qty,0) AS qty FROM inventory i JOIN products p ON p.id=i.product_id AND p.owner=? WHERE COALESCE(i.qty,0)<>0 AND p.owner=? AND NOT EXISTS (SELECT 1 FROM racks r WHERE r.owner=? AND r.warehouse_id=i.warehouse_id AND r.product_id=i.product_id)';
  const whSql = ' AND i.warehouse_id=?';
  const unracked = await all(db,
    base + (warehouseId ? whSql : '') + ' ORDER BY i.warehouse_id, qty DESC, i.product_id',
    warehouseId ? [owner, owner, owner, +warehouseId] : [owner, owner, owner]);
  if (!unracked.length) return { assigned: 0, total: 0 };
  const whIds = [...new Set(unracked.map(r => r.warehouse_id))];
  const usedByWh = {};
  for (const wh of whIds) {
    const occ = await all(db, `SELECT zone,row,col,level FROM racks WHERE owner=? AND warehouse_id=?`, [owner, wh]);
    usedByWh[wh] = new Set(occ.map(o => rackCode(o.zone, o.row, o.col, o.level)));
  }
  const zones = [];
  for (let zi = 0; zi < RACK_ZONE; zi++) zones.push(String.fromCharCode(65 + zi));
  const ins = [];
  let assigned = 0;
  for (const it of unracked) {
    const used = usedByWh[it.warehouse_id];
    let placed = false;
    for (const z of zones) for (let l = 1; l <= RACK_LEVEL && !placed; l++)
      for (let r = 1; r <= RACK_ROW && !placed; r++)
        for (let c = 1; c <= RACK_COL && !placed; c++) {
          const code = rackCode(z, r, c, l);
          if (!used.has(code)) { used.add(code); ins.push([owner, it.warehouse_id, it.product_id, z, r, c, l]); placed = true; }
        }
    if (placed) assigned++;
  }
  for (const v of ins) await run(db,
    `INSERT INTO racks(owner,warehouse_id,product_id,zone,row,col,level) VALUES(?,?,?,?,?,?,?)`, v);
  await bumpRevision(db, owner);
  return { assigned, total: unracked.length };
}

// 手动设置/调整某仓某货品货位（upsert）
export async function setRack(db, owner, warehouseId, productId, { zone='A', row=1, col=1, level=1 }) {
  await run(db,
    `INSERT INTO racks(owner,warehouse_id,product_id,zone,row,col,level) VALUES(?,?,?,?,?,?,?)
     ON CONFLICT(owner,warehouse_id,product_id) DO UPDATE SET zone=excluded.zone,row=excluded.row,col=excluded.col,level=excluded.level`,
    [owner, +warehouseId, +productId, String(zone||'A').toUpperCase().slice(0,1), (+row)||1, (+col)||1, (+level)||1]);
  await bumpRevision(db, owner);
  return { ok: true };
}

// 清空某仓货位
export async function clearRacks(db, owner, warehouseId) {
  await run(db, `DELETE FROM racks WHERE owner=? AND warehouse_id=?`, [owner, +warehouseId]);
  await bumpRevision(db, owner);
  return { ok: true };
}

/* ================= 货位管理（v3.26）：列表 / 编辑 / 批量 / 导入 =================
 * 设计：racks 仍是「商品 × 仓库 → 格位」记录（一个商品在一个仓只有一个格位），
 * 本次补齐「可管理」能力——别名/容量/停用态/备注 + 批量编辑 + CSV 导入 + 编码规则。
 * 不引入独立货位实体，避免破坏 3D 货架 / 盘点 / 库存款导出等既有引用。
 */
/** 解析货位码 → {zone,row,col,level}；失败返回 null */
export function parseRackCode(rule, code) {
  const r = normRackRule(rule);
  let s = String(code || '').trim().toUpperCase();
  if (!s) return null;
  if (r.prefix && s.startsWith(r.prefix.toUpperCase())) {
    s = s.slice(r.prefix.length);
    if (r.sep && s.startsWith(r.sep)) s = s.slice(r.sep.length); // 前缀后的分隔符一并剥离
  }
  const sep = r.sep || '-';
  const parts = sep ? s.split(sep) : s.match(/^([A-Z])(\d+)/) ? [s.match(/^([A-Z])/)[1], ...s.slice(1).split('')] : [];
  if (parts.length !== 4) return null;
  const [z, a, b, c] = parts;
  if (!/^[A-Z]$/.test(z)) return null;
  const nums = [a, b, c].map(x => Number(x));
  if (nums.some(n => !Number.isFinite(n) || n < 1)) return null;
  return { zone: z, row: nums[0], col: nums[1], level: nums[2] };
}
/** 货位管理列表：含未排布货品（rack_id=null），供「批量排位」用 */
export async function rackView(db, owner, { warehouseId = null, q = '', status = '', only = '' } = {}) {
  const rule = await getRackRule(db, owner);
  const where = ['p.owner=?'];
  const ps = [owner];
  if (warehouseId) { where.push('i.warehouse_id=?'); ps.push(+warehouseId); }
  if (q) { where.push('(p.name LIKE ? OR p.sku LIKE ? OR p.material_code LIKE ? OR p.barcode LIKE ? OR p.spec LIKE ?)'); const l = `%${q}%`; ps.push(l, l, l, l, l); }
  const rows = await all(db, `
    SELECT i.warehouse_id, w.name AS warehouse_name,
           p.id AS product_id, p.name, p.sku, p.material_code, p.barcode, p.unit, p.model,
           COALESCE(i.qty,0) AS qty,
           r.id AS rack_id, r.zone, r.row, r.col, r.level,
           COALESCE(r.label,'') AS label, COALESCE(r.capacity,0) AS capacity,
           COALESCE(r.status,'normal') AS status, COALESCE(r.note,'') AS note
    FROM inventory i
    JOIN products p ON p.id=i.product_id AND p.owner=?
    JOIN warehouses w ON w.id=i.warehouse_id AND w.owner=?
    LEFT JOIN racks r ON r.owner=? AND r.warehouse_id=i.warehouse_id AND r.product_id=i.product_id
    WHERE ${where.join(' AND ')}
    ORDER BY i.warehouse_id, CASE WHEN r.id IS NULL THEN 1 ELSE 0 END, r.zone, r.row, r.col, r.level, p.name`,
    [owner, owner, owner, ...ps]);
  const out = [];
  for (const r of rows) {
    r.rack_code = r.rack_id ? formatRackCode(rule, r.zone, r.row, r.col, r.level) : null;
    r.status = r.status || 'normal';
    r.capacity = Number(r.capacity || 0);
    r.over_capacity = r.capacity > 0 && Number(r.qty) > r.capacity;
    if (status && r.status !== status) continue;
    if (only === 'placed' && !r.rack_id) continue;
    if (only === 'unplaced' && r.rack_id) continue;
    out.push(r);
  }
  return { rows: out, rule, rack_rule: rule };
}
/** 校验目标格位在该仓是否已被「其它商品」占用；返回占用者或 null */
async function rackSlotOwner(db, owner, warehouseId, zone, row, col, level, exceptId) {
  const r = await first(db, `
    SELECT r.id, p.name FROM racks r JOIN products p ON p.id=r.product_id
    WHERE r.owner=? AND r.warehouse_id=? AND r.zone=? AND r.row=? AND r.col=? AND r.level=? AND r.id<>?`,
    [owner, +warehouseId, String(zone).toUpperCase(), +row, +col, +level, +exceptId || 0]);
  return r || null;
}
/** 编辑单条货位（含冲突检测）。patch: {zone,row,col,level,label,capacity,status,note} */
export async function updateRack(db, owner, rackId, patch = {}) {
  const cur = await first(db, `SELECT r.*, p.name AS product_name FROM racks r JOIN products p ON p.id=r.product_id WHERE r.id=? AND r.owner=?`, [+rackId, owner]);
  if (!cur) return { error: 'not_found' };
  const zone = patch.zone !== undefined ? String(patch.zone).toUpperCase().slice(0, 2) : cur.zone;
  const row = patch.row !== undefined ? (+patch.row || 1) : cur.row;
  const col = patch.col !== undefined ? (+patch.col || 1) : cur.col;
  const level = patch.level !== undefined ? (+patch.level || 1) : cur.level;
  const moved = zone !== cur.zone || row !== cur.row || col !== cur.col || level !== cur.level;
  if (moved) {
    const owner2 = await rackSlotOwner(db, owner, cur.warehouse_id, zone, row, col, level, cur.id);
    if (owner2) return { error: 'slot_taken', taken_by: owner2.name, rack_id: owner2.id };
  }
  const label = patch.label !== undefined ? String(patch.label).slice(0, 40) : cur.label;
  const capacity = patch.capacity !== undefined ? Math.max(0, Number(patch.capacity) || 0) : cur.capacity;
  const status = patch.status !== undefined ? (patch.status === 'disabled' ? 'disabled' : 'normal') : cur.status;
  const note = patch.note !== undefined ? String(patch.note).slice(0, 200) : cur.note;
  await run(db,
    `UPDATE racks SET zone=?,row=?,col=?,level=?,label=?,capacity=?,status=?,note=? WHERE id=? AND owner=?`,
    [zone, row, col, level, label || null, capacity, status, note || null, +rackId, owner]);
  await bumpRevision(db, owner);
  return { ok: true, id: +rackId, rack_code: formatRackCode(await getRackRule(db, owner), zone, row, col, level) };
}
/** 批量编辑货位：ids 为空时作用于该仓/全部符合筛选的记录（由调用方决定） */
export async function batchUpdateRacks(db, owner, ids, patch = {}) {
  const list = (Array.isArray(ids) ? ids : []).map(Number).filter(Boolean);
  if (!list.length) return { error: 'empty' };
  const ph = list.map(() => '?').join(',');
  const rows = await all(db, `SELECT * FROM racks WHERE owner=? AND id IN (${ph})`, [owner, ...list]);
  if (!rows.length) return { error: 'not_found' };
  let n = 0; const skipped = [];
  // 若涉及移动格位，逐个校验冲突（避免批量把多品塞进同一格）
  const targetMoved = patch.zone !== undefined || patch.row !== undefined || patch.col !== undefined || patch.level !== undefined;
  const usedSlots = new Set();
  for (const cur of rows) {
    const zone = patch.zone !== undefined ? String(patch.zone).toUpperCase().slice(0, 2) : cur.zone;
    const row = patch.row !== undefined ? (+patch.row || 1) : cur.row;
    const col = patch.col !== undefined ? (+patch.col || 1) : cur.col;
    const level = patch.level !== undefined ? (+patch.level || 1) : cur.level;
    if (targetMoved) {
      const key = `${cur.warehouse_id}|${zone}|${row}|${col}|${level}`;
      if (usedSlots.has(key)) { skipped.push({ id: cur.id, reason: 'batch_conflict' }); continue; }
      const taken = await rackSlotOwner(db, owner, cur.warehouse_id, zone, row, col, level, cur.id);
      if (taken) { skipped.push({ id: cur.id, reason: 'slot_taken', taken_by: taken.name }); continue; }
      usedSlots.add(key);
    }
    const label = patch.label !== undefined ? String(patch.label).slice(0, 40) : cur.label;
    const capacity = patch.capacity !== undefined ? Math.max(0, Number(patch.capacity) || 0) : cur.capacity;
    const status = patch.status !== undefined ? (patch.status === 'disabled' ? 'disabled' : 'normal') : cur.status;
    const note = patch.note !== undefined ? String(patch.note).slice(0, 200) : cur.note;
    await run(db,
      `UPDATE racks SET zone=?,row=?,col=?,level=?,label=?,capacity=?,status=?,note=? WHERE id=? AND owner=?`,
      [zone, row, col, level, label || null, capacity, status, note || null, cur.id, owner]);
    n++;
  }
  await bumpRevision(db, owner);
  return { ok: true, updated: n, skipped };
}
/** 删除单条货位（仅解除排布，不动库存） */
export async function deleteRack(db, owner, rackId) {
  const r = await first(db, `SELECT id FROM racks WHERE id=? AND owner=?`, [+rackId, owner]);
  if (!r) return { error: 'not_found' };
  await run(db, `DELETE FROM racks WHERE id=? AND owner=?`, [+rackId, owner]);
  await bumpRevision(db, owner);
  return { ok: true };
}
export async function batchDeleteRacks(db, owner, ids) {
  const list = (Array.isArray(ids) ? ids : []).map(Number).filter(Boolean);
  if (!list.length) return { error: 'empty' };
  const ph = list.map(() => '?').join(',');
  await run(db, `DELETE FROM racks WHERE owner=? AND id IN (${ph})`, [owner, ...list]);
  await bumpRevision(db, owner);
  return { ok: true, deleted: list.length };
}
/** 货位概览统计 */
export async function rackStats(db, owner, { warehouseId = null } = {}) {
  const whCond = warehouseId ? ' AND warehouse_id=?' : '';
  const ps = warehouseId ? [owner, +warehouseId] : [owner];
  const tot = await first(db, `SELECT COUNT(*) c, COALESCE(SUM(CASE WHEN status='disabled' THEN 1 ELSE 0 END),0) dis FROM racks WHERE owner=?${whCond}`, ps);
  const cap = await first(db, `SELECT COALESCE(SUM(capacity),0) s FROM racks WHERE owner=?${whCond}`, ps);
  const unl = await first(db, `
    SELECT COUNT(*) c FROM inventory i JOIN products p ON p.id=i.product_id AND p.owner=?
    WHERE COALESCE(i.qty,0)<>0${warehouseId ? ' AND i.warehouse_id=?' : ''}
      AND NOT EXISTS (SELECT 1 FROM racks r WHERE r.owner=? AND r.warehouse_id=i.warehouse_id AND r.product_id=i.product_id)`,
    warehouseId ? [owner, +warehouseId, owner] : [owner, owner]);
  const grid = RACK_ZONE * RACK_ROW * RACK_COL * RACK_LEVEL;
  const placed = Number(tot && tot.c || 0);
  return {
    total: grid, placed, free: Math.max(0, grid - placed),
    disabled: Number(tot && tot.dis, 0) || 0,
    capacity_total: Number(cap && cap.s || 0),
    unplaced_products: Number(unl && unl.c || 0),
    usage: grid ? Math.round(placed / grid * 1000) / 10 : 0,
  };
}
/** 批量导入货位。rows: [{key, zone, row, col, level, label, capacity, note, warehouse_id?}]
 *  key 为商品匹配串（物料编码 / SKU / 条码 / 名称，按优先级匹配）。
 *  只更新已存在的 racks 记录（不新建商品、不改库存）；未排布的商品会新建排布记录。
 */
export async function importRacks(db, owner, rows, { warehouseId = null } = {}) {
  if (!Array.isArray(rows) || !rows.length) return { error: 'empty' };
  const rule = await getRackRule(db, owner);
  const prods = await all(db, `SELECT id, name, sku, material_code, barcode FROM products WHERE owner=?`, [owner]);
  const idx = new Map();
  for (const p of prods) {
    for (const k of [p.material_code, p.sku, p.barcode, p.name]) {
      const kk = String(k || '').trim().toUpperCase();
      if (kk && !idx.has(kk)) idx.set(kk, p);
    }
  }
  const results = { updated: 0, created: 0, errors: [] };
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const line = i + 1;
    let slot = null;
    if (r.rack_code) slot = parseRackCode(rule, r.rack_code);
    else if (r.zone && r.row && r.col && r.level) slot = { zone: String(r.zone).toUpperCase(), row: +r.row, col: +r.col, level: +r.level };
    if (!slot) { results.errors.push({ line, reason: 'bad_slot', raw: r.rack_code || '' }); continue; }
    const key = String(r.key || '').trim().toUpperCase();
    const p = idx.get(key);
    if (!p) { results.errors.push({ line, reason: 'product_not_found', key: r.key }); continue; }
    // 定位仓库：显式指定 > 该商品唯一有库存的仓 > 传入仓
    let wid = Number(r.warehouse_id || 0) || (warehouseId ? +warehouseId : 0);
    if (!wid) {
      const inv = await all(db, `SELECT warehouse_id FROM inventory WHERE owner=? AND product_id=? ORDER BY ABS(COALESCE(qty,0)) DESC`, [owner, p.id]);
      if (inv.length === 1) wid = inv[0].warehouse_id;
      else if (inv.length > 1) { results.errors.push({ line, reason: 'ambiguous_warehouse', key: r.key }); continue; }
      else { results.errors.push({ line, reason: 'no_inventory', key: r.key }); continue; }
    }
    const exist = await first(db, `SELECT id FROM racks WHERE owner=? AND warehouse_id=? AND product_id=?`, [owner, wid, p.id]);
    const taken = await rackSlotOwner(db, owner, wid, slot.zone, slot.row, slot.col, slot.level, exist ? exist.id : 0);
    if (taken) { results.errors.push({ line, reason: 'slot_taken', taken_by: taken.name }); continue; }
    const label = r.label ? String(r.label).slice(0, 40) : null;
    const capacity = Math.max(0, Number(r.capacity) || 0);
    const note = r.note ? String(r.note).slice(0, 200) : null;
    if (exist) {
      await run(db, `UPDATE racks SET zone=?,row=?,col=?,level=?,label=?,capacity=?,note=? WHERE id=? AND owner=?`,
        [slot.zone, slot.row, slot.col, slot.level, label, capacity, note, exist.id, owner]);
      results.updated++;
    } else {
      await run(db, `INSERT INTO racks(owner,warehouse_id,product_id,zone,row,col,level,label,capacity,status,note) VALUES(?,?,?,?,?,?,?,?,?, 'normal', ?)`,
        [owner, wid, p.id, slot.zone, slot.row, slot.col, slot.level, label, capacity, note]);
      results.created++;
    }
  }
  await bumpRevision(db, owner);
  return { ok: true, ...results };
}

// ========== v2.5 全模块数据导出中心（UTF-8 BOM CSV / Excel 兼容）==========
// 所有模块严格按 owner=wsid 隔离（鉴权在 index.js 统一 Bearer 验权，与 /api/* 一致）。
// 明细表(purchase_items/sales_items 等)无 owner 列，靠 JOIN 父单(owner) 过滤，与全站隔离范式一致。
// 返回 { filename, content, count }；content 不含 BOM，index.js 响应时统一加 \ufeff 保证 Excel 中文不乱码。
function csvCell(v){
  let s=(v===null||v===undefined)?'':String(v);
  if(/[",\n\r]/.test(s)) s='"'+s.replace(/"/g,'""')+'"';
  return s;
}
function toCsv(headers, rows){
  const lines=[headers.map(csvCell).join(',')];
  for(const r of rows||[]) lines.push(r.map(csvCell).join(','));
  return lines.join('\r\n');
}
const num2=n=>Number(n||0).toFixed(2);
const EX_STATUS_LBL={draft:'草稿',confirmed:'已确认',cancelled:'已作废'};
const EX_DT=t=>dtSql(`${t}.created_at`);

export async function exportModuleCsv(db, owner, type){
  let filename='', headers=[], rows=[];
  switch(type){
    // 商品
    case 'products': {
      const rs=await all(db,
        `SELECT p.id,p.sku,p.material_code,p.name,p.spec,p.model,p.unit,p.cost_price,p.sale_price,p.barcode,p.safety_stock,
                c.name AS category_name,
                (SELECT COALESCE(SUM(qty),0) FROM inventory WHERE product_id=p.id) AS total_qty,
                ${EX_DT('p')} AS created_at_str
         FROM products p LEFT JOIN categories c ON c.id=p.category_id
         WHERE p.owner=? ORDER BY p.id`,[owner]);
      filename='商品档案.csv';
      headers=['ID','商品编码','商品名称','规格/机型型号','分类','单位','进价(成本)','售价','扫码别名','安全库存','全库库存','创建时间'];
      rows=rs.map(r=>[r.id,r.sku||r.material_code||'',r.name,r.spec||r.model||'',r.category_name||'',r.unit||'个',num2(r.cost_price),num2(r.sale_price),r.barcode||'',Number(r.safety_stock||0),Number(r.total_qty||0),r.created_at_str||'']);
      break;
    }
    // 库存款（含仓库/货位）
    case 'inventory': {
      const rs=await all(db,
        `SELECT p.id AS product_id,p.sku,p.name AS product_name,p.unit,p.cost_price,p.sale_price,
                w.name AS warehouse_name,
                COALESCE(i.qty,0) AS qty,
                rk.zone AS rk_zone,rk.row AS rk_row,rk.col AS rk_col,rk.level AS rk_level
         FROM inventory i
         JOIN products p ON p.id=i.product_id
         JOIN warehouses w ON w.id=i.warehouse_id
         LEFT JOIN racks rk ON rk.owner=p.owner AND rk.warehouse_id=w.id AND rk.product_id=p.id
         WHERE p.owner=? AND w.owner=? ORDER BY w.id,p.id`,[owner,owner]);
      filename='库存款.csv';
      headers=['商品ID','商品编码','商品名称','单位','仓库','货位','当前数量','成本价','售价','库存货值(数量×成本)'];
      rows=rs.map(r=>[r.product_id,r.sku||'',r.product_name,r.unit||'个',r.warehouse_name||'',
        (r.rk_row==null?'':[String(r.rk_zone||'A'),r.rk_row,r.rk_col,r.rk_level].join('-')),
        Number(r.qty||0),num2(r.cost_price),num2(r.sale_price),num2(r.qty*r.cost_price)]);
      break;
    }
    // 采购单（含明细行）
    case 'purchases': {
      const rs=await all(db,
        `SELECT po.code,po.status,po.total,po.settle,po.note,
                ${EX_DT('po')} AS created_at_str,
                s.name AS supplier_name,w.name AS warehouse_name,
                p.name AS product_name,p.sku,p.unit,pi.qty,pi.price
         FROM purchase_orders po
         JOIN purchase_items pi ON pi.order_id=po.id
         LEFT JOIN suppliers s ON s.id=po.supplier_id
         LEFT JOIN warehouses w ON w.id=po.warehouse_id
         LEFT JOIN products p ON p.id=pi.product_id
         WHERE po.owner=? ORDER BY po.id DESC,pi.id`,[owner]);
      filename='采购单明细.csv';
      headers=['采购单号','日期','供应商','仓库','状态','商品名称','商品编码','单位','数量','单价','行小计','单总金额','已付金额','备注'];
      rows=rs.map(r=>[r.code,r.created_at_str||'',r.supplier_name||'',r.warehouse_name||'',EX_STATUS_LBL[r.status]||r.status,
        r.product_name||'',r.sku||'',r.unit||'个',Number(r.qty||0),num2(r.price),num2(r.qty*r.price),
        num2(r.total),num2(r.settle),r.note||'']);
      break;
    }
    // 销售单（含明细行与毛利）
    case 'sales': {
      const rs=await all(db,
        `SELECT so.code,so.status,so.total,so.profit,so.settle,so.pay_method,so.note,
                ${EX_DT('so')} AS created_at_str,
                c.name AS customer_name,w.name AS warehouse_name,
                p.name AS product_name,p.sku,p.unit,si.qty,si.price,si.cost
         FROM sales_orders so
         JOIN sales_items si ON si.order_id=so.id
         LEFT JOIN customers c ON c.id=so.customer_id
         LEFT JOIN warehouses w ON w.id=so.warehouse_id
         LEFT JOIN products p ON p.id=si.product_id
         WHERE so.owner=? ORDER BY so.id DESC,si.id`,[owner]);
      filename='销售单明细.csv';
      headers=['销售单号','日期','客户','仓库','状态','商品名称','商品编码','单位','数量','单价','单位成本','行小计','行毛利','单总金额','单毛利','已收金额','付款方式','备注'];
      rows=rs.map(r=>[r.code,r.created_at_str||'',r.customer_name||'',r.warehouse_name||'',EX_STATUS_LBL[r.status]||r.status,
        r.product_name||'',r.sku||'',r.unit||'个',Number(r.qty||0),num2(r.price),num2(r.cost),
        num2(r.qty*r.price),num2(r.qty*(r.price-r.cost)),
        num2(r.total),num2(r.profit),num2(r.settle),r.pay_method||'',r.note||'']);
      break;
    }
    // 客户
    case 'customers': {
      const rs=await all(db,
        `SELECT c.id,c.name,c.contact,c.phone,c.note,pt.name AS tier_name
         FROM customers c LEFT JOIN price_tiers pt ON pt.id=c.tier_id
         WHERE c.owner=? ORDER BY c.id`,[owner]);
      filename='客户.csv';
      headers=['ID','名称','联系人','电话','价格等级','备注'];
      rows=rs.map(r=>[r.id,r.name,r.contact||'',r.phone||'',r.tier_name||'',r.note||'']);
      break;
    }
    // 供应商
    case 'suppliers': {
      const rs=await all(db,`SELECT id,name,contact,phone,note FROM suppliers WHERE owner=? ORDER BY id`,[owner]);
      filename='供应商.csv';
      headers=['ID','名称','联系人','电话','备注'];
      rows=rs.map(r=>[r.id,r.name,r.contact||'',r.phone||'',r.note||'']);
      break;
    }
    // 收款/付款流水
    case 'payments': {
      const rs=await all(db,
        `SELECT p.id,p.dir,p.amount,p.method,p.note,p.voided,
                ${EX_DT('p')} AS created_at_str,
                COALESCE(pr.name,sup.name) AS party_name,
                COALESCE(so.code,po.code) AS ref_code
         FROM payments p
         LEFT JOIN customers pr ON pr.id=p.party_id AND p.order_kind='sale'
         LEFT JOIN suppliers sup ON sup.id=p.party_id AND p.order_kind='purchase'
         LEFT JOIN sales_orders so ON so.id=p.order_id AND p.order_kind='sale'
         LEFT JOIN purchase_orders po ON po.id=p.order_id AND p.order_kind='purchase'
         WHERE p.owner=? ORDER BY p.id DESC`,[owner]);
      filename='收付款流水.csv';
      headers=['ID','日期','类型','往来单位','关联单据','金额','支付方式','备注','状态'];
      rows=rs.map(r=>[r.id,r.created_at_str||'',r.dir==='receive'?'收款':'付款',r.party_name||'',r.ref_code||'',
        num2(r.amount),r.method||'',r.note||'',r.voided?'已作废':'有效']);
      break;
    }
    // 库存流水（审计台账）
    case 'stocklogs': {
      const rs=await all(db,
        `SELECT l.id,
                datetime(l.created_at/1000 + ${TZ_SHIFT_SEC},'unixepoch') AS created_at_str,
                p.name AS product_name,p.sku AS sku,w.name AS warehouse_name,
                l.type,l.qty_change,
                COALESCE(so.code,po.code,tr.code,st.code,sr.code,pr.code) AS ref_code
         FROM stock_logs l
         LEFT JOIN products p ON p.id=l.product_id
         LEFT JOIN warehouses w ON w.id=l.warehouse_id
         LEFT JOIN sales_orders so ON so.id=l.ref_id AND so.owner=l.owner AND l.type IN ('sale','sale_cancel')
         LEFT JOIN purchase_orders po ON po.id=l.ref_id AND po.owner=l.owner AND l.type IN ('purchase','purchase_cancel')
         LEFT JOIN transfers tr ON tr.id=l.ref_id AND tr.owner=l.owner AND l.type IN ('transfer_in','transfer_out')
         LEFT JOIN stock_takes st ON st.id=l.ref_id AND st.owner=l.owner AND l.type='stocktake'
         LEFT JOIN sales_returns sr ON sr.id=l.ref_id AND sr.owner=l.owner AND l.type='sale_return'
         LEFT JOIN purchase_returns pr ON pr.id=l.ref_id AND pr.owner=l.owner AND l.type='purchase_return'
         WHERE l.owner=? ORDER BY l.created_at DESC,l.id DESC`,[owner]);
      filename='库存流水.csv';
      headers=['ID','日期','商品名称','商品编码','仓库','类型','数量变动','关联单据号'];
      rows=rs.map(r=>[r.id,r.created_at_str||'',r.product_name||'',r.sku||'',r.warehouse_name||'',
        LOG_TYPE_LABEL[r.type]||r.type,Number(r.qty_change||0),r.ref_code||'']);
      break;
    }
    // 应收应付对账结余（客户应收 + 供应商应付 + 账龄分桶）
    case 'balances': {
      const recv=await agingReport(db, owner, 'receive');
      const pay=await agingReport(db, owner, 'pay');
      filename='应收应付对账结余.csv';
      headers=['类型','往来单位','电话','未结金额','30天内','31-60天','61-90天','90天以上'];
      for(const r of (recv.rows||[])) rows.push(['客户·应收',r.party_name||'',r.phone||'',num2(r.due_total),num2(r.b30),num2(r.b60),num2(r.b90),num2(r.b90p)]);
      for(const r of (pay.rows||[])) rows.push(['供应商·应付',r.party_name||'',r.phone||'',num2(r.due_total),num2(r.b30),num2(r.b60),num2(r.b90),num2(r.b90p)]);
      rows.push(['合计','','',num2((recv.total_due||0)+(pay.total_due||0)),'','','','']);
      break;
    }
    default: return { error:'bad_export_type' };
  }
  // v3.46：除 content（CSV 文本）外同时回传结构化 headers/rows，
  // 供「导出预览 / 表头自检」与测试断言复用同一份口径，避免表头在两处维护而漂移。
  return { filename, headers, rows, content: toCsv(headers,rows), count: rows.length };
}

// =====================================================================
// 工程机械行业扩展（v3.0）：机型 / 整机机号 / 售后工单 / 配件适配
// =====================================================================
const MACHINE_STATUS_LABEL = { instock:'在库', sold:'已售', warranty:'保修', retired:'报废' };
const SERVICE_STATUS_LABEL = { open:'待修', progress:'维修中', settle:'待结算', done:'已完工', cancelled:'已取消' };
const SERVICE_TYPE_LABEL   = { repair:'维修', maintain:'保养', warranty:'索赔', other:'其他' };

// ---------- 机型字典 ----------
export async function listMachineModels(db, owner, { q = '' } = {}) {
  let sql = `SELECT mm.*,
      (SELECT COUNT(*) FROM product_model_fit f WHERE f.owner=mm.owner AND f.model_id=mm.id) AS fit_count,
      (SELECT COUNT(*) FROM machines m WHERE m.owner=mm.owner AND m.model_id=mm.id) AS machine_count
    FROM machine_models mm WHERE mm.owner=?`;
  const params = [owner];
  if (q) { sql += ` AND (mm.name LIKE ? OR mm.brand LIKE ? OR mm.mtype LIKE ?)`; const like = `%${q}%`; params.push(like, like, like); }
  sql += ` ORDER BY mm.id`;
  return all(db, sql, params);
}
export async function createMachineModel(db, owner, data) {
  const dup = await first(db, `SELECT id FROM machine_models WHERE owner=? AND name=?`, [owner, data.name]);
  if (dup) return { error: 'dup' };
  const r = await run(db,
    `INSERT INTO machine_models(owner,name,brand,mtype,category_id,spec,note,created_at)
     VALUES(?,?,?,?,?,?,?,?)`,
    [owner, data.name, data.brand || '中联重科', data.mtype || '', data.category_id || null, data.spec || '', data.note || '', Date.now()]);
  await bumpRevision(db, owner);
  return { id: lid(r), ok: true };
}
export async function updateMachineModel(db, owner, id, data) {
  const fields = [], params = [];
  for (const k of ['name','brand','mtype','category_id','spec','note']) {
    if (k in data) { fields.push(`${k}=?`); params.push(data[k]); }
  }
  if (!fields.length) return { ok: true };
  if (data.name) {
    const dup = await first(db, `SELECT id FROM machine_models WHERE owner=? AND name=? AND id<>?`, [owner, data.name, id]);
    if (dup) return { error: 'dup' };
  }
  params.push(id, owner);
  await run(db, `UPDATE machine_models SET ${fields.join(',')} WHERE id=? AND owner=?`, params);
  await bumpRevision(db, owner);
  return { ok: true };
}
export async function deleteMachineModel(db, owner, id) {
  const inUse = await first(db, `SELECT 1 AS u FROM machines WHERE owner=? AND model_id=? LIMIT 1`, [owner, id]);
  if (inUse) return { error: 'has_machine' };
  const fitInUse = await first(db, `SELECT 1 AS u FROM product_model_fit WHERE owner=? AND model_id=? LIMIT 1`, [owner, id]);
  if (fitInUse) return { error: 'has_fit' };
  await run(db, `DELETE FROM machine_models WHERE id=? AND owner=?`, [id, owner]);
  await bumpRevision(db, owner);
  return { ok: true };
}

// ---------- 配件 - 机型 适配 ----------
// setProductModelFits(db, owner, productId, [{model_id, std_qty}]) —— 全量覆盖该商品的适配
export async function setProductModelFits(db, owner, productId, fits) {
  const owned = await first(db, `SELECT id FROM products WHERE id=? AND owner=?`, [productId, owner]);
  if (!owned) return { error: 'not_found' };
  await run(db, `DELETE FROM product_model_fit WHERE owner=? AND product_id=?`, [owner, productId]);
  const stmts = [];
  for (const f of fits || []) {
    if (!f || !f.model_id) continue;
    stmts.push(db.prepare(`INSERT INTO product_model_fit(owner,product_id,model_id,std_qty,created_at) VALUES(?,?,?,?,?)`)
      .bind(owner, productId, f.model_id, Number(f.std_qty || 1), Date.now()));
  }
  if (stmts.length) await db.batch(stmts);
  await bumpRevision(db, owner);
  return { ok: true };
}
export async function getProductModelFits(db, owner, productId) {
  return all(db,
    `SELECT f.id, f.product_id, f.model_id, f.std_qty, mm.name AS model_name, mm.mtype, mm.brand
     FROM product_model_fit f LEFT JOIN machine_models mm ON mm.id=f.model_id
     WHERE f.owner=? AND f.product_id=? ORDER BY mm.name`, [owner, productId]);
}
// 查某机型可用的全部配件（用于维修开单选件过滤）
export async function partsFitModel(db, owner, modelId) {
  return all(db,
    `SELECT p.id, p.name, p.sku, p.material_code, p.sale_price, p.cost_price, p.unit, f.std_qty,
            p.spec, p.model AS p_model
     FROM product_model_fit f JOIN products p ON p.id=f.product_id
     WHERE f.owner=? AND f.model_id=? ORDER BY p.name`, [owner, modelId]);
}
// 按机型维度批量覆盖适配配件集（以机型为中心规划可装件；fits=[{product_id,std_qty}])
export async function setModelFits(db, owner, modelId, fits) {
  const owned = await first(db, `SELECT id FROM machine_models WHERE id=? AND owner=?`, [modelId, owner]);
  if (!owned) return { error: 'not_found' };
  await run(db, `DELETE FROM product_model_fit WHERE owner=? AND model_id=?`, [owner, modelId]);
  const stmts = [];
  for (const f of fits || []) {
    if (!f || !f.product_id) continue;
    const p = await first(db, `SELECT id FROM products WHERE id=? AND owner=?`, [f.product_id, owner]);
    if (!p) continue;
    stmts.push(db.prepare(`INSERT INTO product_model_fit(owner,product_id,model_id,std_qty,created_at) VALUES(?,?,?,?,?)`)
      .bind(owner, f.product_id, modelId, Number(f.std_qty || 1), Date.now()));
  }
  if (stmts.length) await db.batch(stmts);
  await bumpRevision(db, owner);
  return { ok: true };
}

// ---------- OE 互换件（v3.4） ----------
// 语义：interchangeables 存有向边「alt_product_id 可互换替代 product_id」，维护时自动补对称行，
//       故互换关系天然对称，无向连通分量即为一组可互相替换的配件。
// 商品可售量口径：整机商品=该机型 instock 机器台数；普通配件=inventory 库存之和。
const INTERCHANGE_QTY = `CASE WHEN p.machine_model_id IS NOT NULL
  THEN (SELECT COUNT(*) FROM machines mm WHERE mm.owner=p.owner AND mm.model_id=p.machine_model_id AND mm.status='instock')
  ELSE (SELECT COALESCE(SUM(qty),0) FROM inventory i WHERE i.product_id=p.id) END`;

// 取某商品所属「互换组」内全部配件（含自身）。经有向边做无向 BFS 连通。
async function interchangeGroupIds(db, owner, seedId) {
  const inGroup = new Set([Number(seedId)]);
  const frontier = [Number(seedId)];
  while (frontier.length) {
    const cur = frontier.pop();
    const nbs = await all(db,
      `SELECT alt_product_id AS pid FROM interchangeables WHERE owner=? AND product_id=?
       UNION SELECT product_id AS pid FROM interchangeables WHERE owner=? AND alt_product_id=?`,
      [owner, cur, owner, cur]);
    for (const nb of nbs || []) {
      const pid = Number(nb.pid);
      if (!pid || inGroup.has(pid)) continue;
      inGroup.add(pid); frontier.push(pid);
    }
  }
  return [...inGroup];
}

// 互换组内一个配件相对给定「源商品」的角色封装：返回配件的可售量等
async function _fillInterchProduct(db, owner, pid, srcQtyExpr) {
  const row = await first(db,
    `SELECT p.id, p.name, p.sku, p.material_code, p.unit, p.sale_price, p.cost_price, p.spec, p.model,
            p.machine_model_id, ${srcQtyExpr} AS total_qty
     FROM products p WHERE p.owner=? AND p.id=?`, [owner, pid]);
  if (!row) return null;
  row.convertRatio = multiRatio(row);
  return row;
}

// 查某商品的互换件列表：返回 { item, alternates:[...]，不含自身 }。alternates 是组内其它所有件。
export async function listInterchangeables(db, owner, productId) {
  const self = await first(db, `SELECT id,name,sku,material_code FROM products WHERE id=? AND owner=?`, [productId, owner]);
  if (!self) return null;
  const gids = (await interchangeGroupIds(db, owner, productId)).filter(id => id !== Number(productId));
  const alternates = [];
  for (const gid of gids) {
    const p = await _fillInterchProduct(db, owner, gid, INTERCHANGE_QTY);
    if (p) alternates.push(p);
  }
  // 附带：主件已适配的机型（用于前端提示这些互换件能用在哪些同机型上）
  const models = await all(db,
    `SELECT mm.id, mm.name, mm.mtype FROM product_model_fit f JOIN machine_models mm ON mm.id=f.model_id
     WHERE f.owner=? AND f.product_id=? ORDER BY mm.name`, [owner, productId]);
  return { item: { ...self, machine_model_id: (await first(db,`SELECT machine_model_id FROM products WHERE id=?`, [productId]))?.machine_model_id || null }, alternates, models: models || [] };
}

// 建立互换：自动补对称行，保证双向。返回 { ok } 或 { error }。
export async function addInterchangeable(db, owner, productId, altProductId, note = '') {
  const a = Number(productId), b = Number(altProductId);
  if (!a || !b) return { error: 'bad_id' };
  if (a === b) return { error: 'self' };
  const pa = await first(db, `SELECT id FROM products WHERE id=? AND owner=?`, [a, owner]);
  const pb = await first(db, `SELECT id FROM products WHERE id=? AND owner=?`, [b, owner]);
  if (!pa || !pb) return { error: 'product_not_found' };
  const dup = await first(db, `SELECT id FROM interchangeables WHERE owner=? AND product_id=? AND alt_product_id=?`, [owner, a, b]);
  if (dup) return { error: 'dup' };
  const now = Date.now();
  const stmts = [
    db.prepare(`INSERT INTO interchangeables(owner,product_id,alt_product_id,note,created_at) VALUES(?,?,?,?,?)`).bind(owner, a, b, note || '', now),
    db.prepare(`INSERT INTO interchangeables(owner,product_id,alt_product_id,note,created_at) VALUES(?,?,?,?,?)`).bind(owner, b, a, note || '', now),
  ];
  await db.batch(stmts);
  await bumpRevision(db, owner);
  return { ok: true };
}
// 解除互换：对称删两行。
export async function removeInterchangeable(db, owner, productId, altProductId) {
  const a = Number(productId), b = Number(altProductId);
  await run(db, `DELETE FROM interchangeables WHERE owner=? AND product_id=? AND alt_product_id=?`, [owner, a, b]);
  await run(db, `DELETE FROM interchangeables WHERE owner=? AND product_id=? AND alt_product_id=?`, [owner, b, a]);
  await bumpRevision(db, owner);
  return { ok: true };
}
// 候选替代件推荐：账套内可建立互换的其它普通配件，优先列出与主件适配了相同机型的件。
// excludeSelfGroup=是否排除已在同一互换组内的件（默认 true）。
export async function interchangeCandidates(db, owner, productId, { q = '', limit = 30 } = {}) {
  const exclude = new Set(await interchangeGroupIds(db, owner, productId));
  const like = q ? `%${q}%` : null;
  const where = ['p.owner=?', 'p.id IS NOT ?'];
  const params = [owner, Number(productId)];
  if (like) { where.push('(p.name LIKE ? OR p.sku LIKE ? OR p.material_code LIKE ? OR p.barcode LIKE ? OR p.spec LIKE ?)'); params.push(like, like, like, like, like); }
  const pool = await all(db,
    `SELECT p.id, p.name, p.sku, p.material_code, p.unit, p.sale_price, p.machine_model_id, p.model,
            (SELECT COUNT(*) FROM product_model_fit f2 WHERE f2.product_id=p.id) AS own_fits,
            ${INTERCHANGE_QTY} AS total_qty
     FROM products p WHERE ${where.join(' AND ')} AND p.machine_model_id IS NULL
     ORDER BY p.id DESC LIMIT ?`, [...params, 500]);
  // 计算每候选与主件共享的机型数（用于排序：共享机型越多越靠前）
  const sharedModels = await all(db,
    `SELECT f.product_id AS pid, mm.id, mm.name FROM product_model_fit f
     JOIN machine_models mm ON mm.id=f.model_id
     JOIN product_model_fit f0 ON f0.model_id=mm.id AND f0.product_id=? AND f0.owner=?
     WHERE f.owner=? ORDER BY mm.name`, [productId, owner, owner]);
  const sharedMap = {};
  for (const sm of sharedModels || []) { (sharedMap[sm.pid] = sharedMap[sm.pid] || []).push({ id: sm.id, name: sm.name }); }
  const rows = [];
  for (const p of pool) {
    if (exclude.has(Number(p.id))) continue;
    rows.push({ ...p, convertRatio: multiRatio(p), shared_models: sharedMap[p.id] || [], shared_count: (sharedMap[p.id] || []).length });
  }
  rows.sort((x, y) => y.shared_count - x.shared_count || Number(y.total_qty || 0) - Number(x.total_qty || 0));
  return rows.slice(0, Math.max(1, Number(limit) || 30));
}
// 完整互换组（含自身，用于详情/开单替代盘），带各自可售量。
export async function listInterchangeableGroup(db, owner, productId) {
  const gids = await interchangeGroupIds(db, owner, productId);
  const out = [];
  for (const gid of gids) {
    const p = await _fillInterchProduct(db, owner, gid, INTERCHANGE_QTY);
    if (p) out.push(p);
  }
  return out;
}

// ---------- 整机档案 ----------
export async function listMachines(db, owner, { q = '', status = '', modelId = '', warehouseId = '', page = 1, pageSize = 20 } = {}) {
  let sql = `SELECT m.*, mm.name AS model_name, mm.mtype AS mmtype, c.name AS customer_name, w.name AS wh_name
    FROM machines m
    LEFT JOIN machine_models mm ON mm.id=m.model_id
    LEFT JOIN customers c ON c.id=m.customer_id
    LEFT JOIN warehouses w ON w.id=m.warehouse_id
    WHERE m.owner=?`;
  const params = [owner];
  if (q) { sql += ` AND (m.machine_no LIKE ? OR m.chassis_no LIKE ? OR m.engine_no LIKE ? OR mm.name LIKE ?)`; const like = `%${q}%`; params.push(like, like, like, like); }
  if (status) { sql += ` AND m.status=?`; params.push(status); }
  if (modelId) { sql += ` AND m.model_id=?`; params.push(Number(modelId)); }
  if (warehouseId) { sql += ` AND m.warehouse_id=?`; params.push(Number(warehouseId)); }
  const cntRow = await first(db, `SELECT COUNT(*) c FROM (${sql})`, params);
  sql += ` ORDER BY m.id DESC LIMIT ? OFFSET ?`;
  params.push(pageSize, (page - 1) * pageSize);
  const rows = await all(db, sql, params);
  return { rows, page, pageSize, total: cntRow ? cntRow.c : 0 };
}
export async function createMachine(db, owner, data) {
  // v3.85：machine_no 是 NOT NULL。缺参此前直接冒泡成 500（真 D1 / 本地都会炸），
  // 而客户端只看 HTTP status ⇒ 提前返回业务错误，路由已有 r.error → 400。
  if (!data.machine_no || !String(data.machine_no).trim()) return { error: 'machine_no_required' };
  // v3.28 账套引用校验：机型/客户/仓库须属本账套
  const badRef = await assertOwnedRefs(db, owner, [
    ['machine_models', data.model_id, '机型'],
    ['customers', data.customer_id, '客户'],
    ['warehouses', data.warehouse_id, '仓库'],
  ]);
  if (badRef) return badRef;
  const dup = await first(db, `SELECT id FROM machines WHERE owner=? AND machine_no=?`, [owner, data.machine_no]);
  if (dup) return { error: 'dup' };
  const r = await run(db,
    `INSERT INTO machines(owner,machine_no,chassis_no,engine_no,model_id,mtype,year,sale_date,customer_id,status,warehouse_id,note,created_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [owner, data.machine_no, data.chassis_no || '', data.engine_no || '', data.model_id || null,
     data.mtype || '', data.year || '', data.sale_date || '', data.customer_id || null,
     data.status || 'instock', data.warehouse_id || null, data.note || '', Date.now()]);
  await bumpRevision(db, owner);
  return { id: lid(r), ok: true };
}
export async function updateMachine(db, owner, id, data) {
  // v3.85：显式把必填机号改成空值会把 NOT NULL 列写成 NULL ⇒ 500，同 createMachine。
  if ('machine_no' in data && (!data.machine_no || !String(data.machine_no).trim())) return { error: 'machine_no_required' };
  if (data.machine_no) {
    const dup = await first(db, `SELECT id FROM machines WHERE owner=? AND machine_no=? AND id<>?`, [owner, data.machine_no, id]);
    if (dup) return { error: 'dup' };
  }
  const fields = [], params = [];
  for (const k of ['machine_no','chassis_no','engine_no','model_id','mtype','year','sale_date','customer_id','status','warehouse_id','note']) {
    if (k in data) { fields.push(`${k}=?`); params.push(data[k] === '' ? null : data[k]); }
  }
  if (!fields.length) return { ok: true };
  params.push(id, owner);
  await run(db, `UPDATE machines SET ${fields.join(',')} WHERE id=? AND owner=?`, params);
  await bumpRevision(db, owner);
  return { ok: true };
}
export async function deleteMachine(db, owner, id) {
  const svc = await first(db, `SELECT 1 AS u FROM service_orders WHERE owner=? AND machine_id=? LIMIT 1`, [owner, id]);
  if (svc) return { error: 'has_service' };
  await run(db, `DELETE FROM machines WHERE id=? AND owner=?`, [id, owner]);
  await bumpRevision(db, owner);
  return { ok: true };
}
// 整机服务历史（工单按机号聚合）
export async function machineServiceHistory(db, owner, machineId) {
  return all(db,
    `SELECT so.*, c.name AS customer_name
     FROM service_orders so LEFT JOIN customers c ON c.id=so.customer_id
     WHERE so.owner=? AND so.machine_id=? AND so.status!='cancelled'
     ORDER BY so.id DESC`, [owner, machineId]);
}

// ---------- 售后工单 ----------
export async function listServiceOrders(db, owner, { status = '', q = '', page = 1, pageSize = 20 } = {}) {
  let sql = `SELECT so.*, c.name AS customer_name, m.machine_no, m.chassis_no, mm.name AS model_name,
      w.name AS wh_name
    FROM service_orders so
    LEFT JOIN customers c ON c.id=so.customer_id
    LEFT JOIN machines m ON m.id=so.machine_id
    LEFT JOIN machine_models mm ON mm.id=m.model_id
    LEFT JOIN warehouses w ON w.id=so.warehouse_id
    WHERE so.owner=?`;
  const params = [owner];
  if (status) { sql += ` AND so.status=?`; params.push(status); }
  if (q) { sql += ` AND (so.code LIKE ? OR so.fault_desc LIKE ? OR so.tech LIKE ? OR m.machine_no LIKE ? OR c.name LIKE ?)`; const like = `%${q}%`; params.push(like, like, like, like, like); }
  const cntRow = await first(db, `SELECT COUNT(*) c FROM (${sql})`, params);
  sql += ` ORDER BY so.id DESC LIMIT ? OFFSET ?`;
  params.push(pageSize, (page - 1) * pageSize);
  const rows = await all(db, sql, params);
  return { rows, page, pageSize, total: cntRow ? cntRow.c : 0 };
}
export async function getServiceOrder(db, id, owner) {
  const o = await first(db,
    `SELECT so.*, c.name AS customer_name, m.machine_no, m.chassis_no, mm.name AS model_name, w.name AS wh_name
     FROM service_orders so
     LEFT JOIN customers c ON c.id=so.customer_id
     LEFT JOIN machines m ON m.id=so.machine_id
     LEFT JOIN machine_models mm ON mm.id=m.model_id
     LEFT JOIN warehouses w ON w.id=so.warehouse_id
     WHERE so.id=? AND so.owner=?`, [id, owner]);
  if (!o) return null;
  o.items = await all(db,
    `SELECT si.*, p.name AS product_name, p.sku, p.unit FROM service_items si LEFT JOIN products p ON p.id=si.product_id WHERE si.order_id=?`, [id]);
  return o;
}
export async function createServiceOrder(db, owner, data, items) {
  // v3.82：warehouse_id 是 NOT NULL 列，但 assertOwnedRefs 对 undefined 会直接跳过校验，
  // 缺字段时原样 INSERT → NOT NULL 约束异常冒泡成 500。这里先拦成可预期的业务错误。
  if (!data.warehouse_id) return { error: 'warehouse_required' };
  // v3.28 账套引用校验
  const badRef = await assertOwnedRefs(db, owner, [
    ['customers', data.customer_id, '客户'],
    ['machines', data.machine_id, '整机'],
    ['warehouses', data.warehouse_id, '仓库'],
    ['employees', data.tech_emp_id, '技师'],
    ['employees', data.receiver_emp_id, '接车人'],
  ]) || await assertItemRefs(db, owner, items, [['products', 'product_id', '配件']]);
  if (badRef) return badRef;
  const code = await nextCode(db, owner, 'service_orders', 'WO');
  const r = await run(db,
    `INSERT INTO service_orders(owner,code,customer_id,machine_id,stype,fault_desc,warehouse_id,parts_total,labor_fee,discount,total,status,tech,note,created_at,
      tech_emp_id,receiver_emp_id,receiver_name)
     VALUES(?,?,?,?,?,?,?,0,?,?,0,?,?,?,?,
      ?,?,?)`,
    [owner, code, data.customer_id || null, data.machine_id || null, data.stype || 'repair',
     data.fault_desc || '', data.warehouse_id, Number(data.labor_fee || 0), Number(data.discount || 0),
     data.status || 'open', data.tech || '', data.note || '', Date.now(),
     data.tech_emp_id ? +data.tech_emp_id : null, data.receiver_emp_id ? +data.receiver_emp_id : null,
     data.receiver_name || data.tech || '']);
  const oid = lid(r);
  // 领料明细（草稿阶段只记录，不扣库存；领料时才扣）
  for (const it of items || []) {
    const p = await first(db, `SELECT cost_price, sale_price FROM products WHERE id=? AND owner=?`, [it.product_id, owner]);
    const price = Number(it.price ?? (p ? p.sale_price : 0));
    const cost = Number(it.cost ?? (p ? p.cost_price : 0));
    await run(db, `INSERT INTO service_items(order_id,product_id,qty,price,cost,note) VALUES(?,?,?,?,?,?)`,
      [oid, it.product_id, it.qty, price, cost, it.note || '']);
  }
  await recomputeServiceOrder(db, oid);
  await bumpRevision(db, owner);
  return { id: oid, code, ok: true };
}
async function recomputeServiceOrder(db, oid) {
  const so = await first(db, `SELECT * FROM service_orders WHERE id=?`, [oid]);
  if (!so) return;
  // v3.21: 配件计价只按实际耗用 = (qty - returned_qty - transfer_qty)，退/转的部分已另走库存或销售单
  const items = await all(db, `SELECT qty, price, returned_qty, transfer_qty FROM service_items WHERE order_id=?`, [oid]);
  let parts = 0;
  for (const it of items) {
    const net = Number(it.qty || 0) - Number(it.returned_qty || 0) - Number(it.transfer_qty || 0);
    if (net > 0) parts += net * Number(it.price);
  }
  const total = parts + Number(so.labor_fee || 0) - Number(so.discount || 0);
  await run(db, `UPDATE service_orders SET parts_total=?, total=? WHERE id=?`, [+parts.toFixed(2), +total.toFixed(2), oid]);
}
export async function updateServiceOrder(db, owner, id, data, items) {
  const so = await first(db, `SELECT * FROM service_orders WHERE id=? AND owner=?`, [id, owner]);
  if (!so) return { error: 'not_found' };
  // 已领料出库的工单，明细不允许随意增删改（避免账目分裂），仅允许改描述性字段
  if (so.status !== 'open' && items) return { error: 'locked_items' };
  const fields = [], params = [];
  for (const k of ['customer_id','machine_id','stype','fault_desc','warehouse_id','labor_fee','discount','tech','note','status',
    'tech_emp_id','receiver_emp_id','receiver_name']) {
    if (k in data) {
      let v = data[k];
      if ((k === 'tech_emp_id' || k === 'receiver_emp_id') && (v === '' || v === null)) v = null;
      fields.push(`${k}=?`); params.push(v);
    }
  }
  if (fields.length) {
    params.push(id, owner);
    await run(db, `UPDATE service_orders SET ${fields.join(',')} WHERE id=? AND owner=?`, params);
  }
  if (so.status === 'open' && Array.isArray(items)) {
    await run(db, `DELETE FROM service_items WHERE order_id=?`, [id]);
    for (const it of items) {
      if (!it || !it.product_id) continue;
      const p = await first(db, `SELECT cost_price, sale_price FROM products WHERE id=? AND owner=?`, [it.product_id, owner]);
      const price = Number(it.price ?? (p ? p.sale_price : 0));
      const cost = Number(it.cost ?? (p ? p.cost_price : 0));
      await run(db, `INSERT INTO service_items(order_id,product_id,qty,price,cost,note) VALUES(?,?,?,?,?,?)`,
        [id, it.product_id, it.qty, price, cost, it.note || '']);
    }
  }
  await recomputeServiceOrder(db, id);
  await bumpRevision(db, owner);
  return { ok: true };
}

// 领料出库：扣库存 + 批次FEFO扣批 + 记录流水（与销售单出库同语义，防账目分裂）
async function issueServiceParts(db, owner, oid, warehouseId) {
  const items = await all(db, `SELECT * FROM service_items WHERE order_id=?`, [oid]);
  // v3.50：账套开启「允许负库存」后，工单领料同样不再拦截 ——
  //   维修现场最常见的场景就是「件先领走装机，仓管事后补录进货」，卡住反而逼人绕开系统。
  const neg = await negAllowed(db, owner, false);
  const stmts = [];
  for (const it of items) {
    const bp = await first(db, `SELECT track_batch FROM products WHERE id=? AND owner=?`, [it.product_id, owner]);
    if (bp && Number(bp.track_batch) === 1) {
      const av = await first(db,
        `SELECT COALESCE(SUM(qty),0) AS q FROM product_batches
         WHERE owner=? AND product_id=? AND warehouse_id=? AND qty>0 AND status=1
           AND (expire_at IS NULL OR expire_at='' OR expire_at >= date('now','+8 hours'))`,
        [owner, it.product_id, warehouseId]);
      const avail = Number(av?.q || 0);
      if (!neg && avail < Number(it.qty)) return { error: avail > 0 ? 'insufficient_expiring' : 'insufficient_expired', product_id: it.product_id };
    } else {
      const inv = await first(db, `SELECT qty FROM inventory WHERE owner=? AND product_id=? AND warehouse_id=?`, [owner, it.product_id, warehouseId]);
      if (!neg && (!inv || Number(inv.qty) < Number(it.qty))) return { error: 'insufficient', product_id: it.product_id };
    }
  }
  let partsCost = 0;
  const now = Date.now();
  for (const it of items) {
    // v3.50：缺行也要落成负数 —— 原来只 UPDATE，该仓没有此商品行时
    //   匹配 0 行、静默不动，变成「单据说扣了、账上没动」的账实不符。
    stmts.push(db.prepare(`INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)
      ON CONFLICT(owner,product_id,warehouse_id) DO UPDATE SET qty = qty - ?`)
      .bind(owner, it.product_id, warehouseId, -Number(it.qty), Number(it.qty)));
    stmts.push(db.prepare(`INSERT INTO stock_logs(owner,product_id,warehouse_id,type,qty_change,ref_id,created_at) VALUES(?,?,?,?,?,?,?)`)
      .bind(owner, it.product_id, warehouseId, 'service', -Number(it.qty), oid, now));
    // v3.21: 记录实际领出量 + 领料流水(供退库/转销对账)
    stmts.push(db.prepare(`UPDATE service_items SET issued_qty = ? WHERE id=?`).bind(it.qty, it.id));
    stmts.push(db.prepare(`INSERT INTO service_material_flows(owner,order_id,item_id,product_id,flow_type,qty,price,cost,ref_type,operator,note,created_at)
                VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(owner, oid, it.id, it.product_id, 'pick', it.qty, it.price, it.cost, 'service', '', '领料开工', now));
    partsCost += Number(it.qty) * Number(it.cost);
  }
  await db.batch(stmts);
  for (const it of items) {
    const bp = await first(db, `SELECT track_batch FROM products WHERE id=? AND owner=?`, [it.product_id, owner]);
    if (bp && Number(bp.track_batch) === 1) {
      await consumeBatchesFefo(db, owner, it.product_id, warehouseId, Number(it.qty), 'service', oid);
    }
  }
  return { ok: true, partsCost };
}
// 工单状态流转：open→progress(锁明细+扣料出库)→settle→done；取消分open直取/领料后回补
export async function confirmServiceOrder(db, owner, oid) {
  const so = await getServiceOrder(db, oid, owner);
  if (!so) return { error: 'not_found' };
  if (so.status === 'cancelled' || so.status === 'done') return { error: 'bad_status' };
  if (so.status === 'open') {
    if (!so.items || !so.items.length) return { error: 'no_items' };
    const iss = await issueServiceParts(db, owner, oid, so.warehouse_id);
    if (iss.error) return iss;
    await run(db, `UPDATE service_orders SET status='progress' WHERE id=?`, [oid]);
    await bumpRevision(db, owner);
    return { ok: true };
  }
  if (so.status === 'progress') {
    await run(db, `UPDATE service_orders SET status='settle' WHERE id=?`, [oid]);
  } else if (so.status === 'settle') {
    // 允许「先完工后收款」的既有语义；有技师则自动计提提成(账套比例)。严格「核销→提成→完工」闸门见 finishServiceOrder
    if (so.tech && !so.commission_done) {
      const cc = await calcServiceCommission(db, owner, oid);
      if (cc.error && cc.error !== 'tech_required') return cc;
    }
    await run(db, `UPDATE service_orders SET status='done' WHERE id=?`, [oid]);
  }
  await bumpRevision(db, owner);
  return { ok: true };
}
export async function cancelServiceOrder(db, owner, oid) {
  const so = await getServiceOrder(db, oid, owner);
  if (!so) return { error: 'not_found' };
  if (so.status === 'done' || so.status === 'cancelled') return { error: 'bad_status' };
  if (so.status === 'open') {
    await run(db, `UPDATE service_orders SET status='cancelled' WHERE id=?`, [oid]);
  } else {
    // v3.21: 取消时只回补「已领出且尚未退/转」的余量(退库/转销部分库存与账已各自闭环)
    const items = await all(db, `SELECT * FROM service_items WHERE order_id=?`, [oid]);
    const stmts = [];
    const now = Date.now();
    for (const it of items) {
      const issued = Number(it.issued_qty || 0), ret = Number(it.returned_qty || 0), tr = Number(it.transfer_qty || 0);
      const rest = +(issued - ret - tr).toFixed(4);
      if (rest > 0) {
        stmts.push(db.prepare(`UPDATE inventory SET qty = qty + ? WHERE owner=? AND product_id=? AND warehouse_id=?`)
          .bind(rest, owner, it.product_id, so.warehouse_id));
        stmts.push(db.prepare(`INSERT INTO stock_logs(owner,product_id,warehouse_id,type,qty_change,ref_id,created_at) VALUES(?,?,?,?,?,?,?)`)
          .bind(owner, it.product_id, so.warehouse_id, 'service_return', rest, oid, now));
        stmts.push(db.prepare(`INSERT INTO service_material_flows(owner,order_id,item_id,product_id,flow_type,qty,price,cost,ref_type,note,created_at)
                VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
          .bind(owner, oid, it.id, it.product_id, 'return', rest, it.price, it.cost, 'service_return', '工单取消回补', now));
      }
    }
    await db.batch(stmts);
    await run(db, `UPDATE service_orders SET status='cancelled' WHERE id=?`, [oid]);
  }
  await bumpRevision(db, owner);
  return { ok: true };
}

// ================= 服务工单全流程（v3.21） =================
// 工单领料 → 退库 / 转销 → 财务核销开票 → 工时/配件提成 → 工单完成
// 库存口径统一：
//   service_items.qty = 开单领料总数(整单开工时全量扣出，issued_qty=qty)
//   returned_qty  已退库(库存回补, 工单不再收这部分的钱)
//   transfer_qty  已转销(多余领料转成对客户销售单, 同样不再算工单配件费)
//   不变量 issued = returned + transfer + 工单实际耗用
//   parts_total 重算只按 (qty - returned_qty - transfer_qty) 计，避免双计。

// 单行已领出、尚未退/转的余量
async function svcItemAvail(db, owner, orderId, itemId) {
  const so = await first(db, `SELECT id,status,warehouse_id FROM service_orders WHERE id=? AND owner=?`, [orderId, owner]);
  if (!so) return { error: 'not_found' };
  if (so.status === 'open') return { error: 'not_issued', so };
  if (so.status === 'cancelled' || so.status === 'done') return { error: 'bad_status', so };
  const it = await first(db, `SELECT * FROM service_items WHERE id=? AND order_id=?`, [itemId, orderId]);
  if (!it) return { error: 'item_not_found' };
  const issued = Number(it.issued_qty || 0), ret = Number(it.returned_qty || 0), tr = Number(it.transfer_qty || 0);
  const avail = +(issued - ret - tr).toFixed(4);
  return { so, it, avail };
}

// ① 单行退库：把已领出未耗用配件退回仓库(回补库存)，工单该行扣减应计配件费
export async function serviceReturnItem(db, owner, orderId, itemId, qty, operator = '') {
  qty = Number(qty);
  const v = await svcItemAvail(db, owner, orderId, itemId);
  if (v.error) return v;
  if (!(qty > 0)) return { error: 'qty_required' };
  if (qty > v.avail + 1e-6) return { error: 'over_return', avail: v.avail };
  const it = v.it;
  await db.batch([
    db.prepare(`UPDATE inventory SET qty = qty + ? WHERE owner=? AND product_id=? AND warehouse_id=?`)
      .bind(qty, owner, it.product_id, v.so.warehouse_id),
    db.prepare(`INSERT INTO stock_logs(owner,product_id,warehouse_id,type,qty_change,ref_id,created_at) VALUES(?,?,?,?,?,?,?)`)
      .bind(owner, it.product_id, v.so.warehouse_id, 'service_return', Number(qty), orderId, Date.now()),
    db.prepare(`UPDATE service_items SET returned_qty = COALESCE(returned_qty,0) + ? WHERE id=? AND order_id=?`)
      .bind(qty, itemId, orderId),
    db.prepare(`INSERT INTO service_material_flows(owner,order_id,item_id,product_id,flow_type,qty,price,cost,ref_type,operator,note,created_at)
                VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(owner, orderId, itemId, it.product_id, 'return', qty, it.price, it.cost, 'service_return', operator, '退库', Date.now()),
  ]);
  await recomputeServiceOrder(db, orderId);
  await bumpRevision(db, owner);
  return { ok: true, qty };
}

// ② 转销：把多余领料一次性转成对客户的一张销售单(退料回仓→建销售草稿→确认扣销→回写)
// lines = [{item_id, qty}]，需同属一张工单；saleData 允许带 customer_id / note 等(缺省用工单客户)
export async function serviceTransferToSale(db, owner, orderId, lines, saleData = {}, operator = '') {
  if (!Array.isArray(lines) || !lines.length) return { error: 'lines_required' };
  const so = await first(db, `SELECT * FROM service_orders WHERE id=? AND owner=?`, [orderId, owner]);
  if (!so) return { error: 'not_found' };
  if (so.status === 'open') return { error: 'not_issued' };
  if (so.status === 'cancelled' || so.status === 'done') return { error: 'bad_status' };
  // 逐行校验余量并取商品价
  const rows = [];
  let totalAmt = 0;
  for (const l of lines) {
    if (!l || !l.item_id) continue;
    const qty = Number(l.qty);
    const v = await svcItemAvail(db, owner, orderId, l.item_id);
    if (v.error) return v;
    if (!(qty > 0)) return { error: 'qty_required' };
    if (qty > v.avail + 1e-6) return { error: 'over_transfer', avail: v.avail };
    const p = await first(db, `SELECT name,sku,sale_price,cost_price FROM products WHERE id=? AND owner=?`, [v.it.product_id, owner]);
    const salePrice = Number(p && p.sale_price ? p.sale_price : (v.it.price || 0));
    const cost = Number(p ? p.cost_price : 0);
    totalAmt += qty * salePrice;
    rows.push({ it: v.it, qty, salePrice, cost, name: p ? p.name : '' });
  }
  if (!rows.length) return { error: 'no_valid_lines' };
  // 建一张销售单(草稿) —— 领料人/机型沿用工单同维度，客户取 saleData 或工单客户
  const customerId = saleData.customer_id || so.customer_id || null;
  const saleItems = rows.map(r => ({ product_id: r.it.product_id, qty: r.qty, price: r.salePrice, cost: r.cost }));
  const saleId = await createSale(db, owner, {
    customer_id: customerId, warehouse_id: so.warehouse_id, note: saleData.note || `工单 ${so.code} 领料转销`, 
    receiver_emp_id: so.receiver_emp_id, receiver_name: so.receiver_name,
    maker_emp_id: so.tech_emp_id, maker_name: so.tech,
  }, saleItems);
  if (saleId && saleId.error) return saleId;
  // 确认销售扣销(此时库存因上一步已回补，能正常出库)；若扣销失败回滚销售草稿为取消
  const cf = await confirmSale(db, owner, saleId);
  if (cf && cf.error) {
    await run(db, `UPDATE sales_orders SET status='cancelled' WHERE id=? AND owner=?`, [saleId, owner]);
    return { error: 'sale_confirm_failed', detail: cf };
  }
  // 回补库存(视为先退库) + 更新行 transfer_qty + 写流水 + 关联 sale_id
  const stmts = [];
  const now = Date.now();
  for (const r of rows) {
    stmts.push(db.prepare(`UPDATE inventory SET qty = qty + ? WHERE owner=? AND product_id=? AND warehouse_id=?`)
      .bind(r.qty, owner, r.it.product_id, so.warehouse_id));
    stmts.push(db.prepare(`INSERT INTO stock_logs(owner,product_id,warehouse_id,type,qty_change,ref_id,created_at) VALUES(?,?,?,?,?,?,?)`)
      .bind(owner, r.it.product_id, so.warehouse_id, 'service_transfer_refund', Number(r.qty), orderId, now));
    stmts.push(db.prepare(`UPDATE service_items SET transfer_qty = COALESCE(transfer_qty,0) + ? WHERE id=?`)
      .bind(r.qty, r.it.id));
    stmts.push(db.prepare(`INSERT INTO service_material_flows(owner,order_id,item_id,product_id,flow_type,qty,price,cost,sale_id,ref_type,operator,note,created_at)
                VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(owner, orderId, r.it.id, r.it.product_id, 'transfer_sale', r.qty, r.salePrice, r.cost, saleId, 'service_transfer', operator, '转销', now));
  }
  await db.batch(stmts);
  await recomputeServiceOrder(db, orderId);
  await bumpRevision(db, owner);
  return { ok: true, sale_id: saleId, rows: rows.length, amount: totalAmt };
}

// ③ 发票台账 + 核销（v3.21 建台账 / v3.46 加核销）
/* ============================================================================
 * v3.46 发票核销模型
 * ----------------------------------------------------------------------------
 * invoices.status      = issued | void          ← 票据状态（是否作废）
 * invoices.settled_amt = Σ 有效核销流水金额      ← 核销进度（唯一真相源）
 * 派生状态 settleStatus(inv)：
 *   void       已作废
 *   unsettled  未核销（settled_amt = 0）
 *   partial    部分核销（0 < settled_amt < amount）
 *   settled    已核销（settled_amt ≥ amount − 1e-6）
 * 为什么不新增「核销状态列」：金额本身就是可核验的真相，派生即可，历史发票
 * 零回填就能正确显示「未核销」，也杜绝了「状态列与流水金额对不上」的双写漂移。
 * ========================================================================== */
// INV_EPS / MONEY_EPS 已定义于 eps.js（文件头 import 后统一 re-export），此处不再重复声明，
// 避免「后端两份常量、改一处漏一处」的老问题重演。
/** 由金额派生核销状态（纯函数，前后端同口径） */
export function settleStatusOf(inv) {
  if (!inv) return 'unsettled';
  if (String(inv.status) === 'void') return 'void';
  const amt = Number(inv.amount || 0);
  const st = Number(inv.settled_amt || 0);
  if (st <= INV_EPS) return 'unsettled';
  if (st + INV_EPS >= amt) return 'settled';
  return 'partial';
}
/** 到期日归一化为 YYYY-MM-DD；缺失/非法返回 ''（与 day.js validDay 同口径） */
function dueDay(v) {
  return validDay(v);
}
/**
 * 逾期天数（v3.60）：>0 表示已逾期。
 * 口径与 invoiceSummary.overdue 完全一致：非作废 + 尚有未核销余额 + 有到期日 + 到期日早于今天。
 * v3.61：第三参 todayInput 允许显式指定「今天」（客户端本地日期优先，见 day.js），
 *        未传则回落到站点时区当天 —— 修掉 UTC 运行时「北京 0:00–8:00 逾期少算 1 天」的缺陷。
 */
export function invoiceOverdueDays(inv, now = Date.now(), todayInput = '') {
  if (!inv || String(inv.status) === 'void') return 0;
  const remain = Number(inv.amount || 0) - Number(inv.settled_amt || 0);
  if (!(remain > INV_EPS)) return 0;
  const due = dueDay(inv.due_date);
  if (!due) return 0;
  const today = resolveToday(todayInput, now);
  if (due >= today) return 0;
  return Math.max(0, dayDiff(today, due));
}
/** 列表/详情统一装饰：补 remain / settle_status / overdue_days 三个派生字段，前端不再各算一遍 */
function decorateInvoice(inv, now = Date.now(), todayInput = '') {
  if (!inv) return inv;
  const amt = Number(inv.amount || 0);
  const st = Number(inv.settled_amt || 0);
  const status = settleStatusOf(inv);
  return { ...inv, settle_status: status, remain: status === 'void' ? 0 : Number(Math.max(0, amt - st).toFixed(2)),
    overdue_days: invoiceOverdueDays(inv, now, todayInput) };
}
export async function listInvoices(db, owner, { order_kind = '', order_id = 0, status = '', direction = '',
  settle = '', party_id = 0, q = '', from = 0, to = 0, limit = 500, offset = 0, overdue = '',
  today: todayInput = '', tz = SITE_TZ_OFFSET_MIN } = {}) {
  const nowTs = Date.now();
  // v3.61：逾期判定的「今天」单一入口 —— 客户端本地日期（today）优先，否则按站点时区推算，
  // 不再直接用 UTC 日期（Workers 运行时是 UTC，会让中国用户每天 0:00–8:00 少算 1 天逾期）。
  const todayStr = resolveToday(todayInput, nowTs, tz);
  let where = `owner=?`;
  const args = [owner];
  if (order_kind) { where += ` AND order_kind=?`; args.push(order_kind); }
  if (order_id) { where += ` AND order_id=?`; args.push(order_id); }
  if (status) { where += ` AND status=?`; args.push(status); }
  if (direction) { where += ` AND direction=?`; args.push(direction); }
  if (party_id) { where += ` AND party_id=?`; args.push(Number(party_id)); }
  if (q) { where += ` AND (code LIKE ? OR invoice_no LIKE ? OR customer_name LIKE ? OR order_code LIKE ?)`; const l = `%${q}%`; args.push(l, l, l, l); }
  if (from) { where += ` AND created_at >= ?`; args.push(Number(from)); }
  if (to) { where += ` AND created_at <= ?`; args.push(Number(to)); }
  // v3.58 修复：核销进度筛选此前放在 LIMIT 之后做内存过滤，账套发票数超过 limit 时
  // 变成「先按 id 倒序截断、再筛选」，未核销/部分/已核销列表会漏掉较早的命中行、条数也偏少。
  // 现与 settleStatusOf 同口径下推 SQL（含同一 INV_EPS 容差），LIMIT 才能正确作用于筛选结果。
  if (settle === 'void') {
    where += ` AND status='void'`;
  } else if (settle === 'unsettled') {
    where += ` AND status<>'void' AND COALESCE(settled_amt,0) <= ?`; args.push(INV_EPS);
  } else if (settle === 'partial') {
    where += ` AND status<>'void' AND COALESCE(settled_amt,0) > ? AND COALESCE(settled_amt,0) + ? < amount`;
    args.push(INV_EPS, INV_EPS);
  } else if (settle === 'settled') {
    where += ` AND status<>'void' AND COALESCE(settled_amt,0) + ? >= amount`; args.push(INV_EPS);
  } else if (settle) {
    where += ` AND 1=0`; // 未知筛选值：显式返回空集，避免静默退化为「全部」
  }
  // v3.60：逾期筛选下推 SQL（口径与 invoiceSummary.overdue / decorateInvoice 的 overdue_days 完全一致）：
  // 非作废 + 尚有未核销余额 + 有到期日 + 到期日早于今天。此前只有在看板里能看到逾期张数/金额，
  // 却无法把台账切到「只看逾期」去逐张催收，只能人工比对到期日。
  const wantOverdue = overdue === true || overdue === 1 || String(overdue) === '1'
    || String(overdue).toLowerCase() === 'true' || String(overdue).toLowerCase() === 'overdue';
  const today = todayStr;
  // v3.60 修正：SQL 侧原先只判「非空」，形如 '2024/01/01' 这类脏数据会被字典序当成逾期
  // （'2024/01/01' < '2026-09-29'），而 JS 侧 dueDay() 会因格式不合法返回 0，
  // 造成「列表筛选把脏数据算成逾期、行内 overdue_days 却是 0」的自相矛盾。
  // 抽成 SQL 片段与 dueDay 的 /^\d{4}-\d{2}-\d{2}$/ 严格对齐（含 TRIM）。
  const DUE_DAY = `substr(TRIM(due_date),1,10)`;
  const DUE_VALID = `TRIM(due_date) <> '' AND ${DUE_DAY} GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'`;
  const DUE_OVERDUE = `${DUE_VALID} AND ${DUE_DAY} < ?`;
  if (wantOverdue) {
    where += ` AND status<>'void' AND COALESCE(settled_amt,0) + ? < COALESCE(amount,0)`
      + ` AND ${DUE_OVERDUE}`;
    args.push(INV_EPS, today);
  }
  // v3.58 补齐：显式暴露「筛选命中总数 / 是否被 limit 截断」。
  // 此前只返回截断后的行数，前端把 800 条误当全量（看板与列表数字打架，用户无从判断还有多少）。
  // v3.59 收敛：① 看板 summary 改为「命中全量」口径（原先以返回行为分母，截断时金额/张数
  //   只覆盖最近 limit 张，与 hit_total 打架）；② COUNT(*) 与 summary 合并为一条聚合，
  //   少跑一趟 D1；③ 支持 offset，「加载更多」才能取回被截断的更早数据。
  const capped = Math.min(Number(limit) || 500, 2000);
  const off = Math.max(0, Math.trunc(Number(offset) || 0));
  const aggRow = await first(db, `SELECT
      COUNT(*) AS n,
      SUM(CASE WHEN status='void' THEN 0 ELSE COALESCE(amount,0) END) AS amount,
      SUM(COALESCE(settled_amt,0)) AS settled,
      SUM(CASE WHEN status='void' THEN 0 ELSE MAX(0, COALESCE(amount,0)-COALESCE(settled_amt,0)) END) AS remain,
      SUM(CASE WHEN status<>'void' AND COALESCE(settled_amt,0) <= ? THEN 1 ELSE 0 END) AS unsettled,
      SUM(CASE WHEN status<>'void' AND COALESCE(settled_amt,0) > ? AND COALESCE(settled_amt,0) + ? < COALESCE(amount,0) THEN 1 ELSE 0 END) AS partial,
      SUM(CASE WHEN status<>'void' AND COALESCE(settled_amt,0) + ? >= COALESCE(amount,0) THEN 1 ELSE 0 END) AS settled_cnt,
      SUM(CASE WHEN status='void' THEN 1 ELSE 0 END) AS void_cnt,
      SUM(CASE WHEN status<>'void' AND COALESCE(settled_amt,0) + ? < COALESCE(amount,0)
        AND ${DUE_OVERDUE} THEN 1 ELSE 0 END) AS overdue_cnt,
      SUM(CASE WHEN status<>'void' AND COALESCE(settled_amt,0) + ? < COALESCE(amount,0)
        AND ${DUE_OVERDUE}
        THEN MAX(0, COALESCE(amount,0)-COALESCE(settled_amt,0)) ELSE 0 END) AS overdue_amt
    FROM invoices WHERE ${where}`, [INV_EPS, INV_EPS, INV_EPS, INV_EPS, INV_EPS, today, INV_EPS, today, ...args]);
  // 注意：SQLite 的 ? 按「SQL 文本出现顺序」绑定，SELECT 列表里的 8 个 ?（4 个核销三态容差 +
  // 2 个逾期计数 + 2 个逾期金额）先于 WHERE，故这些参数必须排在 args 之前
  // （顺序写反会让筛选条件整体错位、聚合恒为 0）。
  const hitTotal = Number(aggRow?.n || 0);
  const rows = (await all(db, `SELECT * FROM invoices WHERE ${where} ORDER BY id DESC LIMIT ? OFFSET ?`, [...args, capped, off]))
    .map((r) => decorateInvoice(r, nowTs, todayStr));
  const money2 = (v) => Number(Number(v || 0).toFixed(2));
  // 看板口径：命中集全量（与 hit_total 同分母），前端不必二次拉取，也不会与「仅显示 M 张」打架
  const summary = {
    scope: 'hit_total',
    count: hitTotal,
    returned: rows.length,
    amount: money2(aggRow?.amount),
    settled: money2(aggRow?.settled),
    remain: money2(aggRow?.remain),
    unsettled: Number(aggRow?.unsettled || 0),
    partial: Number(aggRow?.partial || 0),
    settled_cnt: Number(aggRow?.settled_cnt || 0),
    void_cnt: Number(aggRow?.void_cnt || 0),
    overdue_cnt: Number(aggRow?.overdue_cnt || 0),
    overdue_amt: money2(aggRow?.overdue_amt),
  };
  const loaded = off + rows.length;
  return { rows, total: rows.length, hit_total: hitTotal, offset: off, loaded,
    remaining: Math.max(0, hitTotal - loaded), truncated: hitTotal > loaded, limit: capped,
    summary, inv_eps: INV_EPS, money_eps: MONEY_EPS,
    // v3.61：把本次判定用的「今天」原样带回，前端可据此显示口径、也可核对是否被客户端 today 覆盖
    today: todayStr, tz_offset: normOffset(tz) };
}
export async function getInvoice(db, owner, invId, { today: todayInput = '', tz = SITE_TZ_OFFSET_MIN } = {}) {
  const inv = await first(db, `SELECT * FROM invoices WHERE id=? AND owner=?`, [invId, owner]);
  if (!inv) return { error: 'not_found' };
  const settlements = await all(db,
    `SELECT * FROM invoice_settlements WHERE owner=? AND invoice_id=? ORDER BY id DESC`, [owner, invId]);
  // v3.61：详情行内逾期天数与列表/看板同口径（同一个 today 来源），避免「列表说逾期 3 天、详情说 2 天」
  const todayStr = resolveToday(todayInput, Date.now(), tz);
  return { invoice: decorateInvoice(inv, Date.now(), todayStr), settlements, inv_eps: INV_EPS, money_eps: MONEY_EPS, today: todayStr };
}
/**
 * 开票（v3.46 扩展）：单据开票（sale/service）+ 手工登记（order_kind='manual'）。
 * direction='out' 销项（我开给客户）/ 'in' 进项（供应商开给我）。
 */
export async function createInvoice(db, owner, { order_kind = 'service', order_id, party_id, customer_name,
  invoice_type = '普通发票', amount, parts_amt = 0, labor_amt = 0, note = '',
  direction = '', party_kind = '', invoice_no = '', invoice_date = null, due_date = null,
  tax_rate = 0, tax_amt = null, source = '', user_id = null, user_name = '' } = {}) {
  amount = Number(amount);
  if (!(amount > 0)) return { error: 'amount_required' };
  // 方向推导：采购单开票天然是进项（供应商开给我），未显式指定时按单据类型落位，
  // 避免「采购票被记成销项」把进销项税额与往来对账整体带偏。
  if (!direction) direction = order_kind === 'purchase' ? 'in' : 'out';
  direction = direction === 'in' ? 'in' : 'out';
  const pk = party_kind || (direction === 'in' ? 'supplier' : 'customer');
  const rate = Math.max(0, Math.min(100, Number(tax_rate) || 0));
  // 税额：显式传入优先，否则按「价税合计 ÷ (1+税率) × 税率」反算（增值税常用口径）
  const tax = tax_amt === null || tax_amt === undefined || tax_amt === ''
    ? Number((rate > 0 ? amount * rate / (100 + rate) : 0).toFixed(2))
    : Number(tax_amt);
  const now = Date.now();

  // ---------- 手工登记发票（无关联单据）----------
  if (order_kind === 'manual' || !order_id) {
    let pname = customer_name || '';
    if (!pname && party_id) {
      const tb = pk === 'supplier' ? 'suppliers' : 'customers';
      const r = await first(db, `SELECT name FROM ${tb} WHERE id=? AND owner=?`, [party_id, owner]);
      if (r) pname = r.name;
    }
    const code = await nextCode(db, owner, 'invoices', 'INV');
    const ins = await run(db,
      `INSERT INTO invoices(owner,code,order_kind,order_id,order_code,party_id,customer_name,invoice_type,amount,parts_amt,labor_amt,status,note,created_at,
         direction,party_kind,invoice_no,invoice_date,due_date,tax_rate,tax_amt,settled_amt,settled_at,source,void_reason)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,NULL,?,?)`,
      [owner, code, 'manual', 0, '', party_id ? Number(party_id) : null, pname, invoice_type, amount,
       0, 0, 'issued', note || '', now, direction, pk, invoice_no || '', invoice_date || null,
       due_date || null, rate, tax, source || 'manual', '']);
    await bumpRevision(db, owner);
    return { ok: true, id: lid(ins), code, direction, amount };
  }

  // ---------- 单据开票：定位原单 + 已开票累计，不得超过可开余额 ----------
  if (order_kind === 'service') {
    const so = await first(db, `SELECT id,code,customer_id,total,settle,invoiced_amt,status FROM service_orders WHERE id=? AND owner=?`, [order_id, owner]);
    if (!so) return { error: 'not_found' };
    if (so.status === 'cancelled' || so.status === 'open') return { error: 'bad_status' };
    const remain = +((Number(so.settle || 0) - Number(so.invoiced_amt || 0)).toFixed(2));
    if (amount > remain + INV_EPS) return { error: 'over_invoice', max: Math.max(0, remain) };
    const party = so.customer_id || party_id || null;
    let custName = customer_name;
    if (!custName && party) { const c = await first(db, `SELECT name FROM customers WHERE id=? AND owner=?`, [party, owner]); if (c) custName = c.name; }
    const code = await nextCode(db, owner, 'invoices', 'INV');
    const ins = await run(db,
      `INSERT INTO invoices(owner,code,order_kind,order_id,order_code,party_id,customer_name,invoice_type,amount,parts_amt,labor_amt,status,note,created_at,
         direction,party_kind,invoice_no,invoice_date,due_date,tax_rate,tax_amt,settled_amt,settled_at,source,void_reason)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,NULL,?,?)`,
      [owner, code, 'service', order_id, so.code, party, custName || '', invoice_type, amount,
       Number(parts_amt || 0), Number(labor_amt || 0), 'issued', note || '', now, direction, pk,
       invoice_no || '', invoice_date || null, due_date || null, rate, tax, source || 'order', '']);
    await run(db, `UPDATE service_orders SET invoiced_amt = COALESCE(invoiced_amt,0) + ? WHERE id=? AND owner=?`, [amount, order_id, owner]);
    await bumpRevision(db, owner);
    return { ok: true, code, id: lid(ins), direction, amount };
  }
  // 销售 / 采购原单：两张表列名不对称（销售单只有 customer_id、采购单只有 supplier_id），
  // 必须分表取列，绝不能拼一条同时 SELECT customer_id,supplier_id 的语句（会 no such column）。
  const isPurchase = order_kind === 'purchase';
  const so = isPurchase
    ? await first(db, `SELECT id,code,supplier_id,total,status FROM purchase_orders WHERE id=? AND owner=?`, [order_id, owner])
    : await first(db, `SELECT id,code,customer_id,total,status FROM sales_orders WHERE id=? AND owner=?`, [order_id, owner]);
  if (!so) return { error: 'not_found' };
  if (so.status !== 'confirmed') return { error: 'bad_status' };
  const party = (isPurchase ? so.supplier_id : so.customer_id) || party_id || null;
  let custName = customer_name;
  if (!custName && party) {
    const ptb = isPurchase ? 'suppliers' : 'customers';
    const c = await first(db, `SELECT name FROM ${ptb} WHERE id=? AND owner=?`, [party, owner]);
    if (c) custName = c.name;
  }
  const code = await nextCode(db, owner, 'invoices', 'INV');
  const ins = await run(db,
    `INSERT INTO invoices(owner,code,order_kind,order_id,order_code,party_id,customer_name,invoice_type,amount,parts_amt,labor_amt,status,note,created_at,
       direction,party_kind,invoice_no,invoice_date,due_date,tax_rate,tax_amt,settled_amt,settled_at,source,void_reason)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,NULL,?,?)`,
    [owner, code, isPurchase ? 'purchase' : 'sale', order_id, so.code, party, custName || '', invoice_type, amount,
     Number(parts_amt || 0), Number(labor_amt || 0), 'issued', note || '', now, direction, pk,
     invoice_no || '', invoice_date || null, due_date || null, rate, tax, source || 'order', '']);
  await bumpRevision(db, owner);
  return { ok: true, code, id: lid(ins), direction, amount };
}
/**
 * 核销发票（写一条核销流水 + 累加票面已核销额）。
 * 幂等边界：只挡「超过未核销余额」；部分核销允许多次，直到结清。
 */
export async function settleInvoice(db, owner, invId, { amount, method = '银行转账', kind = '', ref_kind = '',
  ref_id = null, ref_code = '', payment_id = null, note = '', user_id = null, user_name = '' } = {}) {
  const inv = await first(db, `SELECT * FROM invoices WHERE id=? AND owner=?`, [invId, owner]);
  if (!inv) return { error: 'not_found' };
  if (inv.status === 'void') return { error: 'already_void' };
  const amt = Number(amount);
  if (!(amt > 0)) return { error: 'amount_required' };
  const remain = Number(Math.max(0, Number(inv.amount || 0) - Number(inv.settled_amt || 0)).toFixed(2));
  if (amt > remain + INV_EPS) return { error: 'over_settle', max: remain };
  const k = kind || (inv.direction === 'in' ? 'payment' : 'receipt');
  const now = Date.now();
  // 若挂了收款/付款单，校验它属于本账套且方向与该票一致（销项配收款、进项配付款）
  if (payment_id) {
    const pay = await first(db, `SELECT id,dir,amount,voided FROM payments WHERE id=? AND owner=?`, [payment_id, owner]);
    if (!pay) return { error: 'payment_not_found' };
    if (Number(pay.voided) === 1) return { error: 'payment_voided' };
    const want = inv.direction === 'in' ? 'pay' : 'receive';
    if (pay.dir !== want) return { error: 'payment_dir_mismatch', need: want };
  }
  const newSettled = Number((Number(inv.settled_amt || 0) + amt).toFixed(2));
  const nowSettled = newSettled + INV_EPS >= Number(inv.amount || 0);
  await db.batch([
    db.prepare(`INSERT INTO invoice_settlements(owner,invoice_id,kind,ref_kind,ref_id,ref_code,payment_id,amount,method,note,operator_user_id,operator_name,voided,created_at)
                VALUES(?,?,?,?,?,?,?,?,?,?,?,?,0,?)`)
      .bind(owner, invId, k, ref_kind || '', ref_id ? Number(ref_id) : null, ref_code || '',
        payment_id ? Number(payment_id) : null, amt, method || '银行转账', note || '', user_id || null, user_name || '', now),
    db.prepare(`UPDATE invoices SET settled_amt=?, settled_at=? WHERE id=? AND owner=?`)
      .bind(newSettled, nowSettled ? (inv.settled_at || now) : inv.settled_at, invId, owner),
  ]);
  await bumpRevision(db, owner);
  return { ok: true, settled_amt: newSettled, remain: Number(Math.max(0, Number(inv.amount || 0) - newSettled).toFixed(2)), status: nowSettled ? 'settled' : 'partial' };
}
/** 反核销：仅置 voided=1 留痕（不物理删除），并回滚票面已核销额 */
export async function voidInvoiceSettlement(db, owner, sid, reason = '') {
  const st = await first(db, `SELECT * FROM invoice_settlements WHERE id=? AND owner=?`, [sid, owner]);
  if (!st) return { error: 'not_found' };
  if (Number(st.voided) === 1) return { error: 'already_void' };
  const inv = await first(db, `SELECT * FROM invoices WHERE id=? AND owner=?`, [st.invoice_id, owner]);
  const amt = Number(st.amount || 0);
  const newSettled = Number(Math.max(0, Number((inv && inv.settled_amt) || 0) - amt).toFixed(2));
  const note = reason ? `${st.note || ''}［反核销：${reason}］` : st.note;
  await db.batch([
    db.prepare(`UPDATE invoice_settlements SET voided=1, voided_at=?, note=? WHERE id=? AND owner=?`)
      .bind(Date.now(), note || '', sid, owner),
    db.prepare(`UPDATE invoices SET settled_amt=?, settled_at=? WHERE id=? AND owner=?`)
      .bind(newSettled, newSettled <= INV_EPS ? null : (inv && inv.settled_at) || null, st.invoice_id, owner),
  ]);
  await bumpRevision(db, owner);
  return { ok: true, settled_amt: newSettled, status: newSettled <= INV_EPS ? 'unsettled' : 'partial' };
}
/** 作废发票：只要有有效核销就不允许作废（先反核销），避免「已勾稽的票凭空消失」 */
export async function voidInvoice(db, owner, invId, reason = '') {
  const inv = await first(db, `SELECT * FROM invoices WHERE id=? AND owner=?`, [invId, owner]);
  if (!inv) return { error: 'not_found' };
  if (inv.status === 'void') return { error: 'already_void' };
  if (Number(inv.settled_amt || 0) > INV_EPS) return { error: 'has_settlement', settled_amt: Number(inv.settled_amt || 0) };
  const amt = Number(inv.amount || 0);
  const stmts = [
    db.prepare(`UPDATE invoices SET status='void', void_at=?, void_reason=? WHERE id=? AND owner=?`).bind(Date.now(), reason || '', invId, owner),
    // 回滚原单已开票累计(仅 service 单做 invoiced_amt 累计)
    (inv.order_kind === 'service'
      ? db.prepare(`UPDATE service_orders SET invoiced_amt = MAX(0, COALESCE(invoiced_amt,0) - ?) WHERE id=? AND owner=?`).bind(amt, inv.order_id, owner)
      : db.prepare(`SELECT 1`).bind()),
  ];
  await db.batch(stmts);
  await bumpRevision(db, owner);
  return { ok: true };
}
/** 可用于核销的收款/付款单池：方向匹配、未作废、且尚未被本票全额认领的建议额 */
export async function invoiceSettleCandidates(db, owner, invId, { today: todayInput = '', tz = SITE_TZ_OFFSET_MIN } = {}) {
  const inv = await first(db, `SELECT * FROM invoices WHERE id=? AND owner=?`, [invId, owner]);
  if (!inv) return { error: 'not_found' };
  const want = inv.direction === 'in' ? 'pay' : 'receive';
  // 已被认领的金额（跨发票统计，避免同一笔款重复核销）
  const used = await all(db,
    `SELECT payment_id, SUM(amount) AS used FROM invoice_settlements
      WHERE owner=? AND voided=0 AND payment_id IS NOT NULL GROUP BY payment_id`, [owner]);
  const usedMap = Object.fromEntries(used.map(r => [String(r.payment_id), Number(r.used || 0)]));
  const rows = await all(db,
    `SELECT p.id,p.dir,p.order_kind,p.order_id,p.party_id,p.amount,p.method,p.note,p.created_at,
            COALESCE(c.name,s.name,'') AS party_name, p.order_kind||'-'||COALESCE(p.order_id,0) AS ref_key
       FROM payments p
       LEFT JOIN customers c ON c.id=p.party_id
       LEFT JOIN suppliers s ON s.id=p.party_id
      WHERE p.owner=? AND p.dir=? AND COALESCE(p.voided,0)=0
      ORDER BY p.id DESC LIMIT 200`, [owner, want]);
  const remain = Number(Math.max(0, Number(inv.amount || 0) - Number(inv.settled_amt || 0)).toFixed(2));
  const list = rows.map(r => {
    const left = Number(Math.max(0, Number(r.amount || 0) - Number(usedMap[String(r.id)] || 0)).toFixed(2));
    return { ...r, claimed: Number(usedMap[String(r.id)] || 0), available: left };
  }).filter(r => r.available > INV_EPS);
  return { invoice: decorateInvoice(inv, Date.now(), resolveToday(todayInput, Date.now(), tz)), direction: inv.direction, want, remain, rows: list, inv_eps: INV_EPS, money_eps: MONEY_EPS };
}
/** 核销看板：销项/进项税额、未核销账龄（按到期日/账期）*/
export async function invoiceSummary(db, owner, { from = 0, to = 0, today: todayInput = '', tz = SITE_TZ_OFFSET_MIN } = {}) {
  const args = [owner];
  let w = `owner=?`;
  if (from) { w += ` AND created_at>=?`; args.push(Number(from)); }
  if (to) { w += ` AND created_at<=?`; args.push(Number(to)); }
  const now = Date.now();
  // v3.61：看板与台账共用同一个「今天」（客户端 today 优先 → 站点时区兜底），跨时区不再差 1 天
  const todayStr = resolveToday(todayInput, now, tz);
  const rows = (await all(db, `SELECT * FROM invoices WHERE ${w}`, args)).map(r => decorateInvoice(r, now, todayStr));
  const live = rows.filter(r => r.settle_status !== 'void');
  const agg = (rs) => ({
    count: rs.length,
    amount: Number(rs.reduce((s, r) => s + Number(r.amount || 0), 0).toFixed(2)),
    settled: Number(rs.reduce((s, r) => s + Number(r.settled_amt || 0), 0).toFixed(2)),
    remain: Number(rs.reduce((s, r) => s + Number(r.remain || 0), 0).toFixed(2)),
    tax: Number(rs.reduce((s, r) => s + Number(r.tax_amt || 0), 0).toFixed(2)),
  });
  // v3.60：逾期判定改用共享函数 invoiceOverdueDays（与列表页 overdue_days / 逾期筛选同口径：
  // 到期日「早于今天」才算逾期，当天到期不算），看板与台账不再各算一套。
  const overdue = live.filter(r => invoiceOverdueDays(r, now, todayStr) > 0);
  return {
    all: agg(rows), live: agg(live),
    out: agg(live.filter(r => r.direction !== 'in')),
    inp: agg(live.filter(r => r.direction === 'in')),
    unsettled: live.filter(r => r.settle_status === 'unsettled').length,
    partial: live.filter(r => r.settle_status === 'partial').length,
    settled_cnt: live.filter(r => r.settle_status === 'settled').length,
    void_cnt: rows.length - live.length,
    overdue: { count: overdue.length, amount: Number(overdue.reduce((s, r) => s + r.remain, 0).toFixed(2)),
      // v3.60：top 带上 overdue_days，前端看板「逾期 TOP」直接显示天数，无需再自行推算到期日
      top: overdue.sort((a, b) => b.remain - a.remain).slice(0, 8).map(r => ({ id: r.id, code: r.code, party: r.customer_name, remain: r.remain, due_date: r.due_date, overdue_days: invoiceOverdueDays(r, now, todayStr) })) },
    net_remain: Number((agg(live.filter(r => r.direction !== 'in')).remain - agg(live.filter(r => r.direction === 'in')).remain).toFixed(2)),
    inv_eps: INV_EPS,
    money_eps: MONEY_EPS,
    // v3.61：看板也回传本次判定用的「今天」与站点时区偏移，便于前端核对口径
    today: todayStr, tz_offset: normOffset(tz),
  };
}

// ④ 工时/配件提成：按账套可配比例(service_comm_rate: {labor_rate, parts_rate})算技师提成
export async function serviceCommissionSetting(db, owner) {
  const s = await getWorkspaceSetting(db, owner, 'service_comm_rate', null);
  if (s && typeof s === 'object' && s.labor_rate !== undefined) return s;
  return { labor_rate: 30, parts_rate: 10 };
}
export async function setServiceCommissionSetting(db, owner, { labor_rate = 30, parts_rate = 10 } = {}) {
  const cl = { labor_rate: Math.max(0, Math.min(100, Number(labor_rate) || 0)), parts_rate: Math.max(0, Math.min(100, Number(parts_rate) || 0)) };
  await setWorkspaceSetting(db, owner, 'service_comm_rate', cl);
  return { ok: true, ...cl };
}
export async function calcServiceCommission(db, owner, oid, { commit = true, rate } = {}) {
  const so = await getServiceOrder(db, oid, owner);
  if (!so) return { error: 'not_found' };
  if (!so.tech) return { error: 'tech_required' };
  if (so.status === 'cancelled') return { error: 'bad_status' };
  const r = rate || await serviceCommissionSetting(db, owner);
  // 工时基数 = labor_fee；配件毛利基数 = Σ (qty-returned-transfer)×(price-cost)（实际耗用部分）
  const items = so.items || [];
  let partsProfit = 0;
  for (const it of items) {
    const netQty = Number(it.qty || 0) - Number(it.returned_qty || 0) - Number(it.transfer_qty || 0);
    if (netQty > 0) partsProfit += netQty * (Number(it.price || 0) - Number(it.cost || 0));
  }
  const laborBase = Number(so.labor_fee || 0);
  const laborComm = +(laborBase * (Number(r.labor_rate) || 0) / 100).toFixed(2);
  const partsComm = +(partsProfit * (Number(r.parts_rate) || 0) / 100).toFixed(2);
  const total = +(laborComm + partsComm).toFixed(2);
  const techEmpId = so.tech_emp_id || null;
  if (commit) {
    // 重算覆盖式写入(幂等，仅一条)
    const ex = await first(db, `SELECT id FROM service_commissions WHERE order_id=?`, [oid]);
    if (ex) {
      await run(db, `UPDATE service_commissions SET tech=?,tech_emp_id=?,labor_base=?,labor_rate=?,labor_comm=?,
        parts_profit_base=?,parts_rate=?,parts_comm=?,total=?,status='calc' WHERE id=?`,
        [so.tech, techEmpId, laborBase, r.labor_rate, laborComm, +partsProfit.toFixed(2), r.parts_rate, partsComm, total, ex.id]);
      const id = ex.id;
      return { ok: true, id, ...toComObj(so, r, laborBase, laborComm, partsProfit, partsComm, total) };
    }
    const now = Date.now();
    const ir = await run(db, `INSERT INTO service_commissions(owner,order_id,tech,tech_emp_id,labor_base,labor_rate,labor_comm,
        parts_profit_base,parts_rate,parts_comm,total,status,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [owner, oid, so.tech, techEmpId, laborBase, r.labor_rate, laborComm, +partsProfit.toFixed(2), r.parts_rate, partsComm, total, 'calc', now]);
    await run(db, `UPDATE service_orders SET commission_done=1 WHERE id=?`, [oid]);
    await bumpRevision(db, owner);
    return { ok: true, id: lid(ir), ...toComObj(so, r, laborBase, laborComm, partsProfit, partsComm, total) };
  }
  return { ok: true, laborBase, laborComm, partsProfit: +partsProfit.toFixed(2), partsComm, total, rates: r };
}
function toComObj(so, r, laborBase, laborComm, partsProfit, partsComm, total) {
  return { tech: so.tech, labor_base: laborBase, labor_rate: r.labor_rate, labor_comm: laborComm,
    parts_profit_base: +partsProfit.toFixed(2), parts_rate: r.parts_rate, parts_comm: partsComm, total };
}
export async function listServiceCommissions(db, owner, { order_id = 0, tech_emp_id = 0, limit = 100 } = {}) {
  let sql = `SELECT sc.*, so.code AS order_code, so.total AS order_total, so.labor_fee, so.customer_id
    FROM service_commissions sc LEFT JOIN service_orders so ON so.id=sc.order_id
    WHERE sc.owner=?`;
  const args = [owner];
  if (order_id) { sql += ` AND sc.order_id=?`; args.push(order_id); }
  if (tech_emp_id) { sql += ` AND sc.tech_emp_id=?`; args.push(tech_emp_id); }
  sql += ` ORDER BY sc.id DESC LIMIT ?`; args.push(limit);
  return all(db, sql, args);
}
export async function payServiceCommission(db, owner, cid) {
  const c = await first(db, `SELECT * FROM service_commissions WHERE id=? AND owner=?`, [cid, owner]);
  if (!c) return { error: 'not_found' };
  if (c.status === 'paid') return { error: 'already_paid' };
  await run(db, `UPDATE service_commissions SET status='paid', settled_at=? WHERE id=?`, [Date.now(), cid]);
  await bumpRevision(db, owner);
  return { ok: true };
}

// ⑤ 工单完成(settle→done)：要求已算提成 + 全额收款后放行
export async function finishServiceOrder(db, owner, oid, { requireSettle = true } = {}) {
  const so = await getServiceOrder(db, oid, owner);
  if (!so) return { error: 'not_found' };
  if (so.status !== 'settle') return { error: 'bad_status', status: so.status };
  if (Number(so.total || 0) > Number(so.settle || 0) + 1e-6) {
    return { error: 'unsettled', due: +((Number(so.total || 0) - Number(so.settle || 0)).toFixed(2)) };
  }
  if (!so.tech) return { error: 'tech_required' };
  await run(db, `UPDATE service_orders SET status='done' WHERE id=?`, [oid]);
  await bumpRevision(db, owner);
  return { ok: true };
}

// ---------- 网点聚合报表（v3.5）----------
// 口径统一说明：
//  - 销售/采购毛利与金额仅统计 status='confirmed' 的单证。
//  - 库存成本 = inventory.qty × product.cost_price（基准单位口径，与 reportProfit 一致）。
//  - 毛利 = Σ qty×(price-cost)，按 sales_items JOIN sales_orders.warehouse_id 归网点。
//  - 收款/付款 = 单证已核销累计（sales_orders.settle=销售已收 / purchase_orders.settle=采购已付，v3.1 核销累加）。
function _wrep30d() { return Date.now() - 30 * 86400000; }

// 全部网点汇总卡片（一次 GROUP BY 批量，不逐仓循环）
export async function warehouseReportList(db, owner) {
  const t30 = _wrep30d();
  const [whs, inv, s30, sale, gross, purch, purch30, so, mach, sellSettle] = await Promise.all([
    // 网点（全部仓库，含普通仓与中心库/服务站）
    all(db, `SELECT id,name,kind,code,parent_id FROM warehouses WHERE owner=? ORDER BY (kind='hub') DESC, (kind='station') DESC, id ASC`, [owner]),
    // 各仓库存
    all(db, `SELECT i.warehouse_id AS wh, COUNT(DISTINCT i.product_id) AS kinds, COALESCE(SUM(i.qty),0) AS qty,
                    COALESCE(SUM(i.qty*p.cost_price),0) AS val
             FROM inventory i JOIN products p ON p.id=i.product_id WHERE i.owner=? GROUP BY i.warehouse_id`, [owner]),
    // 近30天销售
    all(db, `SELECT warehouse_id AS wh, COUNT(*) AS cnt, COALESCE(SUM(total),0) AS amt
             FROM sales_orders WHERE owner=? AND status='confirmed' AND created_at>=? GROUP BY warehouse_id`, [owner, t30]),
    // 累计销售（金额、单数）
    all(db, `SELECT warehouse_id AS wh, COUNT(*) AS cnt, COALESCE(SUM(total),0) AS amt
             FROM sales_orders WHERE owner=? AND status='confirmed' GROUP BY warehouse_id`, [owner]),
    // 累计销售毛利（按明细精确）
    all(db, `SELECT so.warehouse_id AS wh, COALESCE(SUM(si.qty*(si.price-si.cost)),0) AS gross
             FROM sales_items si JOIN sales_orders so ON so.id=si.order_id
             WHERE so.owner=? AND so.status='confirmed' GROUP BY so.warehouse_id`, [owner]),
    // 累计采购额
    all(db, `SELECT warehouse_id AS wh, COALESCE(SUM(total),0) AS amt
             FROM purchase_orders WHERE owner=? AND status='confirmed' GROUP BY warehouse_id`, [owner]),
    // 近30天采购
    all(db, `SELECT warehouse_id AS wh, COALESCE(SUM(total),0) AS amt
             FROM purchase_orders WHERE owner=? AND status='confirmed' AND created_at>=? GROUP BY warehouse_id`, [owner, t30]),
    // 工单（累计）：总数、配件额、工时额、进行中状态数、未结款
    all(db, `SELECT warehouse_id AS wh, COUNT(*) AS cnt,
                    COALESCE(SUM(CASE WHEN status NOT IN ('cancelled') THEN parts_total ELSE 0 END),0) AS parts,
                    COALESCE(SUM(CASE WHEN status NOT IN ('cancelled') THEN labor_fee ELSE 0 END),0) AS labor,
                    COALESCE(SUM(CASE WHEN status IN ('open','progress','settle') THEN 1 ELSE 0 END),0) AS active,
                    COALESCE(SUM(CASE WHEN status IN ('done','settle','progress') THEN total ELSE 0 END),0) AS svc_amt,
                    COALESCE(SUM(CASE WHEN status IN ('settle','done') THEN (total-settle) ELSE 0 END),0) AS svc_unpaid
             FROM service_orders WHERE owner=? GROUP BY warehouse_id`, [owner]),
    // 在库整机台数
    all(db, `SELECT warehouse_id AS wh, COUNT(*) AS cnt FROM machines WHERE owner=? AND status='instock' GROUP BY warehouse_id`, [owner]),
    // 销售累计已收（settle）与应结未收
    all(db, `SELECT warehouse_id AS wh, COALESCE(SUM(settle),0) AS paid, COALESCE(SUM(CASE WHEN settle<total THEN (total-settle) ELSE 0 END),0) AS recv_unpaid
             FROM sales_orders WHERE owner=? AND status='confirmed' GROUP BY warehouse_id`, [owner]),
  ]);

  const idx = (rows) => { const m = {}; for (const r of rows || []) m[Number(r.wh)] = r; return m; };
  const invM = idx(inv), s30M = idx(s30), saleM = idx(sale), grossM = idx(gross),
        purchM = idx(purch), purch30M = idx(purch30), soM = idx(so), machM = idx(mach), settleM = idx(sellSettle);

  const rows = (whs || []).map(w => {
    const id = Number(w.id);
    const i = invM[id] || {}, s30 = s30M[id] || {}, s = saleM[id] || {}, g = grossM[id] || {},
          pu = purchM[id] || {}, pu30 = purch30M[id] || {}, so = soM[id] || {}, m = machM[id] || {}, st = settleM[id] || {};
    return {
      id, name: w.name, kind: w.kind || 'plain', code: w.code || '', parent_id: w.parent_id,
      stock_kinds: Number(i.kinds || 0), stock_qty: Number(i.qty || 0), stock_value: Number(i.val || 0),
      sale_30d: Number(s30.amt || 0), sale_30d_cnt: Number(s30.cnt || 0),
      sale_total: Number(s.amt || 0), sale_cnt: Number(s.cnt || 0), gross: Number(g.gross || 0),
      purch_total: Number(pu.amt || 0), purch_30d: Number(pu30.amt || 0),
      svc_cnt: Number(so.cnt || 0), svc_active: Number(so.active || 0),
      svc_parts: Number(so.parts || 0), svc_labor: Number(so.labor || 0),
      svc_amt: Number(so.svc_amt || 0), svc_unpaid: Number(so.svc_unpaid || 0),
      machine_stock: Number(m.cnt || 0),
      sale_paid: Number(st.paid || 0), recv_unpaid: Number(st.recv_unpaid || 0),
    };
  });
  // 汇总行（全部网点合计，便于顶栏展示）
  const tot = { stock_kinds:0, stock_qty:0, stock_value:0, sale_total:0, sale_cnt:0, gross:0, purch_total:0, svc_amt:0, svc_unpaid:0, machine_stock:0 };
  for (const r of rows) { tot.stock_kinds+=r.stock_kinds; tot.stock_qty+=r.stock_qty; tot.stock_value+=r.stock_value; tot.sale_total+=r.sale_total; tot.sale_cnt+=r.sale_cnt; tot.gross+=r.gross; tot.purch_total+=r.purch_total; tot.svc_amt+=r.svc_amt; tot.svc_unpaid+=r.svc_unpaid; tot.machine_stock+=r.machine_stock; }
  return { rows, total: tot };
}

// 单网点下钻：近30天销售趋势 + 该仓库存结构(低库存件) + 调拨进出 + 最近销售
export async function warehouseReportDetail(db, owner, whId) {
  const w = await first(db, `SELECT id,name,kind,code,parent_id FROM warehouses WHERE id=? AND owner=?`, [whId, owner]);
  if (!w) return null;
  const t30 = _wrep30d();
  const [trend, lowstock, transferOut, transferIn, recentSales, topParts] = await Promise.all([
    all(db, `SELECT date(created_at/1000 + ${TZ_SHIFT_SEC},'unixepoch') AS day, COALESCE(SUM(total),0) AS amt, COUNT(*) AS cnt
             FROM sales_orders WHERE owner=? AND status='confirmed' AND warehouse_id=? AND created_at>=?
             GROUP BY day ORDER BY day`, [owner, whId, t30]),
    all(db, `SELECT p.id,p.name,p.sku,p.safety_stock,COALESCE(SUM(i.qty),0) AS qty
             FROM inventory i JOIN products p ON p.id=i.product_id
             WHERE i.owner=? AND i.warehouse_id=? AND p.machine_model_id IS NULL
             GROUP BY i.product_id HAVING qty<=p.safety_stock ORDER BY qty ASC LIMIT 20`, [owner, whId]),
    all(db, `SELECT t.code,t.note,t.created_at,(SELECT COUNT(*) FROM transfer_items ti WHERE ti.transfer_id=t.id) AS items
             FROM transfers t WHERE t.owner=? AND t.status='confirmed' AND t.from_wh=? ORDER BY t.id DESC LIMIT 10`, [owner, whId]),
    all(db, `SELECT t.code,t.note,t.created_at,(SELECT COUNT(*) FROM transfer_items ti WHERE ti.transfer_id=t.id) AS items
             FROM transfers t WHERE t.owner=? AND t.status='confirmed' AND t.to_wh=? ORDER BY t.id DESC LIMIT 10`, [owner, whId]),
    all(db, `SELECT so.code,so.total,so.created_at,c.name AS customer_name
             FROM sales_orders so LEFT JOIN customers c ON c.id=so.customer_id
             WHERE so.owner=? AND so.status='confirmed' AND so.warehouse_id=? ORDER BY so.id DESC LIMIT 10`, [owner, whId]),
    all(db, `SELECT p.name, SUM(si.qty) AS qty, SUM(si.qty*si.price) AS amt
             FROM sales_items si JOIN sales_orders so ON so.id=si.order_id JOIN products p ON p.id=si.product_id
             WHERE so.owner=? AND so.status='confirmed' AND so.warehouse_id=?
             GROUP BY p.id ORDER BY amt DESC LIMIT 8`, [owner, whId]),
  ]);
  return { warehouse: w, trend, lowstock, transferOut, transferIn, recentSales, topParts };
}

// ---------- 客户关系管理（CRM v4.0）----------
// 商机阶段字典（单一真源）：web/index.html 的 CRM_STAGE_DEF 必须与此处键值、顺序一致
// （test/node/crm_smoke.mjs 会校验两侧一致）。历史缺陷 P1-1：前端缺 proposal 阶段，
// 编辑弹窗下拉无匹配值时浏览器自动选中首项，仅改备注就把 stage 静默改写成 qualify。
export const CRM_OPP_STAGES = ['qualify', 'analyze', 'proposal', 'quote', 'negotiate', 'won', 'lost'];
const CRM_OPP_STAGE_SET = new Set(CRM_OPP_STAGES);
/** 商机阶段白名单校验：未知阶段一律拒绝落库 */
export function isCrmOppStage(v) { return CRM_OPP_STAGE_SET.has(String(v == null ? '' : v)); }
// 客户列表 + 经营聚合（用于 CRM 客户页）
export function crmCustomerList(db, owner, kw = '') {
  const like = kw ? ` AND (c.name LIKE ? OR c.contact LIKE ? OR c.phone LIKE ?)` : '';
  const args = kw ? [`%${kw}%`, `%${kw}%`, `%${kw}%`] : [];
  return all(db, `SELECT c.*, pt.name AS tier_name,
      (SELECT COALESCE(SUM(o.total),0) FROM sales_orders o WHERE o.customer_id=c.id AND o.status='confirmed') AS total_sales,
      (SELECT COUNT(*) FROM sales_orders o WHERE o.customer_id=c.id AND o.status='confirmed') AS sales_count,
      (SELECT o.created_at FROM sales_orders o WHERE o.customer_id=c.id AND o.status='confirmed' ORDER BY o.created_at DESC LIMIT 1) AS last_trade_at,
      (SELECT COUNT(*) FROM customer_activities a WHERE a.customer_id=c.id) AS activity_count,
      (SELECT COALESCE(SUM(o.total-o.settle),0) FROM sales_orders o WHERE o.customer_id=c.id AND o.status='confirmed') AS due_est
    FROM customers c LEFT JOIN price_tiers pt ON pt.id=c.tier_id
    WHERE c.owner=? AND c.deleted_at IS NULL${like} ORDER BY c.id DESC`, [owner, ...args]);
}
// 客户 360 详情：档案 + 应收余额 + 最近交易 + 跟进时间线 + 商机
export async function crmCustomerDetail(db, owner, id) {
  // 037 回收站：已软删客户不参与 360，避免列表删了抽屉还能打开
  const row = await first(db, `SELECT c.*, pt.name AS tier_name FROM customers c LEFT JOIN price_tiers pt ON pt.id=c.tier_id WHERE c.id=? AND c.owner=? AND c.deleted_at IS NULL`, [id, owner]);
  if (!row) return null;
  const bal = await partyBalance(db, owner, 'customer', id);
  const [activities, opps, recentSales] = await Promise.all([
    all(db, `SELECT a.*, u.name AS by_name FROM customer_activities a LEFT JOIN users u ON u.id=a.created_by WHERE a.owner=? AND a.customer_id=? ORDER BY a.id DESC LIMIT 50`, [owner, id]),
    all(db, `SELECT * FROM customer_opportunities WHERE owner=? AND customer_id=? ORDER BY id DESC`, [owner, id]),
    all(db, `SELECT id,code,total,settle,status,created_at FROM sales_orders WHERE owner=? AND customer_id=? AND status='confirmed' ORDER BY id DESC LIMIT 10`, [owner, id]),
  ]);
  return { ...row, balance: bal.error ? { due: 0, total: 0, settled: 0 } : bal, activities, opportunities: opps, recent_sales: recentSales };
}
// 客户 CRM 扩展字段更新（等级/信用额度/来源/行业/区域/销售归属/下次跟进）
export async function crmUpdateCustomer(db, owner, id, d) {
  await run(db, `UPDATE customers SET source=?, industry=?, region=?, level=?, credit_limit=?, sales_owner=?, next_follow_at=? WHERE id=? AND owner=?`,
    [d.source || '', d.industry || '', d.region || '', d.level || 'B', Number(d.credit_limit) || 0, d.sales_owner || '', d.next_follow_at ? +d.next_follow_at : null, id, owner]);
  await bumpRevision(db, owner);
}
// 跟进记录
export async function addCustomerActivity(db, owner, customerId, d) {
  const now = Date.now();
  const r = await run(db, `INSERT INTO customer_activities(owner,customer_id,kind,content,next_follow_at,created_by,created_at) VALUES(?,?,?,?,?,?,?)`,
    [owner, customerId, d.kind || 'other', d.content || '', d.next_follow_at ? +d.next_follow_at : null, d.created_by || 0, now]);
  await run(db, `UPDATE customers SET last_contact_at=?, next_follow_at=COALESCE(?, next_follow_at) WHERE id=? AND owner=?`,
    [now, d.next_follow_at ? +d.next_follow_at : null, customerId, owner]);
  await bumpRevision(db, owner);
  return { id: lid(r) };
}
export function listCustomerActivities(db, owner, customerId) {
  return all(db, `SELECT a.* FROM customer_activities a WHERE a.owner=? AND a.customer_id=? ORDER BY a.id DESC`, [owner, customerId]);
}
export async function deleteCustomerActivity(db, owner, id) {
  const r = await run(db, `DELETE FROM customer_activities WHERE id=? AND owner=?`, [id, owner]);
  await bumpRevision(db, owner);
  // P1-2：返回受影响行数，路由层 0 行必须返回 404，禁止「删了 0 行仍回 ok:true」的假成功
  return { changes: changesOf(r) };
}
// 线索
export function listLeads(db, owner) {
  return all(db, `SELECT * FROM customer_leads WHERE owner=? ORDER BY id DESC`, [owner]);
}
export async function createLead(db, owner, d) {
  const r = await run(db, `INSERT INTO customer_leads(owner,name,phone,source,note,status,created_at,created_by) VALUES(?,?,?,?,?,?,?,?)`,
    [owner, d.name, d.phone || '', d.source || '', d.note || '', d.status || 'new', Date.now(), d.created_by || 0]);
  await bumpRevision(db, owner);
  return { id: lid(r) };
}
export async function updateLead(db, owner, id, d) {
  await run(db, `UPDATE customer_leads SET name=?, phone=?, source=?, note=?, status=? WHERE id=? AND owner=?`,
    [d.name, d.phone || '', d.source || '', d.note || '', d.status || 'new', id, owner]);
  await bumpRevision(db, owner);
}
export async function deleteLead(db, owner, id) {
  await run(db, `DELETE FROM customer_leads WHERE id=? AND owner=?`, [id, owner]);
  await bumpRevision(db, owner);
}
// 线索转客户：先查重，再落客户并标记线索已转化
export async function convertLeadToCustomer(db, owner, id, d) {
  const l = await first(db, `SELECT * FROM customer_leads WHERE id=? AND owner=?`, [id, owner]);
  if (!l) return { error: 'not_found' };
  // P2-5：已转化线索再转，真实原因是状态已 converted（改线索名后查重也会命中原客户，
  // 旧实现一律报 duplicate_customer「已存在同名客户」，文案与成因不符且客户端无法分支）。
  if (String(l.status || '') === 'converted') return { error: 'lead_already_converted' };
  const dup = await first(db, `SELECT id FROM customers WHERE owner=? AND name=?`, [owner, l.name]);
  if (dup) return { error: 'duplicate_customer' };
  const r = await run(db, `INSERT INTO customers(owner,name,contact,phone,note,source) VALUES(?,?,?,?,?,?)`,
    [owner, l.name, d.contact || '', l.phone || '', l.note || '', l.source || '']);
  const cid = lid(r);
  await run(db, `UPDATE customer_leads SET status='converted' WHERE id=? AND owner=?`, [id, owner]);
  await bumpRevision(db, owner);
  return { id: cid };
}
// 商机（销售漏斗）
export function listOpportunities(db, owner) {
  return all(db, `SELECT o.*, c.name AS customer_name FROM customer_opportunities o LEFT JOIN customers c ON c.id=o.customer_id WHERE o.owner=? ORDER BY o.id DESC`, [owner]);
}
export async function createOpportunity(db, owner, d) {
  const stage = d.stage || 'qualify';
  if (!isCrmOppStage(stage)) return { error: 'invalid_stage' };
  const reqClosed = parseClosedAt(d.closed_at);
  if (Number.isNaN(reqClosed)) return { error: 'bad_closed_at' };
  const closedAt = (stage === 'won' || stage === 'lost') ? (reqClosed || Date.now()) : null;
  const r = await run(db, `INSERT INTO customer_opportunities(owner,customer_id,name,stage,amount,expect_close_at,win_rate,note,closed_at,created_at,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
    [owner, d.customer_id || null, d.name, stage, Number(d.amount) || 0, d.expect_close_at || '', Number(d.win_rate) || 0, d.note || '', closedAt, Date.now(), d.created_by || 0]);
  await bumpRevision(db, owner);
  return { id: lid(r) };
}
// 成交日解析：接受毫秒时间戳或 'YYYY-MM-DD'（前端 date 控件值）；非法返回 NaN
function parseClosedAt(v) {
  if (v === undefined || v === null || String(v).trim() === '') return null;
  const s = String(v).trim();
  if (/^\d+$/.test(s)) return Number(s);
  const t = Date.parse(s.length === 10 ? `${s}T00:00:00` : s);
  return Number.isFinite(t) ? t : NaN;
}

export async function updateOpportunity(db, owner, id, d) {
  const cur = await first(db, `SELECT stage, closed_at FROM customer_opportunities WHERE id=? AND owner=?`, [id, owner]);
  if (!cur) return { error: 'target_not_found' };
  // P1-1：未传 stage 视为「不改阶段」，沿用库中原值，绝不默认回落 qualify
  // P1-1b：白名单只校验「显式传入」的阶段。历史遗留的字典外阶段（如 legacy_stage_x）若不传 stage，
  // 必须原样保留 —— 否则回环校验原值又判非法，该商机改名/改备注/改金额都会被拒绝。
  const given = d.stage;
  const hasGiven = !(given === undefined || given === null || String(given) === '');
  const stage = hasGiven ? String(given) : (cur.stage || 'qualify');
  if (hasGiven && !isCrmOppStage(stage)) return { error: 'invalid_stage' };
  // 结案语义：显式传入的成交日优先，其次沿用已有成交日，最后取当前时间；
  // 回到未结案阶段则清空成交日，避免出现「已成交但仍在跟进」的自相矛盾数据。
  const isClosed = stage === 'won' || stage === 'lost';
  const reqClosed = parseClosedAt(d.closed_at);
  if (Number.isNaN(reqClosed)) return { error: 'bad_closed_at' };
  const closedAt = isClosed ? (reqClosed || cur.closed_at || Date.now()) : null;
  await run(db, `UPDATE customer_opportunities SET customer_id=?, name=?, stage=?, amount=?, expect_close_at=?, win_rate=?, note=?, closed_at=? WHERE id=? AND owner=?`,
    [d.customer_id || null, d.name, stage, Number(d.amount) || 0, d.expect_close_at || '', Number(d.win_rate) || 0, d.note || '', closedAt, id, owner]);
  await bumpRevision(db, owner);
  return { ok: true };
}
export async function deleteOpportunity(db, owner, id) {
  const r = await run(db, `DELETE FROM customer_opportunities WHERE id=? AND owner=?`, [id, owner]);
  await bumpRevision(db, owner);
  // 与跟进删除同口径：删 0 行不得回成功
  return { changes: changesOf(r) };
}
// CRM 首页概览：客户分层 / 应收 / 待跟进 / 线索 / 商机漏斗
export async function crmOverview(db, owner) {
  const now = Date.now();
  const weekEnd = now + 7 * 86400000;
  const cutoff = now - 30 * 86400000;
  const [cTot, cByLev, dueCus, overdueCus, followDue, followWeek, leadCnt, funnel] = await Promise.all([
    // 037 回收站：CRM 概览的客户数聚合全部排除已软删客户，与 crmCustomerList 口径一致
    first(db, `SELECT COUNT(*) AS n FROM customers WHERE owner=? AND deleted_at IS NULL`, [owner]),
    all(db, `SELECT COALESCE(level,'B') AS level, COUNT(*) AS n FROM customers WHERE owner=? AND deleted_at IS NULL GROUP BY level`, [owner]),
    first(db, `SELECT COUNT(*) AS n FROM customers c WHERE c.owner=? AND c.deleted_at IS NULL AND (SELECT COALESCE(SUM(o.total-o.settle),0) FROM sales_orders o WHERE o.customer_id=c.id AND o.status='confirmed')>0`, [owner]),
    first(db, `SELECT COUNT(*) AS n FROM customers c WHERE c.owner=? AND c.deleted_at IS NULL AND (SELECT COALESCE(SUM(o.total-o.settle),0) FROM sales_orders o WHERE o.customer_id=c.id AND o.status='confirmed')>0 AND (SELECT MAX(o.created_at) FROM sales_orders o WHERE o.customer_id=c.id AND o.status='confirmed' AND o.total>o.settle)<=?`, [owner, cutoff]),
    first(db, `SELECT COUNT(*) AS n FROM customers WHERE owner=? AND deleted_at IS NULL AND next_follow_at IS NOT NULL AND next_follow_at<?`, [owner, now]),
    first(db, `SELECT COUNT(*) AS n FROM customers WHERE owner=? AND deleted_at IS NULL AND next_follow_at IS NOT NULL AND next_follow_at<=?`, [owner, weekEnd]),
    first(db, `SELECT COUNT(*) AS n FROM customer_leads WHERE owner=? AND status IN ('new','contacting')`, [owner]),
    all(db, `SELECT stage, COUNT(*) AS cnt, COALESCE(SUM(amount),0) AS amount FROM customer_opportunities WHERE owner=? GROUP BY stage`, [owner]),
  ]);
  const byLevel = {}; (cByLev || []).forEach(r => { byLevel[r.level] = r.n; });
  const funnelMap = {}; (funnel || []).forEach(r => { funnelMap[r.stage] = { cnt: r.cnt, amount: r.amount }; });
  return {
    customers: { total: cTot?.n || 0, by_level: byLevel, receivable: dueCus?.n || 0, overdue: overdueCus?.n || 0 },
    followup: { due: followDue?.n || 0, week: followWeek?.n || 0 },
    leads: { active: leadCnt?.n || 0 },
    funnel: funnelMap,
  };
}

/* ================= 财务管理（资金流水 / 费用 / 经营损益 / 应收应付） ================= */
// 费用类别（市面进销存覆盖不全的通用开支，一并纳入口径）
export const EXPENSE_CATEGORIES = ['房租','员工工资','水电燃气','物流运费','营销推广','办公用品','维修保养','税费','其他'];

async function fillPartyNames(db, owner, rows) {
  const ids = [...new Set(rows.map(r => r.party_id).filter(Boolean))];
  if (!ids.length) return;
  const ph = ids.map(() => '?').join(',');
  const [sups, cus] = await Promise.all([
    all(db, `SELECT id,name FROM suppliers WHERE owner=? AND id IN (${ph})`, [owner, ...ids]),
    all(db, `SELECT id,name FROM customers WHERE owner=? AND id IN (${ph})`, [owner, ...ids]),
  ]);
  const map = new Map();
  sups.forEach(s => { map.set(Number(s.id), { name: s.name, kind: 'supplier' }); });
  cus.forEach(c => {
    const ex = map.get(Number(c.id));
    map.set(Number(c.id), ex ? ex : { name: c.name, kind: 'customer' });
  });
  for (const r of rows) {
    const m = map.get(Number(r.party_id));
    if (m) { r.party_name = m.name; if (!r.party_kind) r.party_kind = m.kind; }
  }
}

export async function addExpense(db, owner, d, uid) {
  const amount = +Math.max(0, Number(d.amount || 0)).toFixed(2);
  if (!amount || amount <= 0) return { error: 'amount_required' };
  const r = await run(db,
    `INSERT INTO expenses(owner,category,amount,method,party_id,order_kind,order_id,note,voided,created_by,created_at)
     VALUES(?,?,?,?,?,?,?,?,0,?,?)`,
    [owner, String(d.category || '其他'), amount, String(d.method || '现金'),
     d.party_id ? Number(d.party_id) : null, d.order_kind || null, d.order_id ? Number(d.order_id) : null,
     String(d.note || '').slice(0, 500), uid || null, Date.now()]);
  await bumpRevision(db, owner);
  return { id: lid(r) };
}

export async function updateExpense(db, owner, id, d) {
  const ex = await first(db, `SELECT id FROM expenses WHERE id=? AND owner=?`, [id, owner]);
  if (!ex) return { error: 'not_found' };
  const amount = +Math.max(0, Number(d.amount || 0)).toFixed(2);
  if (!amount) return { error: 'amount_required' };
  await run(db, `UPDATE expenses SET category=?, amount=?, method=?, party_id=?, note=? WHERE id=? AND owner=?`,
    [String(d.category || '其他'), amount, String(d.method || '现金'),
     d.party_id ? Number(d.party_id) : null, String(d.note || '').slice(0, 500), id, owner]);
  await bumpRevision(db, owner);
  return { ok: true };
}

export async function voidExpense(db, owner, id) {
  await run(db, `UPDATE expenses SET voided=1 WHERE id=? AND owner=?`, [id, owner]);
  await bumpRevision(db, owner);
  return { ok: true };
}

// 费用列表 + 汇总（口径：未作废）
export async function listExpenses(db, owner, f = {}) {
  const from = Number(f.from || 0), to = Number(f.to || Date.now());
  const conds = ['owner=?', 'created_at>=?', 'created_at<=?'];
  const params = [owner, from, to];
  if (f.category) { conds.push('category=?'); params.push(String(f.category)); }
  if (f.method) { conds.push('method=?'); params.push(String(f.method)); }
  if (f.q) { conds.push('note LIKE ? ESCAPE \'\\\''); params.push('%' + String(f.q).replace(/[%_\\]/g, m => '\\' + m) + '%'); }
  const where = conds.join(' AND ');
  const [rows, agg] = await Promise.all([
    all(db, `SELECT e.* FROM expenses e WHERE ${where} ORDER BY e.created_at DESC, e.id DESC`, params),
    first(db, `SELECT COALESCE(SUM(amount),0) v, COUNT(*) n FROM expenses WHERE ${where} AND voided=0`, params),
  ]);
  await fillPartyNames(db, owner, rows);
  return { rows, total: Number(agg?.v || 0), count: Number(agg?.n || 0) };
}

// 费用按类别汇总（占比/环比上月）
export async function expensesByCategory(db, owner, from = 0, to = Date.now()) {
  return all(db, `SELECT category, COALESCE(SUM(amount),0) AS amount, COUNT(*) AS cnt
    FROM expenses WHERE owner=? AND voided=0 AND created_at>=? AND created_at<=?
    GROUP BY category ORDER BY amount DESC`, [owner, from, to]);
}

// 资金流水台账：收款(客户) + 付款(供应商) + 费用，统一口径返回
export async function financeTransactions(db, owner, f = {}) {
  const from = Number(f.from || 0), to = Number(f.to || Date.now());
  const kind = f.kind || 'all';           // all | receive | pay | fee
  const method = f.method || '';
  const q = (f.q || '').trim();
  const like = q ? '%' + q.replace(/[%_\\]/g, m => '\\' + m) + '%' : '';
  const rows = [];
  if (kind !== 'fee') {
    const conds = ['p.owner=?', 'p.created_at>=?', 'p.created_at<=?'];
    const params = [owner, from, to];
    if (kind === 'receive') conds.push("p.dir='receive'");
    if (kind === 'pay') conds.push("p.dir='pay'");
    if (method) { conds.push('p.method=?'); params.push(method); }
    if (like) { conds.push('(p.note LIKE ? ESCAPE \'\\\' OR so.code LIKE ? ESCAPE \'\\\' OR po.code LIKE ? ESCAPE \'\\\')'); params.push(like, like, like); }
    const pRows = await all(db, `SELECT p.id, p.amount, p.method, p.party_id, p.order_kind, p.order_id, p.note, p.voided, p.created_at,
        p.dir AS kind, NULL AS category, COALESCE(so.code, po.code) AS order_no
      FROM payments p
      LEFT JOIN sales_orders so ON so.id=p.order_id AND so.owner=p.owner AND p.order_kind='sale'
      LEFT JOIN purchase_orders po ON po.id=p.order_id AND po.owner=p.owner AND p.order_kind='purchase'
      WHERE ${conds.join(' AND ')}`, params);
    pRows.forEach(r => { r.source = 'payment'; r.party_kind = r.kind === 'receive' ? 'customer' : 'supplier'; });
    rows.push(...pRows);
  }
  if (kind === 'all' || kind === 'fee') {
    const conds = ['e.owner=?', 'e.created_at>=?', 'e.created_at<=?'];
    const params = [owner, from, to];
    if (method) { conds.push('e.method=?'); params.push(method); }
    if (like) { conds.push('e.note LIKE ? ESCAPE \'\\\''); params.push(like); }
    const eRows = await all(db, `SELECT e.id, e.amount, e.method, e.party_id, e.order_kind, e.order_id, e.note, e.voided, e.created_at,
        'fee' AS kind, e.category, NULL AS order_no
      FROM expenses e WHERE ${conds.join(' AND ')}`, params);
    eRows.forEach(r => { r.source = 'expense'; r.party_kind = null; });
    rows.push(...eRows);
  }
  await fillPartyNames(db, owner, rows);
  rows.sort((a, b) => b.created_at - a.created_at || b.id - a.id);
  return rows;
}

// 财务概览：本月收支/费用、累计结余、应收应付、近30天现金流
export async function financeOverview(db, owner) {
  const now = Date.now(), D = 86400000;
  // v3.61：月初按站点时区（原 setDate(1)+setHours(0) 在 UTC 运行时下等于 UTC 月初，UTC+8 用户月报少算前 8 小时）
  const monthStart = monthStartTs(now, SITE_TZ_OFFSET_MIN);
  const cut30 = now - 30 * D;
  const [mIn, mOut, mFee, mInc, aIn, aOut, aFee, aInc, recv, pay, payByDay, incByDay, expByDay, overdue] = await Promise.all([
    first(db, `SELECT COALESCE(SUM(amount),0) v FROM payments WHERE owner=? AND dir='receive' AND voided=0 AND created_at>=?`, [owner, monthStart]),
    first(db, `SELECT COALESCE(SUM(amount),0) v FROM payments WHERE owner=? AND dir='pay' AND voided=0 AND created_at>=?`, [owner, monthStart]),
    first(db, `SELECT COALESCE(SUM(amount),0) v FROM expenses WHERE owner=? AND voided=0 AND created_at>=?`, [owner, monthStart]),
    // v3.70 日常收入登记并入收入口径
    first(db, `SELECT COALESCE(SUM(amount),0) v FROM incomes WHERE owner=? AND voided=0 AND created_at>=?`, [owner, monthStart]),
    first(db, `SELECT COALESCE(SUM(amount),0) v FROM payments WHERE owner=? AND dir='receive' AND voided=0`, [owner]),
    first(db, `SELECT COALESCE(SUM(amount),0) v FROM payments WHERE owner=? AND dir='pay' AND voided=0`, [owner]),
    first(db, `SELECT COALESCE(SUM(amount),0) v FROM expenses WHERE owner=? AND voided=0`, [owner]),
    first(db, `SELECT COALESCE(SUM(amount),0) v FROM incomes WHERE owner=? AND voided=0`, [owner]),
    agingReport(db, owner, 'receive'),
    agingReport(db, owner, 'pay'),
    all(db, `SELECT date(created_at/1000 + ${TZ_SHIFT_SEC},'unixepoch') AS day,
        COALESCE(SUM(CASE WHEN dir='receive' AND voided=0 THEN amount END),0) AS income,
        COALESCE(SUM(CASE WHEN dir='pay' AND voided=0 THEN amount END),0) AS expense
      FROM payments WHERE owner=? AND created_at>=? GROUP BY day ORDER BY day`, [owner, cut30]),
    all(db, `SELECT date(created_at/1000 + ${TZ_SHIFT_SEC},'unixepoch') AS day, COALESCE(SUM(amount),0) AS income
      FROM incomes WHERE owner=? AND voided=0 AND created_at>=? GROUP BY day ORDER BY day`, [owner, cut30]),
    all(db, `SELECT date(created_at/1000 + ${TZ_SHIFT_SEC},'unixepoch') AS day, COALESCE(SUM(amount),0) AS fee
      FROM expenses WHERE owner=? AND voided=0 AND created_at>=? GROUP BY day ORDER BY day`, [owner, cut30]),
  ]);
  const dayMap = new Map();
  payByDay.forEach(r => dayMap.set(r.day, { day: r.day, income: Number(r.income || 0), expense: Number(r.expense || 0), fee: 0 }));
  expByDay.forEach(r => { const d = dayMap.get(r.day) || { day: r.day, income: 0, expense: 0, fee: 0 }; d.fee = Number(r.fee || 0); dayMap.set(r.day, d); });
  incByDay.forEach(r => { const d = dayMap.get(r.day) || { day: r.day, income: 0, expense: 0, fee: 0 }; d.income = Number(d.income || 0) + Number(r.income || 0); dayMap.set(r.day, d); });
  const byDay = [...dayMap.values()].sort((a, b) => a.day < b.day ? -1 : 1);
  const ov = v => Number(v?.v || 0);
  const monthIncome = ov(mIn) + ov(mInc), monthExpense = ov(mOut), monthFee = ov(mFee);
  const cumIncome = ov(aIn) + ov(aInc), cumExpense = ov(aOut), cumFee = ov(aFee);
  const overdueTop = (recv.rows || []).filter(r => r.b90p > 0).slice(0, 6);
  return {
    month: { income: monthIncome, expense: monthExpense, fee: monthFee, net: +(monthIncome - monthExpense - monthFee).toFixed(2) },
    cum: { income: +cumIncome.toFixed(2), expense: +cumExpense.toFixed(2), fee: +cumFee.toFixed(2), net: +(+cumIncome - cumExpense - cumFee).toFixed(2) },
    receivable: { total_due: +recv.total_due.toFixed(2) },
    payable: { total_due: +pay.total_due.toFixed(2) },
    byDay,
    overdue_top: overdueTop,
  };
}

// 经营损益（利润表）：收入 - 成本 = 毛利，再扣期间费用 = 净利
export async function financePnl(db, owner, days = 30, from = 0, to = 0) {
  days = Math.min(Math.max(Number(days) || 30, 1), 3650);
  const t = Date.now();
  const f = Number(from || 0), t2 = Number(to || t);
  const fromTs = f > 0 ? f : (t - days * 86400000);
  const [pf, feeAgg, trend, feeByDay] = await Promise.all([
    reportProfit(db, owner, fromTs, t2),
    first(db, `SELECT COALESCE(SUM(amount),0) v FROM expenses WHERE owner=? AND voided=0 AND created_at>=? AND created_at<=?`, [owner, fromTs, t2]),
    reportProfitByDay(db, owner, fromTs, t2),
    all(db, `SELECT date(created_at/1000 + ${TZ_SHIFT_SEC},'unixepoch') AS day, COALESCE(SUM(amount),0) v FROM expenses
      WHERE owner=? AND voided=0 AND created_at>=? AND created_at<=? GROUP BY day`, [owner, fromTs, t2]),
  ]);
  const fees = Number(feeAgg?.v || 0);
  const feeMap = new Map(feeByDay.map(r => [r.day, Number(r.v || 0)]));
  const byDay = (trend || []).map(d => {
    const fee = feeMap.get(d.day) || 0;
    const gross = Number(d.gross || 0);
    const revenue = Number(d.revenue || 0);
    const net = +(gross - fee).toFixed(2);
    return { day: d.day, revenue, cost: +(revenue - gross).toFixed(2), gross, fee, net, margin: revenue > 0 ? +((gross / revenue) * 100).toFixed(1) : 0 };
  });
  const revenue = Number(pf.revenue || 0), gross = Number(pf.gross || 0);
  const net = +(gross - fees).toFixed(2);
  return {
    days, from: fromTs, to: t2,
    revenue, cost: Number(pf.cost || 0), gross,
    margin: revenue > 0 ? +((gross / revenue) * 100).toFixed(1) : 0,
    purchased: Number(pf.purchased || 0), inventory_value: Number(pf.inventory_value || 0),
    fees, net, net_margin: revenue > 0 ? +((net / revenue) * 100).toFixed(1) : 0,
    byDay,
  };
}

/* ============================ 名称别名自学习（v3.43） ============================ */
// 「一句话开单」口述名 ↔ 真实档案的映射。老板说过一次「滤芯」=「液压滤芯」，
// 下次同一说法直接命中，不用再在候选里挑。
/** 口述名归一化：去空白 + 小写（中英混排下也能稳定比对）。 */
export function normAlias(s) {
  return String(s || '').replace(/\s+/g, '').toLowerCase();
}
/** 批量取别名（一次装载，避免逐条查库）。scope 省略则取全部。表未迁移时降级为空，不影响主流程。 */
export async function loadAliases(db, owner, scope = '') {
  try {
    const rows = scope
      ? await all(db, `SELECT id,scope,ref_id,alias,raw,created_at FROM name_aliases WHERE owner=? AND scope=? ORDER BY id`, [owner, scope])
      : await all(db, `SELECT id,scope,ref_id,alias,raw,created_at FROM name_aliases WHERE owner=? ORDER BY id`, [owner]);
    return rows || [];
  } catch (_) { return []; }
}
/** 记住「口述名 → 档案」。同一说法已绑到别的档案时以本次为准（改绑）。 */
export async function setAlias(db, owner, scope, refId, alias, raw = '') {
  const a = normAlias(alias);
  const rid = Number(refId) || 0;
  if (!a || !rid) return { error: 'invalid_alias' };
  if (!['product', 'customer', 'supplier'].includes(scope)) return { error: 'invalid_scope' };
  try {
    await run(db, `DELETE FROM name_aliases WHERE owner=? AND scope=? AND alias=?`, [owner, scope, a]);
    await run(db, `INSERT INTO name_aliases(owner,scope,ref_id,alias,raw,created_at) VALUES(?,?,?,?,?,?)`,
      [owner, scope, rid, a, String(raw || ''), Date.now()]);
    return { ok: 1, alias: a, ref_id: rid };
  } catch (_) { return { error: 'alias_store_unavailable' }; }
}
/** 忘掉别名：带 alias 只删一条，不带则清空该档案全部别名。 */
export async function clearAlias(db, owner, scope, refId, alias = '') {
  const a = normAlias(alias);
  const rid = Number(refId) || 0;
  if (!rid) return { error: 'invalid_alias' };
  try {
    if (a) await run(db, `DELETE FROM name_aliases WHERE owner=? AND scope=? AND ref_id=? AND alias=?`, [owner, scope, rid, a]);
    else await run(db, `DELETE FROM name_aliases WHERE owner=? AND scope=? AND ref_id=?`, [owner, scope, rid]);
    return { ok: 1 };
  } catch (_) { return { ok: 0, error: 'alias_store_unavailable' }; }
}

/* ==========================================================================
 * 序列号（一物一码）全生命周期追溯 —— v3.48
 * --------------------------------------------------------------------------
 * 背景：批次只能追到「哪一批」，追不到「哪一件」。工程机械配件（发动机、
 * 液压泵、电控模块）的质保索赔 / 防伪验真 / 缺陷召回必须精确到件。
 *
 * 三条铁律：
 *   1. 所有 SQL 必带 owner=?（多账套严格隔离）；
 *   2. sn 一律先过 normSn() 再落库（去空白+大写），UNIQUE(owner,sn) 防重复；
 *   3. 任何状态跃迁先写 serial_events 再改主表 —— 流水只增不改，
 *      反悔 = 再写一条反向事件，绝不物理删除。
 * ========================================================================== */

/** 序列号状态机：值 → 中文标签 */
export const SERIAL_STATUS = {
  instock:   '在库',
  lent:      '借出',   // v3.96：借出给外部（不在自家仓、**不可销售**），归还回在库
  sold:      '已售',
  installed: '已装机',
  service:   '售后中',
  returned:  '已退回',
  // v3.97：盘亏（账上有、实物找不到）。**不复用 scrap** —— 否则报废统计被盘亏污染、
  //   而且报废是「彻底处置」，盘亏是「暂时不见」，两者可逆性完全不同（lost ↔ instock）。
  lost:      '盘亏',
  // v3.100：组装耗用子件 / 拆卸拆解父件 —— 件还在实物链条里，但已不是独立可售的整机。
  //   **不复用 installed**（那是装到客户现场）也不复用 scrap（终态、污染报废统计）。
  consumed:  '已耗用',
  scrap:     '已报废',
};
/** 允许的状态跃迁（from → 可去往的 to 列表）。空数组 = 终态不可再变。 */
const SERIAL_FLOWS = {
  '':            ['instock'],
  // v3.49 单据作废回退需要两条新跃迁：
  //   sold→instock 销售作废（货回自己仓，可再售）；instock→returned 采购作废（货退供应商）
  instock:       ['sold', 'installed', 'service', 'scrap', 'returned', 'lent', 'lost', 'consumed'],
  sold:          ['instock', 'returned', 'installed', 'service', 'scrap'],
  installed:     ['service', 'scrap'],
  service:       ['instock', 'installed', 'scrap'],
  // v3.96 借出：货在别人手里 → 只能回来（instock）、被退掉（returned）或报废；
  //   绝不能直接卖 —— checkSaleSerials 只认 instock，所以借出件天然卖不出去
  lent:          ['instock', 'returned', 'scrap'],
  returned:      ['instock', 'scrap'],
  // v3.97 盘亏：盘点多出来的差额挂这儿（不可销售 —— checkSaleSerials 只认 instock）；
  //   下次盘点找到了就回在库（盘盈找回），确认彻底没了再报废。
  lost:          ['instock', 'scrap'],
  // v3.100：耗用是「形态转换」，不是「去向变化」——允许改回在库（BOM 录错时纠正），
  //   但**不允许直接售卖**；checkSaleSerials 只认 instock，所以耗用件天然卖不掉。
  consumed:      ['instock', 'scrap'],
  scrap:         [],
};
/** 流水事件类型 → 中文 */
export const SERIAL_ETYPE = {
  register: '登记', inbound: '入库', outbound: '出库', install: '装机',
  uninstall: '拆机', service: '售后', return: '退回', scrap: '报废',
  transfer: '调拨', lost: '盘亏', consume: '耗用', note: '备注',
};

/** 序列号规范化：去所有空白 + 转大写（扫码枪与手工录入口径统一） */
export function normSn(raw) {
  return String(raw == null ? '' : raw).replace(/\s+/g, '').toUpperCase();
}

/**
 * 时间戳 → 'YYYY-MM-DD'（v3.61：改为「站点时区」口径，与发票逾期 / 业务日期统一）。
 * 此前用 UTC 字段：Workers 运行时是 UTC，中国用户每天 00:00–08:00 生成/比较出来的
 * 日期仍是昨天 —— 质保到期日少 1 天、质保临期/过期统计也少算一天。
 */
function snYmd(ts) {
  return dayStr(ts, SITE_TZ_OFFSET_MIN);
}
/** 质保到期日：基准时间 + N 个月（月末对齐，如 1/31 + 1 月 = 2/28） */
export function warrantyUntil(baseTs, months) {
  const m = Number(months) || 0;
  if (m <= 0) return null;
  const OFF = SITE_TZ_OFFSET_MIN * 60000;
  const ts = Number(baseTs) || Date.now();
  // v3.61：先在「站点本地时间轴」上做月末对齐（否则北京时间 20:00 之后建单会算成次日基准），
  // 再平移回真实时间轴交给 snYmd 取日期。
  const d = new Date(ts + OFF);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + m);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return snYmd(d.getTime() - OFF);
}

/** 写一条流水（内部）。失败不影响主流程 —— 流水是审计增强，不是业务前提。 */
async function logSerialEvent(db, owner, e) {
  try {
    await run(db,
      `INSERT INTO serial_events(owner,serial_id,sn,etype,ref,from_status,to_status,
        warehouse_id,machine_id,party_id,actor,note,created_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [owner, e.serialId || 0, String(e.sn || ''), String(e.etype || 'note'),
       String(e.ref || ''), String(e.from || ''), String(e.to || ''),
       e.warehouseId || null, e.machineId || null, e.partyId || null,
       String(e.actor || ''), String(e.note || ''), Date.now()]);
  } catch (_) { /* 流水写不进也别让业务失败 */ }
}

/**
 * 序列号列表（分页 + 多维筛选）。
 */
export async function listSerials(db, owner, opts = {}) {
  const {
    productId, warehouseId, status, q, partyId, machineId, batchId,
    warrantyDueDays, page = 1, pageSize = 50,
  } = opts;
  const w = ['s.owner=?'];
  const p = [owner];
  if (productId) { w.push('s.product_id=?'); p.push(Number(productId)); }
  if (warehouseId) { w.push('s.warehouse_id=?'); p.push(Number(warehouseId)); }
  if (batchId) { w.push('s.batch_id=?'); p.push(Number(batchId)); }
  if (partyId) { w.push('s.party_id=?'); p.push(Number(partyId)); }
  if (machineId) { w.push('s.machine_id=?'); p.push(Number(machineId)); }
  if (status) { w.push('s.status=?'); p.push(String(status)); }
  if (q) {
    const kw = '%' + String(q).trim() + '%';
    w.push('(s.sn LIKE ? OR s.sn_raw LIKE ? OR p.name LIKE ? OR p.material_code LIKE ? OR p.sku LIKE ? OR s.out_ref LIKE ? OR s.in_ref LIKE ?)');
    p.push(kw, kw, kw, kw, kw, kw, kw);
  }
  if (warrantyDueDays) {
    // 只看「有到期日且在窗口内」的件；已过期的（<= 今天）同样命中，便于催收/索赔
    w.push("s.warranty_until IS NOT NULL AND s.warranty_until <> '' AND s.warranty_until <= ?");
    p.push(snYmd(Date.now() + Number(warrantyDueDays) * 86400000));
  }
  const where = w.join(' AND ');
  const total = (await first(db, `SELECT COUNT(*) AS c FROM product_serials s
    LEFT JOIN products p ON p.id=s.product_id AND p.owner=s.owner WHERE ` + where, p))?.c || 0;
  const rows = await all(db,
    `SELECT s.*, p.name AS product_name, p.material_code, p.spec, p.unit,
            wh.name AS warehouse_name, b.batch_no,
            CASE WHEN s.party_kind='supplier' THEN sp.name ELSE cu.name END AS party_name,
            m.machine_no
     FROM product_serials s
     LEFT JOIN products p ON p.id=s.product_id AND p.owner=s.owner
     LEFT JOIN warehouses wh ON wh.id=s.warehouse_id
     LEFT JOIN product_batches b ON b.id=s.batch_id
     LEFT JOIN customers cu ON cu.id=s.party_id AND s.party_kind='customer'
     LEFT JOIN suppliers sp ON sp.id=s.party_id AND s.party_kind='supplier'
     LEFT JOIN machines m ON m.id=s.machine_id
     WHERE ` + where + ` ORDER BY s.id DESC LIMIT ? OFFSET ?`,
    [...p, Number(pageSize), (Number(page) - 1) * Number(pageSize)]);
  return { rows, total, page: Number(page), pageSize: Number(pageSize) };
}

/** 概览：状态分布 + 质保临期/过期数 + 已登记商品数 */
export async function serialStats(db, owner, { dueDays = 30 } = {}) {
  const today = snYmd(Date.now());
  const due = snYmd(Date.now() + Number(dueDays) * 86400000);
  const byStatus = await all(db,
    `SELECT status, COUNT(*) AS c FROM product_serials WHERE owner=? GROUP BY status`, [owner]);
  const dist = {};
  for (const k of Object.keys(SERIAL_STATUS)) dist[k] = 0;
  for (const r of byStatus) dist[r.status] = (dist[r.status] || 0) + r.c;
  const total = Object.values(dist).reduce((a, b) => a + b, 0);
  const g = async (sql, params) => (await first(db, sql, params))?.c || 0;
  const [warrantyDue, warrantyExpired, trackedProducts] = await Promise.all([
    g(`SELECT COUNT(*) AS c FROM product_serials WHERE owner=? AND warranty_until IS NOT NULL
        AND warranty_until<>'' AND warranty_until>? AND warranty_until<=?`, [owner, today, due]),
    g(`SELECT COUNT(*) AS c FROM product_serials WHERE owner=? AND warranty_until IS NOT NULL
        AND warranty_until<>'' AND warranty_until<=?`, [owner, today]),
    g(`SELECT COUNT(*) AS c FROM products WHERE owner=? AND serial_tracked=1`, [owner]),
  ]);
  return { total, dist, warrantyDue, warrantyExpired, trackedProducts, today, dueDate: due };
}

/**
 * 批量登记序列号（幂等：重复 sn 跳过而非报错）。
 * 三种输入：items[{sn,...}] 显式 / snList[] 简单串 / range{prefix,start,end,pad} 区间生成。
 */
export async function registerSerials(db, owner, payload = {}, actor = '') {
  const {
    productId, warehouseId, batchId, warrantyMonths, cost, note,
    items, snList, range, inRef,
  } = payload;
  const pid = Number(productId) || 0;
  if (!pid) return { error: '缺少商品' };
  const prod = await first(db, `SELECT id,name FROM products WHERE id=? AND owner=?`, [pid, owner]);
  if (!prod) return { error: '商品不存在' };

  // 汇总待登记清单
  let list = [];
  if (Array.isArray(items) && items.length) {
    list = items.map((it) => (typeof it === 'string' ? { sn: it } : (it || {})));
  } else if (Array.isArray(snList) && snList.length) {
    list = snList.map((sn) => ({ sn }));
  } else if (range && range.start != null && range.end != null) {
    const pad = Math.max(0, Math.min(12, Number(range.pad) || 0));
    const s = Number(range.start), e = Number(range.end);
    if (!Number.isFinite(s) || !Number.isFinite(e) || e < s) return { error: '区间不合法' };
    if (e - s + 1 > 2000) return { error: '单次最多登记 2000 件' };
    for (let i = s; i <= e; i++) {
      list.push({ sn: String(range.prefix || '') + (pad ? String(i).padStart(pad, '0') : String(i)) });
    }
  }
  const cands = list.map((x) => ({ ...x, _sn: normSn(x.sn) })).filter((x) => x._sn);
  if (!cands.length) return { error: '没有有效的序列号' };

  // 已存在的 sn（账套内分批查一次，避免逐条试探）
  const existed = new Set();
  const chunk = 400;
  for (let i = 0; i < cands.length; i += chunk) {
    const part = cands.slice(i, i + chunk).map((x) => x._sn);
    const ph = part.map(() => '?').join(',');
    const rs = await all(db, `SELECT sn FROM product_serials WHERE owner=? AND sn IN (` + ph + `)`, [owner, ...part]);
    for (const r of rs) existed.add(r.sn);
  }

  const now = Date.now();
  let created = 0; const skipped = []; const errors = [];
  const wm = Number(warrantyMonths) || 0;
  for (const c of cands) {
    if (existed.has(c._sn)) { skipped.push(c._sn); continue; }
    try {
      const r = await run(db,
        `INSERT INTO product_serials(owner,product_id,warehouse_id,sn,sn_raw,batch_id,status,
           in_ref,in_at,warranty_months,cost,note,created_at,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [owner, pid, warehouseId ? Number(warehouseId) : null, c._sn, String(c.sn || c._sn),
         batchId ? Number(batchId) : null, 'instock', String(inRef || ''), now,
         wm, cost != null ? Number(cost) : null, String(c.note || note || ''), now, now]);
      const sid = lid(r);
      await logSerialEvent(db, owner, {
        serialId: sid, sn: c._sn, etype: 'register', ref: String(inRef || ''),
        from: '', to: 'instock', warehouseId: warehouseId ? Number(warehouseId) : null,
        actor, note: String(c.note || note || ''),
      });
      created++;
    } catch (e) {
      errors.push({ sn: c._sn, msg: String((e && e.message) || e) });
    }
  }
  if (created) await bumpRevision(db, owner);
  return { created, skipped, errors, productName: prod.name, total: cands.length };
}

/** 单件全链路追溯：档案 + 出入库 + 装机 + 往来单位 + 事件流水 */
export async function traceSerial(db, owner, sn) {
  const key = normSn(sn);
  if (!key) return { error: '缺少序列号' };
  const row = await first(db,
    `SELECT s.*, p.name AS product_name, p.material_code, p.spec, p.unit, p.sale_price,
            wh.name AS warehouse_name, b.batch_no, b.produced_at, b.expire_at,
            CASE WHEN s.party_kind='supplier' THEN sp.name ELSE cu.name END AS party_name,
            m.machine_no, m.chassis_no, m.engine_no, mm.name AS machine_model
     FROM product_serials s
     LEFT JOIN products p ON p.id=s.product_id AND p.owner=s.owner
     LEFT JOIN warehouses wh ON wh.id=s.warehouse_id
     LEFT JOIN product_batches b ON b.id=s.batch_id
     LEFT JOIN customers cu ON cu.id=s.party_id AND s.party_kind='customer'
     LEFT JOIN suppliers sp ON sp.id=s.party_id AND s.party_kind='supplier'
     LEFT JOIN machines m ON m.id=s.machine_id
     LEFT JOIN machine_models mm ON mm.id=m.model_id
     WHERE s.owner=? AND s.sn=?`, [owner, key]);
  if (!row) return { error: '未找到该序列号', sn: key };
  const events = await all(db,
    `SELECT * FROM serial_events WHERE owner=? AND serial_id=? ORDER BY created_at ASC, id ASC`,
    [owner, row.id]);
  // 同商品同批次的「兄弟件」——召回场景最关心
  const siblings = row.batch_id
    ? await all(db, `SELECT sn, status FROM product_serials WHERE owner=? AND batch_id=? AND id<>? ORDER BY id LIMIT 50`,
        [owner, row.batch_id, row.id])
    : [];
  return {
    serial: row,
    events,
    siblings,
    statusLabel: SERIAL_STATUS[row.status] || row.status,
    warranty: row.warranty_until
      ? { until: row.warranty_until, expired: row.warranty_until <= snYmd(Date.now()) }
      : null,
  };
}

/**
 * 序列号状态跃迁（出库 / 入库 / 装机 / 售后 / 报废 / 退回 共用）。
 * 先校验跃迁合法性（SERIAL_FLOWS），再写流水、后改主表。
 */
export async function serialTransit(db, owner, { sn, to, etype, ref, partyId, partyKind, machineId, warehouseId, actor, note }) {
  const key = normSn(sn);
  if (!key) return { error: '缺少序列号' };
  const target = String(to || '');
  if (!SERIAL_STATUS[target]) return { error: '目标状态不合法' };
  const row = await first(db, `SELECT * FROM product_serials WHERE owner=? AND sn=?`, [owner, key]);
  if (!row) return { error: '未找到该序列号', sn: key };
  const allow = SERIAL_FLOWS[row.status] || [];
  if (!allow.includes(target)) {
    return { error: '不允许从「' + (SERIAL_STATUS[row.status] || row.status) + '」变更为「' + SERIAL_STATUS[target] + '」', from: row.status, to: target };
  }
  const now = Date.now();
  const isOut = ['sold', 'installed', 'service'].includes(target);
  const isIn = ['instock', 'returned'].includes(target);
  // 质保起算：第一次离开在库（售出/装机/售后）时按当前时间推算到期日
  let wu = row.warranty_until || null;
  if (!wu && isOut && Number(row.warranty_months) > 0) wu = warrantyUntil(now, row.warranty_months);

  await run(db,
    `UPDATE product_serials SET status=?, warehouse_id=?, party_id=?, party_kind=?, machine_id=?,
       out_ref=CASE WHEN ?<>'' THEN ? ELSE out_ref END,
       out_at=CASE WHEN out_at IS NULL THEN ? ELSE out_at END,
       -- v3.49 in_ref 只在「尚未有入库凭证」时写入：它是「这件货从哪张单进来的」，
       -- 销售作废把件退回在库时若改写它，会把采购来源抹掉 → 采购作废按 in_ref 反查就会漏件。
       in_ref=CASE WHEN (in_ref IS NULL OR in_ref='') AND ?<>'' THEN ? ELSE in_ref END,
       in_at=CASE WHEN (in_ref IS NULL OR in_ref='') AND ?<>'' THEN ? ELSE in_at END,
       warranty_until=?, updated_at=?
     WHERE owner=? AND sn=?`,
    [target,
      warehouseId ? Number(warehouseId) : row.warehouse_id,
      partyId ? Number(partyId) : row.party_id,
      partyKind ? String(partyKind) : row.party_kind,
      machineId !== undefined ? (machineId ? Number(machineId) : null) : row.machine_id,
      isOut ? String(ref || '') : '', isOut ? String(ref || '') : '', now,
      isIn ? String(ref || '') : '', isIn ? String(ref || '') : '',
      isIn ? String(ref || '') : '', isIn ? String(ref || '') : '',
      wu, now, owner, key]);

  await logSerialEvent(db, owner, {
    serialId: row.id, sn: key, etype: String(etype || (isOut ? 'outbound' : isIn ? 'inbound' : 'note')),
    ref: String(ref || ''), from: row.status, to: target,
    warehouseId: warehouseId ? Number(warehouseId) : row.warehouse_id,
    machineId: machineId ? Number(machineId) : row.machine_id,
    partyId: partyId ? Number(partyId) : row.party_id,
    actor, note: String(note || ''),
  });
  await bumpRevision(db, owner);
  return { ok: 1, sn: key, from: row.status, to: target, warrantyUntil: wu };
}

/** 质保看板：按到期窗口筛选（不含已报废） */
export async function serialWarranty(db, owner, { days = 30, onlyExpired = false } = {}) {
  const today = snYmd(Date.now());
  const due = snYmd(Date.now() + Number(days) * 86400000);
  const base = `SELECT s.*, p.name AS product_name, p.material_code,
              CASE WHEN s.party_kind='supplier' THEN sp.name ELSE cu.name END AS party_name, m.machine_no
       FROM product_serials s
       LEFT JOIN products p ON p.id=s.product_id AND p.owner=s.owner
       LEFT JOIN customers cu ON cu.id=s.party_id AND s.party_kind='customer'
       LEFT JOIN suppliers sp ON sp.id=s.party_id AND s.party_kind='supplier'
       LEFT JOIN machines m ON m.id=s.machine_id
       WHERE s.owner=? AND s.status<>'scrap' AND s.warranty_until IS NOT NULL AND s.warranty_until<>''`;
  const rows = onlyExpired
    ? await all(db, base + ` AND s.warranty_until<=? ORDER BY s.warranty_until ASC LIMIT 500`, [owner, today])
    : await all(db, base + ` AND s.warranty_until>? AND s.warranty_until<=? ORDER BY s.warranty_until ASC LIMIT 500`, [owner, today, due]);
  return { rows, today, dueDate: due, onlyExpired: !!onlyExpired };
}

/** 按序列号反查（供扫码：先按 SN 查，命中即返回含商品信息的完整档案） */
export async function findSerial(db, owner, sn) {
  return traceSerial(db, owner, sn);
}

/* --------------------------------------------------------------------------
 * 单据级序列号（v3.49）——把一物一码接进业务流
 * --------------------------------------------------------------------------
 * v3.48 的序列号是个「独立台账」：得人工登记、再人工出库，两张皮，用不起来。
 * 本段照整机行既有的「行上锁定 machine_id → 确认时售出该台」范式，把序列号接进单据：
 *   销售确认 → 校验行上 SN 并逐件出库（挂客户 / 挂整机 / 记单号）
 *   采购确认 → 按行上 SN 批量入库登记（带进价与质保月数）
 *   单据作废 → 销售回退在库、采购退回供应商（写反向流水，绝不物理删）
 *
 * 设计要点：
 *   1. 只对 products.serial_tracked=1 的行生效 —— 未启用的商品走原路径，零影响；
 *   2. 校验与执行分离（plan → commit）：**校验必须在库存扣减之前**，
 *      否则「SN 不合法」时库存已经扣了，回滚成本远高于前置校验；
 *   3. 数量/重复/不存在/非在库/串仓 五类错误一律返回结构化 error（前端可精确定位到行）；
 *   4. force（允许负库存出库）沿用同款语义：放行但留痕。
 * ------------------------------------------------------------------------ */

/** 把「一坨输入」解析成规范化 SN 数组：支持数组、逗号/分号/空白/中文逗号分隔 */
export function normSerialList(raw) {
  const arr = Array.isArray(raw) ? raw : String(raw == null ? '' : raw).split(/[,，;；\s]+/);
  const out = [];
  for (const x of arr) { const s = normSn(x); if (s) out.push(s); }
  return out;
}

/**
 * 校验阶段（**必须在扣减库存之前调用**）。
 * @returns {{error:string,...}|{ok:1, plan:Array<{sn,productId,machineId}>}}
 */
export async function checkSaleSerials(db, owner, order, items, force = false) {
  const plan = [];
  if (!Array.isArray(items) || !items.length) return { ok: 1, plan };
  for (const it of items) {
    const pid = Number(it.product_id) || 0;
    if (!pid) continue;
    const p = await first(db, `SELECT serial_tracked FROM products WHERE id=? AND owner=?`, [pid, owner]);
    if (!p || Number(p.serial_tracked) !== 1) continue; // 未启用序列号 → 原路径，零影响
    const want = Number(it.qty) || 0;
    const list = normSerialList(it.serial_nos);
    const uniq = [...new Set(list)];
    if (!uniq.length) {
      if (!force) return { error: 'serial_required', product_id: pid, qty: want };
      continue;
    }
    if (uniq.length !== list.length && !force) {
      return { error: 'serial_duplicate', product_id: pid, sns: list };
    }
    if (want > 0 && uniq.length !== want && !force) {
      return { error: 'serial_qty_mismatch', product_id: pid, qty: want, got: uniq.length };
    }
    for (const sn of uniq) {
      const row = await first(db, `SELECT * FROM product_serials WHERE owner=? AND sn=?`, [owner, sn]);
      if (!row) {
        if (!force) return { error: 'serial_not_found', product_id: pid, sn };
        continue;
      }
      if (Number(row.product_id) !== pid) {
        if (!force) return { error: 'serial_wrong_product', product_id: pid, sn };
        continue;
      }
      if (row.status !== 'instock') {
        if (!force) return { error: 'serial_not_instock', product_id: pid, sn, status: row.status };
        continue;
      }
      // 串仓拦截：件有仓且与销售仓不同 → 不允许（在库件归位后才能出）
      if (row.warehouse_id && order.warehouse_id && Number(row.warehouse_id) !== Number(order.warehouse_id)) {
        if (!force) return { error: 'serial_wrong_warehouse', product_id: pid, sn, warehouse_id: row.warehouse_id };
        continue;
      }
      plan.push({ sn, productId: pid, machineId: it.machine_id ? Number(it.machine_id) : undefined });
    }
  }
  return { ok: 1, plan };
}

/** 执行阶段：逐件出库（写流水 + 置 sold + 挂客户/整机/单号）。仅在库存扣减成功后调用。 */
export async function commitSaleSerials(db, owner, order, plan, actor = '') {
  const code = String(order.code || `SO${order.id}`);
  let shipped = 0; const sns = []; const failed = [];
  for (const s of plan || []) {
    const r = await serialTransit(db, owner, {
      sn: s.sn, to: 'sold', etype: 'outbound', ref: code,
      partyId: order.customer_id || null,
      partyKind: order.customer_id ? 'customer' : '',
      machineId: s.machineId, actor, note: '销售出库',
    });
    if (r && r.error) failed.push({ sn: s.sn, msg: r.error });
    else { shipped++; sns.push(s.sn); }
  }
  if (sns.length) await bumpRevision(db, owner);
  return { shipped, sns, failed };
}

/**
 * 退货的序列号「先规划、后提交」两段式。
 * 🔴 为什么拆两步：校验必须在库存过账**之前** —— 否则 SN 不合法时库存已经动了，
 *    回滚的代价远高于前置校验（与 checkSaleSerials/commitSaleSerials 同一纪律）。
 * kind='sale'：件从 已售/装机/售后 收回「在库」，换到退货仓并**清掉客户归属**；
 * kind='purchase'：件从 在库 置「已退回」，记供应商（与作废回退 rollbackSerialsByRef 同口径）。
 * 未指定 SN 时：候选件数**恰好等于**退货数量才自动认领（无歧义）；否则不回写并告警 ——
 *    猜错一件（把 A 客户退的件记成 B 客户的）比不做更糟，宁可让用户补录。
 */
export async function planReturnSerials(db, owner, ord, items, kind) {
  const isSale = kind !== 'purchase';
  const plan = []; const warnings = []; let shortage = 0;
  for (const it of items || []) {
    const pid = Number(it.product_id) || 0;
    if (!pid) continue;
    const p = await first(db, `SELECT serial_tracked FROM products WHERE id=? AND owner=?`, [pid, owner]);
    if (!p || Number(p.serial_tracked) !== 1) continue;   // 未启用序列号 → 零影响
    const qty = Number(it.qty) || 0;
    const list = normSerialList(it.serial_nos);
    if (!list.length) {
      const cands = isSale
        ? await all(db, `SELECT id, sn, status FROM product_serials
             WHERE owner=? AND product_id=? AND status IN ('sold','installed','service')
               AND (? IS NULL OR party_id=?)
             ORDER BY out_at ASC, id ASC`,
            [owner, pid, ord.customer_id || null, ord.customer_id || null])
        : await all(db, `SELECT id, sn, status FROM product_serials
             WHERE owner=? AND product_id=? AND status='instock' AND warehouse_id=?
             ORDER BY in_at ASC, id ASC`, [owner, pid, ord.warehouse_id]);
      if (cands.length && cands.length === qty) {
        for (const c of cands) plan.push({ id: c.id, sn: c.sn, productId: pid, from: c.status });
      } else {
        shortage += qty;
        warnings.push(`商品#${pid} 有 ${qty} 件退货未指定序列号（候选 ${cands.length} 件无法唯一认定），件状态未回写`);
      }
      continue;
    }
    if (list.length !== qty) return { error: 'serial_qty_mismatch', product_id: pid, qty, got: list.length };
    for (const sn of list) {
      const row = await first(db, `SELECT * FROM product_serials WHERE owner=? AND sn=?`, [owner, sn]);
      if (!row) return { error: 'serial_not_found', product_id: pid, sn };
      if (Number(row.product_id) !== pid) return { error: 'serial_wrong_product', product_id: pid, sn };
      const okFrom = isSale
        ? ['sold', 'installed', 'service'].includes(row.status)
        : row.status === 'instock';
      if (!okFrom) return { error: 'serial_bad_status', product_id: pid, sn, status: row.status };
      if (!isSale && ord.warehouse_id && row.warehouse_id
        && Number(row.warehouse_id) !== Number(ord.warehouse_id)) {
        return { error: 'serial_wrong_warehouse', product_id: pid, sn, warehouse_id: row.warehouse_id };
      }
      plan.push({ id: row.id, sn, productId: pid, from: row.status });
    }
  }
  return { plan, warnings, shortage };
}

export async function commitReturnSerials(db, owner, ord, plan, kind, actor = '') {
  const isSale = kind !== 'purchase';
  const code = String(ord.code || '');
  const now = Date.now();
  let done = 0; const sns = []; const failed = [];
  for (const s of plan || []) {
    try {
      if (isSale) {
        await run(db,
          `UPDATE product_serials SET status='instock', warehouse_id=?, party_id=NULL, party_kind='', updated_at=?
           WHERE owner=? AND sn=?`,
          [ord.warehouse_id ? Number(ord.warehouse_id) : null, now, owner, s.sn]);
      } else {
        await run(db,
          `UPDATE product_serials SET status='returned', party_id=?, party_kind='supplier', updated_at=?
           WHERE owner=? AND sn=?`,
          [ord.supplier_id ? Number(ord.supplier_id) : null, now, owner, s.sn]);
      }
      await logSerialEvent(db, owner, {
        serialId: s.id, sn: s.sn, etype: 'return', ref: code,
        from: s.from, to: isSale ? 'instock' : 'returned',
        warehouseId: ord.warehouse_id ? Number(ord.warehouse_id) : null,
        partyId: isSale ? null : (ord.supplier_id ? Number(ord.supplier_id) : null),
        actor, note: isSale ? '销售退货入库' : '采购退货退厂',
      });
      done++; sns.push(s.sn);
    } catch (e) {
      failed.push({ sn: s.sn, msg: String((e && e.message) || e) });
    }
  }
  if (done) await bumpRevision(db, owner);
  return { reverted: done, sns, failed };
}

/**
 * 调拨换仓：把在库序列号的归属仓从 from_wh 迁到 to_wh。
 * 🔴 不能复用 serialTransit —— 它按 SERIAL_FLOWS 校验状态跃迁，instock→instock 会被判非法；
 *    而调拨本质是「货换仓」，状态不变、只改 warehouse_id 并记一条 transfer 流水。
 * 缺口容忍：源仓登记件数 < 调拨数量时，迁多少算多少并回 shortage（单据不阻断——货已实际搬走，
 *    拦下只会让账实差异更大；缺口必须回给调用方提示补登记）。
 */
export async function moveSerialsWarehouse(db, owner, { productId, fromWh, toWh, qty, ref, actor = '', note = '' }) {
  const pid = Number(productId) || 0;
  const need = Number(qty) || 0;
  if (!pid || need <= 0 || !fromWh || !toWh) return { moved: 0, sns: [], shortage: 0 };
  let rows = await all(db,
    `SELECT id, sn FROM product_serials
      WHERE owner=? AND product_id=? AND status='instock' AND warehouse_id=?
      ORDER BY in_at ASC, id ASC LIMIT ?`, [owner, pid, fromWh, need]);
  // 老数据兜底：早期登记的件 warehouse_id 为空（未绑仓），按无仓件补齐缺口
  if (rows.length < need) {
    const orphans = await all(db,
      `SELECT id, sn FROM product_serials
        WHERE owner=? AND product_id=? AND status='instock' AND warehouse_id IS NULL
        ORDER BY in_at ASC, id ASC LIMIT ?`, [owner, pid, need - rows.length]);
    rows = rows.concat(orphans);
  }
  let moved = 0; const sns = [];
  for (const r of rows) {
    await run(db, `UPDATE product_serials SET warehouse_id=?, updated_at=? WHERE owner=? AND id=?`,
      [Number(toWh), Date.now(), owner, r.id]);
    await logSerialEvent(db, owner, {
      serialId: r.id, sn: r.sn, etype: 'transfer', ref: String(ref || ''),
      from: 'instock', to: 'instock', warehouseId: Number(toWh), actor,
      note: note || '调拨换仓',
    });
    moved++; sns.push(r.sn);
  }
  return { moved, sns, shortage: Math.max(0, need - moved) };
}

/**
 * 盘点序列号「先规划、后提交」（v3.97）。
 * 盘亏：在库件 → lost；盘盈：lost 件 → instock（找回）。执行点在 completeStockTake 过账之后，
 * 但**校验必须先做**（与销售/退货同一纪律：库存已按实盘改完才发现 SN 非法，回滚成本远高于前置拦截）。
 * 未指定 SN 时：候选件数**恰好等于**差额才自动认领（无歧义），否则不回写并告警 ——
 *    猜错一件（把 A 件记成盘亏、B 件仍是账面）比不做更糟，宁可让用户补录。
 */
/* --------------------------------------------------------------------------
 * 库存调整的整机件联动（v3.98）
 * --------------------------------------------------------------------------
 * 与盘点是同一个病：adjustInventory 只改 inventory.qty，product_serials 一行不动。
 * 区别在语义上更宽 —— 库存调整是「账错了」或「货真没了」两种场景混在一起：
 *   调减：可能只是账错（件其实还在，不该动），也可能是真丢/真报废 → 交给用户显式选件
 *   调增：可能是期初建账（新件，需另走登记），也可能是找回盘亏件 → 只有显式选件才动
 * 所以这里**不自动认领**（盘点那套「候选数恰好相等就认领」在调整场景太危险：
 * 一次手滑的 -1 就会把某台真在库的机器置成盘亏）。没选件只返回提示，不动件。
 * ------------------------------------------------------------------------ */
const ADJ_OUT_STATUS = ['lost', 'scrap', 'returned'];   // 调减时件可去的状态（默认 lost）
const ADJ_IN_FROM = ['lost', 'returned'];               // 调增时件可从哪来（scrap 不可逆，不列）

/** 调整前纯读校验：不合法一律返回结构化 error，调用方据此 400，库存与件都不动 */
export async function planAdjustSerials(db, owner, { productId, warehouseId, delta, serialNos, to, from } = {}) {
  const pid = Number(productId) || 0, wid = Number(warehouseId) || 0;
  const d = Number(delta || 0);
  if (!pid || !wid || !d) return { error: 'bad_args' };
  const p = await first(db, `SELECT id, name, serial_tracked FROM products WHERE id=? AND owner=?`, [pid, owner]);
  if (!p) return { error: 'product_not_found' };
  const tracked = Number(p.serial_tracked) === 1;
  const list = normSerialList(serialNos);
  const isLoss = d < 0;
  const want = Math.abs(d);
  // 调减去哪 / 调增从哪来（状态机里两侧各只认几个合法值）
  const toStatus = isLoss ? (String(to || 'lost')) : 'instock';
  const fromStatus = isLoss ? 'instock' : (String(from || 'lost'));
  if (isLoss && !ADJ_OUT_STATUS.includes(toStatus)) return { error: 'bad_to_status', to: toStatus };
  if (!isLoss && !ADJ_IN_FROM.includes(fromStatus)) return { error: 'bad_from_status', from: fromStatus };

  if (!tracked) {
    // 非追踪件还传了件 → 明确报错，别让用户以为选件生效了（沉默忽略最坑）
    if (list.length) return { error: 'serial_not_tracked', product_id: pid };
    return { plan: [], warnings: [], tracked: false, want };
  }
  if (Math.abs(want - Math.round(want)) > 0.0001) {
    return { plan: [], warnings: [`商品#${pid} 变动量 ${want} 不是整数件，序列号未回写，请人工核对`], tracked: true, want };
  }
  const n = Math.round(want);
  const warnings = [];
  if (!list.length) {
    const cnt = await first(db,
      `SELECT COUNT(*) AS n FROM product_serials WHERE owner=? AND product_id=? AND status=? AND warehouse_id=?`,
      [owner, pid, fromStatus, wid]);
    const have = Number(cnt?.n || 0);
    warnings.push(isLoss
      ? `未指定序列号：账已减 ${n} 件，但${have ? `该仓仍有 ${have} 件挂「${SERIAL_STATUS.instock}」` : '件状态未回写'}，这些件仍可被销售选中`
      : `未指定序列号：账已加 ${n} 件，但件状态未回写（新进的整机请走「序列号登记」或选「${SERIAL_STATUS[fromStatus]}」件找回）`);
    return { plan: [], warnings, tracked: true, want: n, candidates: have };
  }
  if (list.length !== n) return { error: 'serial_qty_mismatch', qty: n, got: list.length };
  const plan = []; const seen = new Set();
  for (const sn of list) {
    if (seen.has(sn)) return { error: 'serial_duplicate', sns: list };
    seen.add(sn);
    const row = await first(db, `SELECT * FROM product_serials WHERE owner=? AND sn=?`, [owner, sn]);
    if (!row) return { error: 'serial_not_found', sn };
    if (Number(row.product_id) !== pid) return { error: 'serial_wrong_product', sn };
    if (row.status !== fromStatus) {
      return { error: isLoss ? 'serial_not_instock' : 'serial_not_source', sn, status: row.status, from: fromStatus };
    }
    // 串仓拦截：件有仓且与调整仓不同 → 不认（先归位再调）
    if (row.warehouse_id && Number(row.warehouse_id) !== wid) {
      return { error: 'serial_wrong_warehouse', sn, warehouse_id: row.warehouse_id };
    }
    plan.push({ id: row.id, sn, from: row.status, to: toStatus, productId: pid });
  }
  return { plan, warnings, tracked: true, want: n };
}

/** 执行阶段：逐件跃迁并写流水、打单号。仅在 adjustInventory 已改完库存之后调用。 */
export async function commitAdjustSerials(db, owner, plan, { warehouseId, ref = '', actor = '' } = {}) {
  let done = 0; const sns = []; const failed = [];
  const etypeOf = s => s.to === 'lost' ? 'lost' : s.to === 'scrap' ? 'scrap' : s.to === 'returned' ? 'return' : 'inbound';
  for (const s of plan || []) {
    const r = await serialTransit(db, owner, {
      sn: s.sn, to: s.to, etype: etypeOf(s),
      ref: String(ref || ''), warehouseId: Number(warehouseId) || undefined, actor,
      note: s.to === 'lost' ? `库存调整调减 ${ref || ''}`.trim()
        : s.to === 'instock' ? `库存调整找回 ${ref || ''}`.trim()
        : `库存调整 ${ref || ''}`.trim(),
    });
    if (r && r.error) failed.push({ sn: s.sn, msg: r.error });
    else { done++; sns.push(s.sn); }
  }
  return { done, sns, failed };
}

export async function planStockTakeSerials(db, owner, take) {
  const items = await all(db,
    `SELECT i.*, p.serial_tracked FROM stock_take_items i
     LEFT JOIN products p ON p.id=i.product_id AND p.owner=?
     WHERE i.take_id=?`, [owner, take.id]);
  const plan = []; const warnings = []; let unlinked = 0;
  for (const it of items) {
    if (it.counted_qty === null || it.counted_qty === undefined) continue;  // 未盘 → 账面不变
    if (Number(it.serial_tracked) !== 1) continue;                          // 非追踪件 → 零影响
    const delta = +(Number(it.counted_qty || 0) - Number(it.expected_qty || 0)).toFixed(4);
    if (Math.abs(delta) < 0.0001) continue;
    const need = Math.abs(delta);
    // 追踪件的数量必须是整数件；出现小数说明单位/录入有问题，不动序列号，交人工核对
    if (Math.abs(need - Math.round(need)) > 0.0001) {
      warnings.push(`商品#${it.product_id} 差额 ${need} 不是整数件，序列号未回写，请人工核对`);
      continue;
    }
    const want = Math.round(need);
    const isLoss = delta < 0;
    const from = isLoss ? 'instock' : 'lost';
    const to = isLoss ? 'lost' : 'instock';
    const list = normSerialList(it.serial_nos);
    if (!list.length) {
      const cands = await all(db,
        `SELECT id, sn, status FROM product_serials
          WHERE owner=? AND product_id=? AND status=? AND warehouse_id=?
          ORDER BY in_at ASC, id ASC`, [owner, it.product_id, from, take.warehouse_id]);
      if (cands.length && cands.length === want) {
        for (const c of cands) plan.push({ id: c.id, sn: c.sn, productId: Number(it.product_id), from: c.status, to, itemId: it.id });
      } else {
        unlinked += want;
        warnings.push(`商品#${it.product_id} ${isLoss ? '盘亏' : '盘盈'} ${want} 件未指定序列号（候选 ${cands.length} 件无法唯一认定），件状态未回写`);
      }
      continue;
    }
    if (list.length !== want) return { error: 'serial_qty_mismatch', product_id: Number(it.product_id), qty: want, got: list.length };
    const seen = new Set();
    for (const sn of list) {
      if (seen.has(sn)) return { error: 'serial_duplicate', product_id: Number(it.product_id), sns: list };
      seen.add(sn);
      const row = await first(db, `SELECT * FROM product_serials WHERE owner=? AND sn=?`, [owner, sn]);
      if (!row) return { error: 'serial_not_found', product_id: Number(it.product_id), sn };
      if (Number(row.product_id) !== Number(it.product_id)) return { error: 'serial_wrong_product', product_id: Number(it.product_id), sn };
      if (row.status !== from) {
        return { error: isLoss ? 'serial_not_instock' : 'serial_not_lost', product_id: Number(it.product_id), sn, status: row.status };
      }
      // 串仓拦截：件有仓且与盘点仓不同 → 不认（先归位再盘）
      if (row.warehouse_id && Number(row.warehouse_id) !== Number(take.warehouse_id)) {
        return { error: 'serial_wrong_warehouse', product_id: Number(it.product_id), sn, warehouse_id: row.warehouse_id };
      }
      plan.push({ id: row.id, sn, productId: Number(it.product_id), from: row.status, to, itemId: it.id });
    }
  }
  return { plan, warnings, unlinked };
}

/** 执行阶段：逐件跃迁（写流水 + 改状态）。仅在库存按实盘过账之后调用。 */
export async function commitStockTakeSerials(db, owner, take, plan, actor = '') {
  const code = String(take.code || `PD${take.id}`);
  let done = 0; const sns = []; const failed = [];
  for (const s of plan || []) {
    const r = await serialTransit(db, owner, {
      sn: s.sn, to: s.to,
      etype: s.to === 'lost' ? 'lost' : 'inbound',
      ref: code, warehouseId: take.warehouse_id ? Number(take.warehouse_id) : undefined,
      actor, note: s.to === 'lost' ? `盘点盘亏 ${code}` : `盘点盘盈找回 ${code}`,
    });
    if (r && r.error) failed.push({ sn: s.sn, msg: r.error });
    else { done++; sns.push(s.sn); }
  }
  return { done, sns, failed };
}

/** 调拨确认后：逐行把追踪件的仓跟着单据迁走（未启用序列号的商品零影响） */
export async function moveSerialsForTransfer(db, owner, order, items, actor = '') {
  const code = String(order.code || `TR${order.id}`);
  let moved = 0, shortage = 0; const sns = []; const warnings = [];
  for (const it of items || []) {
    const pid = Number(it.product_id) || 0;
    if (!pid) continue;
    const p = await first(db, `SELECT serial_tracked FROM products WHERE id=? AND owner=?`, [pid, owner]);
    if (!p || Number(p.serial_tracked) !== 1) continue;
    const r = await moveSerialsWarehouse(db, owner, {
      productId: pid, fromWh: order.from_wh, toWh: order.to_wh,
      qty: Number(it.qty) || 0, ref: code, actor, note: `调拨 ${code}`,
    });
    moved += r.moved; shortage += r.shortage; sns.push(...r.sns);
    if (r.shortage > 0) warnings.push(`商品#${pid} 有 ${r.shortage} 件未登记序列号，未随货迁仓`);
  }
  return { moved, sns, shortage, warnings: warnings.length ? warnings : undefined };
}

/** 采购确认后：按行上 SN 批量入库登记（幂等，重复 SN 跳过不报错）。带进价与质保月数。 */
export async function applyPurchaseSerials(db, owner, order, items, actor = '') {
  const code = String(order.code || `PO${order.id}`);
  let registered = 0; const skipped = []; const sns = [];
  for (const it of items || []) {
    const list = normSerialList(it.serial_nos);
    if (!list.length) continue;
    const pid = Number(it.product_id) || 0;
    const p = pid
      ? await first(db, `SELECT warranty_months FROM products WHERE id=? AND owner=?`, [pid, owner])
      : null;
    const r = await registerSerials(db, owner, {
      productId: pid,
      warehouseId: order.warehouse_id,
      warrantyMonths: Number(p?.warranty_months || 0),
      cost: Number(it.price || 0),
      snList: list,
      inRef: code,
      note: '采购入库',
    }, actor);
    if (r && r.error) return { error: r.error, product_id: pid };
    registered += Number(r.created || 0);
    if (r.skipped && r.skipped.length) skipped.push(...r.skipped);
    sns.push(...list);
  }
  return { registered, skipped, sns };
}

/**
 * 单据作废回退：按凭证号反查并逐件退回。
 *   销售作废 → 回到「在库」（货回到自己仓）
 *   采购作废 → 置「已退回」（货退给供应商，记 supplier）
 * 只写反向流水，绝不物理删除。
 */
export async function rollbackSerialsByRef(db, owner, { table, code, partyId = null, actor = '', note = '' } = {}) {
  const key = String(code || '').trim();
  if (!key) return { ok: 1, reverted: 0, failed: [] };
  const isSale = table === 'sales_orders';
  const col = isSale ? 'out_ref' : 'in_ref';
  const rows = await all(db, `SELECT sn, status FROM product_serials WHERE owner=? AND ${col}=?`, [owner, key]);
  let reverted = 0; const failed = [];
  for (const r of rows) {
    if (r.status === 'scrap') { failed.push({ sn: r.sn, msg: '已报废，不回退' }); continue; }
    const to = isSale ? 'instock' : 'returned';
    if (r.status === to) continue;
    const res = await serialTransit(db, owner, {
      sn: r.sn, to, etype: 'return', ref: key,
      partyId: isSale ? null : (partyId || null),
      partyKind: !isSale && partyId ? 'supplier' : '',
      actor, note: note || (isSale ? '销售单作废回退' : '采购单作废退回供应商'),
    });
    if (res && res.error) failed.push({ sn: r.sn, msg: res.error });
    else reverted++;
  }
  return { ok: 1, reverted, failed };
}

/** 开单选件：某商品在某仓的件（默认在库；盘点盘亏/找回可选 instock|lost） */
export async function listAvailableSerials(db, owner, { productId, warehouseId, q = '', limit = 200, status = 'instock' } = {}) {
  const st = SERIAL_STATUS[status] ? String(status) : 'instock';
  const w = ['s.owner=?', 's.status=?'];
  const p = [owner, st];
  if (productId) { w.push('s.product_id=?'); p.push(Number(productId)); }
  // 无仓的在库件同样可选（历史数据/未归位件），故用 OR IS NULL
  if (warehouseId) { w.push('(s.warehouse_id=? OR s.warehouse_id IS NULL)'); p.push(Number(warehouseId)); }
  if (q) {
    const kw = `%${String(q).trim()}%`;
    w.push('(s.sn LIKE ? OR s.sn_raw LIKE ?)');
    p.push(kw, kw);
  }
  const rows = await all(db,
    `SELECT s.id, s.sn, s.sn_raw, s.product_id, s.status, s.warehouse_id, s.batch_id,
            s.warranty_until, s.in_ref, b.batch_no, wh.name AS warehouse_name
     FROM product_serials s
     LEFT JOIN product_batches b ON b.id=s.batch_id
     LEFT JOIN warehouses wh ON wh.id=s.warehouse_id
     WHERE ${w.join(' AND ')} ORDER BY s.id ASC LIMIT ?`,
    [...p, Number(limit) || 200]);
  return { rows, total: rows.length };
}

// ================= 组装拆卸（v3.70） =================
async function assembleValidate(db, owner, type, parent_product_id, parent_qty, items) {
  if (type !== 'assemble' && type !== 'disassemble') return { error: 'type_invalid' };
  const pq = Number(parent_qty || 0);
  if (!(pq > 0)) return { error: 'parent_qty_required' };
  if (!Array.isArray(items) || !items.length) return { error: 'items_required' };
  const pid0 = Number(parent_product_id || 0);
  if (!pid0) return { error: 'parent_required' };
  const p0 = await first(db, `SELECT id FROM products WHERE id=? AND owner=?`, [pid0, owner]);
  if (!p0) return { error: 'product_not_found' };
  const seen = new Set();
  for (const it of items) {
    const pid = Number(it.product_id || 0);
    const qty = Number(it.qty || 0);
    if (!pid || !(qty > 0)) return { error: 'item_invalid' };
    if (pid === pid0) return { error: 'parent_as_child' };
    if (seen.has(pid)) return { error: 'item_dup' };
    seen.add(pid);
    const p = await first(db, `SELECT id FROM products WHERE id=? AND owner=?`, [pid, owner]);
    if (!p) return { error: 'product_not_found' };
  }
  return null;
}

export async function createAssembleOrder(db, owner, d) {
  const err = await assembleValidate(db, owner, d.type, d.parent_product_id, d.parent_qty, d.items);
  if (err) return err;
  const wh = Number(d.warehouse_id || 0);
  if (!wh) return { error: 'warehouse_required' };
  const code = await nextCode(db, owner, 'assemble_orders', d.type === 'assemble' ? 'AS' : 'DS');
  // v3.100：选件随草稿落库（确认时才真正生效）。逗号分隔，与 sales/purchase/borrow 明细同口径
  const parentSns = normSerialList(d.parent_serial_nos).join(',');
  const r = await run(db,
    `INSERT INTO assemble_orders(owner,code,type,warehouse_id,parent_product_id,parent_qty,note,status,created_by,created_at,parent_serial_nos)
     VALUES(?,?,?,?,?,?,?,'draft',?,?,?)`,
    [owner, code, d.type, wh, Number(d.parent_product_id), Number(d.parent_qty), String(d.note || '').slice(0, 500),
     d.created_by || null, Date.now(), parentSns || null]);
  const oid = lid(r);
  const stmts = [];
  for (const it of d.items) {
    const sns = normSerialList(it.serial_nos).join(',');
    stmts.push(db.prepare(`INSERT INTO assemble_items(owner,order_id,product_id,qty,cost_price,serial_nos) VALUES(?,?,?,?,0,?)`)
      .bind(owner, oid, Number(it.product_id), Number(it.qty), sns || null));
  }
  await db.batch(stmts);
  await bumpRevision(db, owner);
  return { id: oid, code };
}

export async function listAssembleOrders(db, owner, f = {}) {
  const conds = ['o.owner=?'];
  const params = [owner];
  if (f.type) { conds.push('o.type=?'); params.push(f.type); }
  if (f.status) { conds.push('o.status=?'); params.push(f.status); }
  if (f.q) { conds.push('(o.code LIKE ? OR o.note LIKE ?)'); const like = '%' + String(f.q).replace(/[%_\\]/g, m => '\\' + m) + '%'; params.push(like, like); }
  const where = conds.join(' AND ');
  const [cnt] = await Promise.all([first(db, `SELECT COUNT(*) n FROM assemble_orders o WHERE ${where}`, params)]);
  const total = Number(cnt?.n || 0);
  let sql = `SELECT o.*, pp.name AS parent_name, pp.sku AS parent_sku, pp.unit AS parent_unit, wh.name AS warehouse_name
    FROM assemble_orders o
    LEFT JOIN products pp ON pp.id=o.parent_product_id
    LEFT JOIN warehouses wh ON wh.id=o.warehouse_id
    WHERE ${where} ORDER BY o.id DESC`;
  const page = Math.max(1, Number(f.page) || 1), pageSize = Math.min(200, Math.max(1, Number(f.pageSize) || 50));
  sql += ` LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`;
  const rows = await all(db, sql, params);
  return { rows, total };
}

export async function getAssembleOrder(db, owner, id) {
  const o = await first(db, `SELECT o.*, pp.name AS parent_name, pp.sku AS parent_sku, pp.unit AS parent_unit, pp.cost_price AS parent_cost,
       pp.serial_tracked AS parent_serial_tracked, wh.name AS warehouse_name
    FROM assemble_orders o
    LEFT JOIN products pp ON pp.id=o.parent_product_id
    LEFT JOIN warehouses wh ON wh.id=o.warehouse_id
    WHERE o.id=? AND o.owner=?`, [id, owner]);
  if (!o) return null;
  // v3.100：回读统一走 normSerialList（列里存的是逗号分隔，不是 JSON），并透出 serial_tracked 给前端决定要不要显示选件入口
  o.parent_serial_nos = normSerialList(o.parent_serial_nos);
  o.items = await all(db, `SELECT i.*, p.name, p.sku, p.unit, p.cost_price, p.serial_tracked
    FROM assemble_items i LEFT JOIN products p ON p.id=i.product_id WHERE i.order_id=? AND i.owner=?`, [id, owner]);
  for (const it of o.items) it.serial_nos = normSerialList(it.serial_nos);
  return o;
}

export async function deleteAssembleOrder(db, owner, id) {
  const o = await first(db, `SELECT status FROM assemble_orders WHERE id=? AND owner=?`, [id, owner]);
  if (!o) return { error: 'not_found' };
  if (o.status !== 'draft') return { error: 'not_draft' };
  await db.batch([
    db.prepare(`DELETE FROM assemble_items WHERE order_id=? AND owner=?`).bind(id, owner),
    db.prepare(`DELETE FROM assemble_orders WHERE id=? AND owner=?`).bind(id, owner),
  ]);
  await bumpRevision(db, owner);
  return { ok: true };
}

/* ================= v3.100 组装/拆卸的整机件联动 =================
   BOM 形态转换此前完全不碰 product_serials：组装把子件扣掉库存、产出父件，
   但被耗用的子件还挂「在库」能被再卖一次，新产出的父件账上有 N 台却一件都选不出来；
   拆卸同理（父件被拆了，它的 SN 还挂在库）。

   方向决定每一列的含义（同一列、方向相反）：
     assemble    父件=产出的新件(登记 instock) / 子件=被耗用的旧件(instock→consumed)
     disassemble 父件=被耗用的旧件(instock→consumed) / 子件=拆出的新件(登记 instock)

   🔴 纪律与 v3.98 库存调整一致：**一律不自动认领**。BOM 只说明「用了几台」，
   不说明「用了哪几台」，替人选件会把真在库的机器误置为已耗用。
   ================================================================ */
/** 纯读校验：必须在改库存之前调用；不合法一律返回结构化 error，调用方据此 400 */
export async function planAssembleSerials(db, owner, o) {
  const isA = o.type === 'assemble';
  const wh = Number(o.warehouse_id);
  const rows = [
    { key: 'parent', productId: Number(o.parent_product_id), qty: Number(o.parent_qty),
      serialNos: o.parent_serial_nos, mode: isA ? 'produce' : 'consume' },
    ...(o.items || []).map(it => ({
      key: 'item:' + it.id, productId: Number(it.product_id), qty: Number(it.qty),
      serialNos: it.serial_nos, mode: isA ? 'consume' : 'produce',
    })),
  ];
  const consume = [], produce = [], warnings = [];
  const seen = new Set();
  for (const r of rows) {
    const p = await first(db, `SELECT id,name,serial_tracked FROM products WHERE id=? AND owner=?`, [r.productId, owner]);
    const tracked = Number(p?.serial_tracked) === 1;
    const list = normSerialList(r.serialNos);
    if (!tracked) {
      // 非追踪件却传了件 → 明确报错，别让用户以为选件生效了（沉默忽略最坑）
      if (list.length) return { error: 'serial_not_tracked', product_id: r.productId };
      continue;
    }
    const n = Math.round(r.qty);
    if (Math.abs(r.qty - n) > 0.0001) {
      warnings.push(`${p.name || ('商品#' + r.productId)} 数量 ${r.qty} 不是整数件，整机件未回写，请人工核对`);
      continue;
    }
    if (!list.length) {
      const cnt = await first(db,
        `SELECT COUNT(*) AS n FROM product_serials WHERE owner=? AND product_id=? AND warehouse_id=? AND status='instock'`,
        [owner, r.productId, wh]);
      const have = Number(cnt?.n || 0);
      warnings.push(r.mode === 'consume'
        ? `未指定序列号：${p.name || ('商品#' + r.productId)} 已耗用 ${n} 件，但${have ? `该仓仍有 ${have} 件挂「在库」` : '件状态未回写'}，这些件仍可被销售选中`
        : `未指定序列号：${p.name || ('商品#' + r.productId)} 已产出 ${n} 件，但未登记整机序列号，后续开单选不出件`);
      continue;
    }
    if (list.length !== n) return { error: 'serial_qty_mismatch', key: r.key, qty: n, got: list.length };
    for (const sn of list) {
      if (seen.has(sn)) return { error: 'serial_duplicate', sn };
      seen.add(sn);
      const row = await first(db, `SELECT * FROM product_serials WHERE owner=? AND sn=?`, [owner, sn]);
      if (r.mode === 'consume') {
        if (!row) return { error: 'serial_not_found', sn };
        if (Number(row.product_id) !== r.productId) return { error: 'serial_wrong_product', sn };
        if (row.status !== 'instock') return { error: 'serial_not_instock', sn, status: row.status };
        if (row.warehouse_id && Number(row.warehouse_id) !== wh) {
          return { error: 'serial_wrong_warehouse', sn, warehouse_id: row.warehouse_id };
        }
        consume.push({ sn, productId: r.productId });
      } else {
        if (row) return { error: 'serial_exists', sn };  // 产出的新件不能与已有 SN 撞号
        produce.push({ sn, productId: r.productId });
      }
    }
  }
  return { consume, produce, warnings, trackedRows: consume.length + produce.length };
}

/** 执行阶段：仅在库存批次已提交之后调用；耗用件走 serialTransit，产出件走 registerSerials */
export async function commitAssembleSerials(db, owner, plan, { warehouseId, ref = '', actor = '' } = {}) {
  let consumed = 0, registered = 0; const failed = [];
  for (const s of plan?.consume || []) {
    const r = await serialTransit(db, owner, {
      sn: s.sn, to: 'consumed', etype: 'consume', ref: String(ref || ''),
      warehouseId: Number(warehouseId) || undefined, actor,
      note: `组装/拆卸耗用 ${ref || ''}`.trim(),
    });
    if (r && r.error) failed.push({ sn: s.sn, msg: r.error }); else consumed++;
  }
  for (const s of plan?.produce || []) {
    const r = await registerSerials(db, owner, {
      productId: s.productId, warehouseId, snList: [s.sn], inRef: String(ref || ''),
      note: `组装/拆卸产出 ${ref || ''}`.trim(),
    }, actor);
    if (r && r.error) failed.push({ sn: s.sn, msg: r.error });
    else registered += Number(r.created || 0);
  }
  return { consumed, registered, failed };
}

// 组装/拆卸确认：按移动加权更新父子件库存，写入 stock_logs（type=assemble/disassemble）
export async function confirmAssembleOrder(db, owner, id) {
  const o = await getAssembleOrder(db, owner, id);
  if (!o) return { error: 'not_found' };
  if (o.status !== 'draft') return { error: 'already_confirmed' };
  const wh = Number(o.warehouse_id);
  const now = Date.now();
  // v3.100：纯读规划必须在任何库存写入之前 —— 库存一改就回滚不干净
  const splan = await planAssembleSerials(db, owner, o);
  if (splan.error) return splan;
  const stmts = [];
  let childCost = 0; // 组装：子件合计出库成本 = 父件入库成本
  if (o.type === 'assemble') {
    for (const it of o.items) {
      const inv = await first(db, `SELECT COALESCE(SUM(qty),0) q FROM inventory WHERE owner=? AND product_id=? AND warehouse_id=?`, [owner, it.product_id, wh]);
      if (Number(inv?.q || 0) < Number(it.qty)) {
        return { error: 'stock_not_enough', product_id: it.product_id, product_name: it.name };
      }
      childCost += Number(it.qty) * Number(it.cost_price || 0);
      stmts.push(db.prepare(`INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)
        ON CONFLICT(owner,product_id,warehouse_id) DO UPDATE SET qty=qty-?`).bind(owner, it.product_id, wh, -Number(it.qty), Number(it.qty)));
      stmts.push(db.prepare(`INSERT INTO stock_logs(owner,product_id,warehouse_id,type,qty_change,ref_id,created_at) VALUES(?,?,?,?,?,?,?)`)
        .bind(owner, it.product_id, wh, 'assemble', -Number(it.qty), id, now));
    }
    const parent = await first(db, `SELECT cost_price FROM products WHERE id=? AND owner=?`, [o.parent_product_id, owner]);
    const pinv = await first(db, `SELECT COALESCE(SUM(qty),0) q FROM inventory WHERE owner=? AND product_id=? AND warehouse_id=?`, [owner, o.parent_product_id, wh]);
    const oldQ = Number(pinv?.q || 0), oldCost = Number(parent?.cost_price || 0), addQ = Number(o.parent_qty);
    const newCost = (oldQ + addQ) > 0 ? (oldQ * oldCost + childCost) / (oldQ + addQ) : (addQ > 0 ? childCost / addQ : 0);
    stmts.push(db.prepare(`INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)
      ON CONFLICT(owner,product_id,warehouse_id) DO UPDATE SET qty=qty+?`).bind(owner, o.parent_product_id, wh, addQ, addQ));
    stmts.push(db.prepare(`UPDATE products SET cost_price=? WHERE id=? AND owner=?`).bind(newCost, o.parent_product_id, owner));
    stmts.push(db.prepare(`INSERT INTO stock_logs(owner,product_id,warehouse_id,type,qty_change,ref_id,created_at) VALUES(?,?,?,?,?,?,?)`)
      .bind(owner, o.parent_product_id, wh, 'assemble', addQ, id, now));
    stmts.push(db.prepare(`UPDATE assemble_orders SET total=? WHERE id=? AND owner=?`).bind(+childCost.toFixed(2), id, owner));
  } else {
    const pinv = await first(db, `SELECT COALESCE(SUM(qty),0) q FROM inventory WHERE owner=? AND product_id=? AND warehouse_id=?`, [owner, o.parent_product_id, wh]);
    if (Number(pinv?.q || 0) < Number(o.parent_qty)) {
      return { error: 'stock_not_enough', product_id: o.parent_product_id, product_name: o.parent_name };
    }
    stmts.push(db.prepare(`INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)
      ON CONFLICT(owner,product_id,warehouse_id) DO UPDATE SET qty=qty-?`).bind(owner, o.parent_product_id, wh, -Number(o.parent_qty), Number(o.parent_qty)));
    stmts.push(db.prepare(`INSERT INTO stock_logs(owner,product_id,warehouse_id,type,qty_change,ref_id,created_at) VALUES(?,?,?,?,?,?,?)`)
      .bind(owner, o.parent_product_id, wh, 'disassemble', -Number(o.parent_qty), id, now));
    for (const it of o.items) {
      const inv = await first(db, `SELECT COALESCE(SUM(qty),0) q FROM inventory WHERE owner=? AND product_id=? AND warehouse_id=?`, [owner, it.product_id, wh]);
      const oldQ = Number(inv?.q || 0), oldCost = Number(it.cost_price || 0), addQ = Number(it.qty);
      // 子件按自身移动加权成本入库（成本合并后保持不变，避免拆卸扰动成本价）
      const newCost = (oldQ + addQ) > 0 ? (oldQ * oldCost + addQ * oldCost) / (oldQ + addQ) : oldCost;
      stmts.push(db.prepare(`INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)
        ON CONFLICT(owner,product_id,warehouse_id) DO UPDATE SET qty=qty+?`).bind(owner, it.product_id, wh, addQ, addQ));
      stmts.push(db.prepare(`UPDATE products SET cost_price=? WHERE id=? AND owner=?`).bind(newCost, it.product_id, owner));
      stmts.push(db.prepare(`INSERT INTO stock_logs(owner,product_id,warehouse_id,type,qty_change,ref_id,created_at) VALUES(?,?,?,?,?,?,?)`)
        .bind(owner, it.product_id, wh, 'disassemble', addQ, id, now));
    }
    const pc = await first(db, `SELECT cost_price FROM products WHERE id=? AND owner=?`, [o.parent_product_id, owner]);
    stmts.push(db.prepare(`UPDATE assemble_orders SET total=? WHERE id=? AND owner=?`).bind(+(Number(o.parent_qty) * Number(pc?.cost_price || 0)).toFixed(2), id, owner));
  }
  stmts.push(db.prepare(`UPDATE assemble_orders SET status='confirmed', confirmed_at=? WHERE id=? AND owner=?`).bind(now, id, owner));
  await db.batch(stmts);
  // v3.100：库存落定之后才动整机件（耗用 → consumed，产出 → 登记 instock）
  const sres = await commitAssembleSerials(db, owner, splan, { warehouseId: wh, ref: o.code || String(id) });
  await bumpRevision(db, owner);
  const warnings = [...(splan.warnings || [])];
  if (sres.failed.length) warnings.push(`${sres.failed.length} 件整机状态回写失败，请到序列号档案人工核对`);
  return {
    ok: true,
    serials: { consumed: sres.consumed, registered: sres.registered, failed: sres.failed.length },
    warnings: warnings.length ? warnings : undefined,
  };
}

// ================= 日常收支（v3.70） =================
export async function addIncome(db, owner, d, uid) {
  const amount = +Math.max(0, Number(d.amount || 0)).toFixed(2);
  if (!amount || amount <= 0) return { error: 'amount_required' };
  const r = await run(db,
    `INSERT INTO incomes(owner,category,amount,method,party_id,note,voided,created_by,created_at)
     VALUES(?,?,?,?,?,?,0,?,?)`,
    [owner, String(d.category || '其他'), amount, String(d.method || '现金'),
     d.party_id ? Number(d.party_id) : null, String(d.note || '').slice(0, 500), uid || null, Date.now()]);
  await bumpRevision(db, owner);
  return { id: lid(r) };
}
export async function updateIncome(db, owner, id, d) {
  const ex = await first(db, `SELECT id FROM incomes WHERE id=? AND owner=?`, [id, owner]);
  if (!ex) return { error: 'not_found' };
  const amount = +Math.max(0, Number(d.amount || 0)).toFixed(2);
  if (!amount) return { error: 'amount_required' };
  await run(db, `UPDATE incomes SET category=?, amount=?, method=?, party_id=?, note=? WHERE id=? AND owner=?`,
    [String(d.category || '其他'), amount, String(d.method || '现金'),
     d.party_id ? Number(d.party_id) : null, String(d.note || '').slice(0, 500), id, owner]);
  await bumpRevision(db, owner);
  return { ok: true };
}
export async function voidIncome(db, owner, id) {
  await run(db, `UPDATE incomes SET voided=1 WHERE id=? AND owner=?`, [id, owner]);
  await bumpRevision(db, owner);
  return { ok: true };
}
export async function listIncomes(db, owner, f = {}) {
  const from = Number(f.from || 0), to = Number(f.to || Date.now());
  const conds = ['owner=?', 'created_at>=?', 'created_at<=?'];
  const params = [owner, from, to];
  if (f.category) { conds.push('category=?'); params.push(String(f.category)); }
  if (f.method) { conds.push('method=?'); params.push(String(f.method)); }
  const where = conds.join(' AND ');
  const [rows, agg] = await Promise.all([
    all(db, `SELECT i.* FROM incomes i WHERE ${where} ORDER BY i.created_at DESC, i.id DESC`, params),
    first(db, `SELECT COALESCE(SUM(amount),0) v, COUNT(*) n FROM incomes WHERE ${where} AND voided=0`, params),
  ]);
  await fillPartyNames(db, owner, rows);
  return { rows, total: Number(agg?.v || 0), count: Number(agg?.n || 0) };
}
export async function incomesByCategory(db, owner, from = 0, to = Date.now()) {
  return all(db, `SELECT category, COALESCE(SUM(amount),0) AS amount, COUNT(*) AS cnt
    FROM incomes WHERE owner=? AND voided=0 AND created_at>=? AND created_at<=?
    GROUP BY category ORDER BY amount DESC`, [owner, from, to]);
}
export async function addFundTransfer(db, owner, d, uid) {
  const amount = +Math.max(0, Number(d.amount || 0)).toFixed(2);
  if (!amount || amount <= 0) return { error: 'amount_required' };
  if (!d.from_method || !d.to_method) return { error: 'method_required' };
  if (d.from_method === d.to_method) return { error: 'same_method' };
  const r = await run(db,
    `INSERT INTO fund_transfers(owner,from_method,to_method,amount,note,voided,created_by,created_at)
     VALUES(?,?,?,?,?,0,?,?)`,
    [owner, String(d.from_method), String(d.to_method), amount, String(d.note || '').slice(0, 500), uid || null, Date.now()]);
  await bumpRevision(db, owner);
  return { id: lid(r) };
}
export async function listFundTransfers(db, owner, f = {}) {
  const from = Number(f.from || 0), to = Number(f.to || Date.now());
  const rows = await all(db, `SELECT * FROM fund_transfers WHERE owner=? AND created_at>=? AND created_at<=?
    ORDER BY created_at DESC, id DESC`, [owner, from, to]);
  return { rows, total: rows.filter(r => !r.voided).reduce((s, r) => s + Number(r.amount || 0), 0) };
}
export async function voidFundTransfer(db, owner, id) {
  await run(db, `UPDATE fund_transfers SET voided=1 WHERE id=? AND owner=?`, [id, owner]);
  await bumpRevision(db, owner);
  return { ok: true };
}

// ================= 批量导入（v3.70） =================
// 商品批量导入：rows=[{sku,name,cost_price,sale_price,retail_price,wholesale_price,min_sale_price,safety_stock,max_stock,unit,barcode,spec,category_id,note}]
export async function bulkImportProducts(db, owner, rows) {
  if (!Array.isArray(rows) || !rows.length) return { error: 'rows_empty' };
  let imported = 0;
  const errors = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i] || {};
    if (!String(row.name || '').trim()) { errors.push({ row: i + 2, msg: '缺少商品名称' }); continue; }
    try {
      const id = await createProduct(db, owner, {
        sku: row.sku, name: String(row.name).trim(), category_id: row.category_id,
        spec: row.spec, unit: row.unit || '个', cost_price: row.cost_price, sale_price: row.sale_price,
        retail_price: row.retail_price, wholesale_price: row.wholesale_price, min_sale_price: row.min_sale_price,
        safety_stock: row.safety_stock, max_stock: row.max_stock, barcode: row.barcode, note: row.note,
      });
      if (id && typeof id === 'object' && id.error) { errors.push({ row: i + 2, msg: id.error }); continue; }
      imported++;
    } catch (e) { errors.push({ row: i + 2, msg: e.message }); }
  }
  return { ok: true, imported, failed: errors.length, errors };
}
// 客户/供应商批量导入：rows=[{name,contact,phone,note,address,tier_id}]
// v3.86 往来单位导入类型归一（单一真相源）。
// 前端 UI/模板用单数 customer/supplier，物理表与后端历史校验用复数
// customers/suppliers；两侧错配时旧实现会静默把供应商写进 customers 表。
export function normalizePartyTable(v) {
  const s = String(v == null ? '' : v).trim().toLowerCase();
  if (s === 'customer' || s === 'customers') return 'customers';
  if (s === 'supplier' || s === 'suppliers') return 'suppliers';
  return null;
}
export async function bulkImportParties(db, owner, table, rows) {
  const t = normalizePartyTable(table);
  if (!t) return { error: 'table_invalid' };
  if (!Array.isArray(rows) || !rows.length) return { error: 'rows_empty' };
  let imported = 0;
  const errors = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i] || {};
    if (!String(row.name || '').trim()) { errors.push({ row: i + 2, msg: '缺少名称' }); continue; }
    try {
      const id = await createParty(db, t, owner, {
        name: String(row.name).trim(), contact: row.contact, phone: row.phone, note: row.note, address: row.address, tier_id: row.tier_id,
      });
      if (id && typeof id === 'object' && id.error) { errors.push({ row: i + 2, msg: id.error }); continue; }
      imported++;
    } catch (e) { errors.push({ row: i + 2, msg: e.message }); }
  }
  return { ok: true, imported, failed: errors.length, errors };
}

// ============================================================================
// v3.71 会员营销：档案 / 积分 / 储值 / 优惠券 / 消费记录
// ----------------------------------------------------------------------------
export async function listMembers(db, owner, { keyword = '', limit = 200 } = {}) {
  let sql = `SELECT * FROM members WHERE owner=?`;
  const args = [owner];
  if (keyword) { sql += ` AND (name LIKE ? OR phone LIKE ?)`; args.push(`%${keyword}%`, `%${keyword}%`); }
  sql += ` ORDER BY id DESC LIMIT ?`;
  args.push(Math.min(limit || 200, 500));
  const rows = await all(db, sql, args);
  for (const m of rows) {
    const c = await first(db,
      `SELECT COUNT(*) AS cnt, COALESCE(SUM(total),0) AS total_spent, COALESCE(SUM(points_earned),0) AS total_points
       FROM sales_orders WHERE owner=? AND member_id=? AND status='confirmed'`, [owner, m.id]);
    m.order_count = c?.cnt || 0;
    m.total_spent = +(c?.total_spent || 0);
    m.total_points = +(c?.total_points || 0);
  }
  return rows;
}
export async function getMember(db, owner, id) {
  return first(db, `SELECT * FROM members WHERE id=? AND owner=?`, [id, owner]);
}
export async function createMember(db, owner, { name, phone = '', level = '普通会员', points = 0, balance = 0, note = '' }) {
  const nm = String(name || '').trim();
  if (!nm) return { error: 'name_required' };
  const id = lid(await run(db,
    `INSERT INTO members(owner,name,phone,level,points,balance,note,created_at) VALUES(?,?,?,?,?,?,?,?)`,
    [owner, nm, String(phone || '').trim(), String(level || '普通会员'),
     Number(points || 0), Number(balance || 0), String(note || '').trim(), Date.now()]));
  if (Number(points || 0) > 0) {
    await run(db, `INSERT INTO member_points_log(owner,member_id,change,reason,ref_type,created_at) VALUES(?,?,?,?,?,?)`,
      [owner, id, Number(points), '期初积分', 'manual', Date.now()]);
  }
  await bumpRevision(db, owner);
  return { ok: true, id, code: 'MB' + id };
}
export async function updateMember(db, owner, id, data) {
  const o = await getMember(db, owner, id);
  if (!o) return { error: 'not_found' };
  await run(db, `UPDATE members SET name=?, phone=?, level=?, note=? WHERE id=? AND owner=?`,
    [String(data.name ?? o.name).trim(), String(data.phone ?? o.phone).trim(),
     String(data.level ?? o.level), String(data.note ?? o.note).trim(), id, owner]);
  await bumpRevision(db, owner);
  return { ok: true };
}
// 删除会员：有消费/充值记录、有未核销券或储值余额未清零时禁止（前端二次确认后才可到达）
export async function deleteMember(db, owner, id) {
  const o = await getMember(db, owner, id);
  if (!o) return { error: 'not_found' };
  const c  = await first(db, `SELECT COUNT(*) AS n FROM sales_orders WHERE owner=? AND member_id=?`, [owner, id]);
  const b  = await first(db, `SELECT COUNT(*) AS n FROM member_recharges WHERE member_id=?`, [id]);
  const co = await first(db, `SELECT COUNT(*) AS n FROM coupons WHERE member_id=? AND status='active'`, [id]);
  if ((c?.n || 0) > 0 || (b?.n || 0) > 0 || (co?.n || 0) > 0 || Number(o.balance || 0) > 0)
    return { error: 'member_in_use' };
  await db.batch([
    db.prepare(`DELETE FROM members WHERE id=? AND owner=?`).bind(id, owner),
    db.prepare(`DELETE FROM member_points_log WHERE member_id=?`).bind(id),
    db.prepare(`DELETE FROM member_recharges WHERE member_id=?`).bind(id),
    db.prepare(`DELETE FROM coupons WHERE member_id=?`).bind(id),
  ]);
  await bumpRevision(db, owner);
  return { ok: true };
}
export async function rechargeMember(db, owner, id, { amount, method = '现金', note = '' }) {
  const amt = Number(amount || 0);
  if (!(amt > 0)) return { error: 'amount_required' };
  const o = await getMember(db, owner, id);
  if (!o) return { error: 'not_found' };
  const now = Date.now();
  await db.batch([
    db.prepare(`INSERT INTO member_recharges(owner,member_id,amount,method,note,created_at) VALUES(?,?,?,?,?,?)`)
      .bind(owner, id, amt, String(method || '现金'), String(note || ''), now),
    db.prepare(`UPDATE members SET balance = balance + ? WHERE id=? AND owner=?`).bind(amt, id, owner),
  ]);
  await bumpRevision(db, owner);
  return { ok: true, amount: amt, balance: +(Number(o.balance) + amt) };
}
export async function adjustMemberPoints(db, owner, id, { change, reason = '' }) {
  const ch = Number(change || 0);
  if (!ch) return { error: 'change_required' };
  const o = await getMember(db, owner, id);
  if (!o) return { error: 'not_found' };
  if (ch < 0 && Number(o.points) + ch < 0) return { error: 'points_insufficient', points: o.points };
  await db.batch([
    db.prepare(`INSERT INTO member_points_log(owner,member_id,change,reason,ref_type,created_at) VALUES(?,?,?,?,?,?)`)
      .bind(owner, id, ch, String(reason || '手工调整'), 'manual', Date.now()),
    db.prepare(`UPDATE members SET points = points + ? WHERE id=? AND owner=?`).bind(ch, id, owner),
  ]);
  await bumpRevision(db, owner);
  return { ok: true, points: +(Number(o.points) + ch) };
}
export async function listMemberPointsLog(db, owner, member_id, limit = 100) {
  return all(db, `SELECT * FROM member_points_log WHERE member_id=? AND owner=? ORDER BY id DESC LIMIT ?`,
    [member_id, owner, Math.min(limit || 100, 500)]);
}
export async function listMemberRecharges(db, owner, member_id, limit = 100) {
  return all(db, `SELECT * FROM member_recharges WHERE member_id=? AND owner=? ORDER BY id DESC LIMIT ?`,
    [member_id, owner, Math.min(limit || 100, 500)]);
}
export async function listMemberConsumes(db, owner, member_id, limit = 50) {
  return all(db,
    `SELECT so.id, so.code, so.total, so.discount_value, so.points_discount, so.balance_paid,
            so.coupon_discount, so.points_earned, so.pay_method, so.status, so.created_at,
            so.salesperson_emp_id, e.name AS salesperson_name
     FROM sales_orders so
     LEFT JOIN employees e ON e.id=so.salesperson_emp_id
     WHERE so.owner=? AND so.member_id=? AND so.status='confirmed'
     ORDER BY so.id DESC LIMIT ?`, [owner, member_id, Math.min(limit || 50, 200)]);
}
// ---- 优惠券（满减券：threshold 满 X 减 value）----
export async function listCoupons(db, owner, { status = '', member_id = 0, limit = 200 } = {}) {
  let sql = `SELECT c.*, m.name AS member_name FROM coupons c LEFT JOIN members m ON m.id=c.member_id WHERE c.owner=?`;
  const args = [owner];
  if (status) { sql += ` AND c.status=?`; args.push(status); }
  if (member_id) { sql += ` AND c.member_id=?`; args.push(member_id); }
  sql += ` ORDER BY c.id DESC LIMIT ?`;
  args.push(Math.min(limit || 200, 500));
  return all(db, sql, args);
}
export async function issueCoupon(db, owner, { member_id, title = '', threshold = 0, value = 0, note = '' }) {
  const m = await getMember(db, owner, member_id);
  if (!m) return { error: 'member_not_found' };
  if (!(Number(value || 0) > 0)) return { error: 'value_required' };
  const ttl = String(title || '').trim() || `满${Number(threshold || 0)}减${Number(value)}`;
  const id = lid(await run(db,
    `INSERT INTO coupons(owner,member_id,title,kind,threshold,value,status,issued_at,note) VALUES(?,?,?,?,?,?,?,?,?)`,
    [owner, member_id, ttl, 'full_reduce', Number(threshold || 0), Number(value), 'active', Date.now(), String(note || '').trim()]));
  await bumpRevision(db, owner);
  return { ok: true, id };
}
export async function voidCoupon(db, owner, id) {
  const c = await first(db, `SELECT * FROM coupons WHERE id=? AND owner=?`, [id, owner]);
  if (!c) return { error: 'not_found' };
  if (c.status !== 'active') return { error: 'not_active' };
  await run(db, `UPDATE coupons SET status='void' WHERE id=? AND owner=?`, [id, owner]);
  await bumpRevision(db, owner);
  return { ok: true };
}

// ============================================================================
// v3.71 零售收银 POS：购物车 → 会员/券/积分/储值 → 收款 → 销售单+扣库存
// ----------------------------------------------------------------------------
const POS_POINTS_PER_YUAN = 1;    // 消费 1 元 = 1 积分
const POS_POINTS_RATE     = 100;  // 100 积分 = 1 元抵扣
function posMethodName(m) {
  return { cash: '现金', wechat: '微信', alipay: '支付宝', bank: '银行卡' }[m] || m || '现金';
}
export async function createPosSale(db, owner, {
  warehouse_id, items, member_id = null, pay_method = 'cash',
  coupon_id = null, points_use = 0, balance_use = 0,
  salesperson_emp_id = null, commission_rate = 0, note = '',
} = {}) {
  if (!warehouse_id) return { error: 'warehouse_required' };
  if (!Array.isArray(items) || !items.length) return { error: 'items_required' };
  const wh = await first(db, `SELECT id FROM warehouses WHERE id=? AND owner=?`, [warehouse_id, owner]);
  if (!wh) return { error: 'bad_warehouse' };
  let member = null;
  if (member_id) {
    member = await getMember(db, owner, member_id);
    if (!member) return { error: 'member_not_found' };
    if (Number(balance_use || 0) > Number(member.balance || 0)) return { error: 'balance_insufficient', balance: member.balance };
    if (Number(points_use || 0) > Number(member.points || 0)) return { error: 'points_insufficient', points: member.points };
  } else {
    points_use = 0; balance_use = 0; coupon_id = null;
  }
  let coupon = null;
  if (coupon_id) {
    coupon = await first(db, `SELECT * FROM coupons WHERE id=? AND owner=? AND member_id=?`, [coupon_id, owner, member_id]);
    if (!coupon) return { error: 'coupon_not_found' };
    if (coupon.status !== 'active') return { error: 'coupon_not_active' };
  }
  // 金额计算：明细合计 → 券满减 → 积分抵扣(100分=1元) → 储值支付 → 实收
  let subtotal = 0;
  for (const it of items) subtotal += Number(it.price || 0) * Number(it.qty || 0);
  subtotal = +subtotal.toFixed(2);
  const coupon_discount = (coupon && subtotal >= Number(coupon.threshold || 0)) ? +Math.min(Number(coupon.value || 0), subtotal).toFixed(2) : 0;
  const points_discount = +Math.min(Number(points_use || 0) / POS_POINTS_RATE, Math.max(0, subtotal - coupon_discount)).toFixed(2);
  const discount_value  = +(coupon_discount + points_discount).toFixed(2);
  const balance_paid    = +Math.min(Number(balance_use || 0), Math.max(0, subtotal - discount_value)).toFixed(2);
  const payable         = +(subtotal - discount_value - balance_paid).toFixed(2);
  const points_earned   = Math.floor(payable * POS_POINTS_PER_YUAN);
  const commission_amount = Number(commission_rate || 0) > 0 ? +(payable * Number(commission_rate) / 100).toFixed(2) : 0;
  let maker_name = '';
  if (salesperson_emp_id) {
    const emp = await first(db, `SELECT name FROM employees WHERE id=? AND owner=?`, [salesperson_emp_id, owner]);
    maker_name = emp?.name || '';
  }
  const saleId = await createSale(db, owner, {
    warehouse_id, note: note || '零售收银',
    member_id, points_earned, points_used: Number(points_use || 0), points_discount,
    balance_paid, coupon_id, coupon_discount,
    salesperson_emp_id, commission_rate: Number(commission_rate || 0), commission_amount,
    maker_emp_id: salesperson_emp_id, maker_name,
    discount_type: 'amount', discount_value,
  }, items);
  if (saleId && typeof saleId === 'object' && saleId.error) return saleId;
  // 确认扣库存（负库存策略跟随账套设置，不强制放行）
  const cf = await confirmSale(db, owner, saleId, { force: false });
  if (cf && cf.error) {
    // v3.95：确认失败时单据**仍是 draft**，cancelSale 只收 confirmed（返回 not_confirmed）
    // ⇒ 每失败一次就在销售列表留一张草稿脏单（收银台反复卖追踪件会堆一片）。
    // 草稿只能 deleteDraft 真删；已确认的（下面支付失败分支）才走 cancelSale 留痕。
    const cur = await first(db, `SELECT status FROM sales_orders WHERE id=? AND owner=?`, [saleId, owner]);
    if (cur && cur.status === 'draft') await deleteDraft(db, owner, { ref_type: 'sale', ref_id: saleId });
    else await cancelSale(db, owner, saleId);
    return cf;
  }
  // v3.82：POS 零售当场交货，确认扣库存后即标记已出库；否则 shipped_at 恒 NULL，
  // pickingCandidates 会把它当「待配货」列进配货单，造成同一批货二次出库记录。
  await run(db, `UPDATE sales_orders SET shipped_at=? WHERE id=? AND owner=?`, [Date.now(), saleId, owner]);
  const sale = await getSale(db, saleId, owner);
  // 收款：储值支付 + 实收分别过 payments，保证 settle=total、欠款为 0
  if (balance_paid > 0) {
    const pm = await createPayment(db, owner, { dir: 'receive', order_kind: 'sale', order_id: saleId, amount: balance_paid, method: '储值支付', note: '零售收银' });
    if (pm.error) { await cancelSale(db, owner, saleId); return pm; }
  }
  if (payable > 0) {
    const pm = await createPayment(db, owner, { dir: 'receive', order_kind: 'sale', order_id: saleId, amount: payable, method: posMethodName(pay_method), note: '零售收银' });
    if (pm.error) { await cancelSale(db, owner, saleId); return pm; }
  }
  // 会员账务：积分入账 + 积分抵扣扣减 + 储值扣减 + 券核销
  if (member) {
    const stmts = [];
    if (points_earned > 0)
      stmts.push(db.prepare(`INSERT INTO member_points_log(owner,member_id,change,reason,ref_type,ref_id,created_at) VALUES(?,?,?,?,?,?,?)`)
        .bind(owner, member_id, points_earned, '消费积分', 'consume', saleId, Date.now()));
    if (Number(points_use || 0) > 0)
      stmts.push(db.prepare(`INSERT INTO member_points_log(owner,member_id,change,reason,ref_type,ref_id,created_at) VALUES(?,?,?,?,?,?,?)`)
        .bind(owner, member_id, -Number(points_use), '积分抵扣', 'used', saleId, Date.now()));
    stmts.push(db.prepare(`UPDATE members SET points = points + ? - ? WHERE id=? AND owner=?`)
      .bind(points_earned, Number(points_use || 0), member_id, owner));
    if (balance_paid > 0)
      stmts.push(db.prepare(`UPDATE members SET balance = balance - ? WHERE id=? AND owner=?`)
        .bind(balance_paid, member_id, owner));
    if (coupon)
      stmts.push(db.prepare(`UPDATE coupons SET status='used', used_at=?, ref_sale_id=? WHERE id=? AND owner=?`)
        .bind(Date.now(), saleId, coupon.id, owner));
    await db.batch(stmts);
  }
  await bumpRevision(db, owner);
  return { ok: true, id: saleId, code: sale?.code, subtotal, discount_value, coupon_discount, points_discount, balance_paid, payable, points_earned, pay_method };
}

// ============================================================================
// v3.71 借入借出：登记即生效库存（借入+库存 / 借出-库存），归还/作废反向回写
// ----------------------------------------------------------------------------
export async function listBorrowOrders(db, owner, { status = '', kind = '', page = 1, pageSize = 30 } = {}) {
  let sql = `SELECT bo.*, w.name AS warehouse_name FROM borrow_orders bo
             LEFT JOIN warehouses w ON w.id=bo.warehouse_id WHERE bo.owner=?`;
  const args = [owner];
  if (status) { sql += ` AND bo.status=?`; args.push(status); }
  if (kind) { sql += ` AND bo.kind=?`; args.push(kind); }
  sql += ` ORDER BY bo.id DESC LIMIT ? OFFSET ?`;
  args.push(pageSize, (page - 1) * pageSize);
  const rows = await all(db, sql, args);
  for (const o of rows) o.items = await getBorrowItems(db, o.id);
  return { rows, page, pageSize };
}
export async function getBorrowOrder(db, owner, id) {
  return first(db, `SELECT * FROM borrow_orders WHERE id=? AND owner=?`, [id, owner]);
}
export async function getBorrowItems(db, orderId) {
  return all(db, `SELECT * FROM borrow_items WHERE order_id=? ORDER BY id`, [orderId]);
}
/**
 * v3.96 借出/借入的序列号规划 —— **纯读校验，必须在动库存之前**（同 v3.93 退货口径：
 * 校验不过就一分库存都不许动）。返回 { plan } 或 { error }。
 *
 * 借出(out)：件必须在我方仓、状态在库。显式指定优先并**严格校验**；未指定时按先入先出
 *   代选（同 v3.92 调拨）并打 auto 标记 —— 代选是近似归属，必须在回执里明说让人核对。
 * 借入(in)：件本来不在我方库，只有指定了 SN 才登记（不指定就只动库存并告警）。
 */
async function planBorrowSerials(db, owner, { kind, warehouseId, items }) {
  const plan = [];
  for (const it of items || []) {
    const pid = Number(it.product_id) || 0;
    const qty = Number(it.qty) || 0;
    if (!pid || qty <= 0) continue;
    const p = await first(db, `SELECT serial_tracked FROM products WHERE id=? AND owner=?`, [pid, owner]);
    if (!p || Number(p.serial_tracked) !== 1) continue;   // 未启用序列号 → 原路径，零影响
    const list = [...new Set(normSerialList(it.serial_nos))];
    if (kind === 'in') {
      if (!list.length) { plan.push({ productId: pid, qty, rows: [], sns: [], mode: 'none', shortage: qty }); continue; }
      if (list.length !== qty) return { error: 'serial_qty_mismatch', product_id: pid, qty, got: list.length };
      // 🔴 已存在的 SN 必须剔除：registerSerials 遇到重复会静默跳过，
      // 但我们若把它记到这一行上，归还时就会把「我方真在库的件」误置为已退回（比不登记糟得多）
      const fresh = [], dup = [];
      for (const sn of list) {
        const row = await first(db, `SELECT id FROM product_serials WHERE owner=? AND sn=?`, [owner, sn]);
        if (row) dup.push(sn); else fresh.push(sn);
      }
      plan.push({ productId: pid, qty, rows: [], sns: fresh, dup, mode: 'register' });
      continue;
    }
    if (list.length) {
      if (list.length !== qty) return { error: 'serial_qty_mismatch', product_id: pid, qty, got: list.length };
      const picked = [];
      for (const sn of list) {
        const row = await first(db,
          `SELECT id, sn, product_id, status, warehouse_id FROM product_serials WHERE owner=? AND sn=?`, [owner, sn]);
        if (!row) return { error: 'serial_not_found', product_id: pid, sn };
        if (Number(row.product_id) !== pid) return { error: 'serial_wrong_product', product_id: pid, sn };
        if (row.status !== 'instock') return { error: 'serial_not_instock', product_id: pid, sn, status: row.status };
        // 串仓拦截：件有仓且与借出仓不同 → 不许借出（否则源仓还挂着它，销售时被判串仓）
        if (row.warehouse_id && Number(row.warehouse_id) !== Number(warehouseId)) {
          return { error: 'serial_wrong_warehouse', product_id: pid, sn, warehouse_id: row.warehouse_id };
        }
        picked.push(row);
      }
      plan.push({ productId: pid, qty, rows: picked, sns: picked.map((r) => r.sn), mode: 'explicit' });
      continue;
    }
    // 未指定：先入先出代选（含老数据无仓件兜底，同 moveSerialsWarehouse）
    let rows = await all(db,
      `SELECT id, sn FROM product_serials
        WHERE owner=? AND product_id=? AND status='instock' AND warehouse_id=?
        ORDER BY in_at ASC, id ASC LIMIT ?`, [owner, pid, warehouseId, qty]);
    if (rows.length < qty) {
      const orphans = await all(db,
        `SELECT id, sn FROM product_serials
          WHERE owner=? AND product_id=? AND status='instock' AND warehouse_id IS NULL
          ORDER BY in_at ASC, id ASC LIMIT ?`, [owner, pid, qty - rows.length]);
      rows = rows.concat(orphans);
    }
    plan.push({ productId: pid, qty, rows, sns: rows.map((r) => r.sn), mode: 'auto', shortage: Math.max(0, qty - rows.length) });
  }
  return { plan };
}

/** 规划落地：借出件 instock→lent；借入件按登记口径新建为在库（in_ref=借用单号）。 */
async function commitBorrowSerials(db, owner, { kind, orderId, warehouseId, plan, actor = '' }) {
  const out = { lent: 0, registered: 0, shortage: 0, auto: 0, dup: 0, sns: [] };
  for (const p of plan || []) {
    if (p.mode === 'none') { out.shortage += p.shortage || 0; continue; }
    if (p.mode === 'register') {
      out.dup += (p.dup || []).length;
      if (!(p.sns || []).length) continue;
      const pv = await first(db, `SELECT warranty_months FROM products WHERE id=? AND owner=?`, [p.productId, owner]);
      const r = await registerSerials(db, owner, {
        productId: p.productId, warehouseId,
        warrantyMonths: Number(pv?.warranty_months || 0),
        snList: p.sns, inRef: 'B' + orderId, note: '借入',
      }, actor);
      if (r && r.error) return { error: r.error, product_id: p.productId };
      out.registered += Number(r.created || 0);
      out.sns.push(...p.sns);
      continue;
    }
    for (const row of p.rows || []) {
      await run(db, `UPDATE product_serials SET status='lent', updated_at=? WHERE owner=? AND id=?`,
        [Date.now(), owner, row.id]);
      await logSerialEvent(db, owner, {
        serialId: row.id, sn: row.sn, etype: 'borrow_out', ref: 'B' + orderId,
        from: 'instock', to: 'lent', warehouseId, actor,
        note: p.mode === 'auto' ? '借出（系统按先入先出代选，请核对实物）' : '借出',
      });
      out.lent++;
    }
    if (p.mode === 'auto') out.auto++;
    out.shortage += p.shortage || 0;
    out.sns.push(...p.sns);
  }
  return out;
}

/**
 * 归还/作废时释放某一行挂着的件：借出→回在库；借入→置已退回。
 * 按先入先出弹出前 qty 个（该行的 serial_nos 就是「仍在外的」清单），余下的留在行上。
 * 件不存在或状态对不上 → 跳过并计入 unverified，**绝不硬改**（乱改状态比不改更糟）。
 */
async function releaseBorrowSerials(db, owner, { kind, orderId, item, qty, warehouseId, actor = '', note = '' }) {
  const all1 = normSerialList(item.serial_nos);
  const take = Math.min(all1.length, Math.max(0, Number(qty) || 0));
  const used = all1.slice(0, take), rest = all1.slice(take);
  const to = kind === 'in' ? 'returned' : 'instock';
  const expect = kind === 'in' ? 'instock' : 'lent';
  let released = 0;
  const skipped = [];
  for (const sn of used) {
    const row = await first(db, `SELECT id, sn, status FROM product_serials WHERE owner=? AND sn=?`, [owner, sn]);
    if (!row || row.status !== expect) { skipped.push(sn); continue; }
    await run(db, `UPDATE product_serials SET status=?, updated_at=? WHERE owner=? AND id=?`,
      [to, Date.now(), owner, row.id]);
    await logSerialEvent(db, owner, {
      serialId: row.id, sn, etype: kind === 'in' ? 'borrow_in_return' : 'borrow_out_return',
      ref: 'B' + orderId, from: expect, to, warehouseId, actor, note: note || (kind === 'in' ? '借入归还' : '借出归还'),
    });
    released++;
  }
  // 没释放掉的（件缺失 / 状态对不上）继续挂在行上，别让账更糊
  const remainList = skipped.concat(rest);
  if (take > 0) {
    await run(db, `UPDATE borrow_items SET serial_nos=? WHERE id=?`, [remainList.join(','), item.id]);
  }
  return { released, unverified: skipped.length, remaining: remainList.length };
}

export async function createBorrowOrder(db, owner, { kind = 'out', warehouse_id, party_name = '', party_phone = '', note = '', created_by = '' }, items) {
  if (kind !== 'in' && kind !== 'out') return { error: 'bad_kind' };
  if (!warehouse_id) return { error: 'warehouse_required' };
  if (!Array.isArray(items) || !items.length) return { error: 'items_required' };
  const wh = await first(db, `SELECT id FROM warehouses WHERE id=? AND owner=?`, [warehouse_id, owner]);
  if (!wh) return { error: 'bad_warehouse' };
  const badRef = await assertItemRefs(db, owner, items, [['products', 'product_id', '商品']]);
  if (badRef) return badRef;
  // v3.96 序列号规划必须在动库存之前：不合法就一分库存都不动（同退货口径）
  const pl = await planBorrowSerials(db, owner, { kind, warehouseId: warehouse_id, items });
  if (pl.error) return pl;
  const now = Date.now();
  let total_qty = 0;
  const orderId = lid(await run(db,
    `INSERT INTO borrow_orders(owner,kind,warehouse_id,party_name,party_phone,status,total_qty,returned_qty,note,created_by,created_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
    [owner, kind, warehouse_id, String(party_name || '').trim(), String(party_phone || '').trim(),
     'open', 0, 0, String(note || '').trim(), String(created_by || '').trim(), now]));
  const stmts = [];
  for (const it of items) {
    const p = await first(db, `SELECT name, unit FROM products WHERE id=? AND owner=?`, [it.product_id, owner]);
    if (!p) continue;
    const qty = Number(it.qty || 0);
    if (!(qty > 0)) continue;
    total_qty += qty;
    // 该行在外的件 = 规划结果里的件（借出=已选定件；借入=本次登记的件）
    const planned = (pl.plan || []).find((x) => Number(x.productId) === Number(it.product_id));
    const sns = planned ? planned.sns.join(',') : '';
    stmts.push(db.prepare(
      `INSERT INTO borrow_items(owner,order_id,product_id,product_name,unit,qty,returned_qty,serial_nos,created_at) VALUES(?,?,?,?,?,?,?,?,?)`)
      .bind(owner, orderId, it.product_id, p.name, p.unit || '', qty, 0, sns, now));
  }
  if (!total_qty) { await run(db, `DELETE FROM borrow_orders WHERE id=?`, [orderId]); return { error: 'items_required' }; }
  stmts.push(db.prepare(`UPDATE borrow_orders SET total_qty=? WHERE id=?`).bind(total_qty, orderId));
  for (const it of items) {
    const qty = Number(it.qty || 0);
    if (!(qty > 0)) continue;
    const sign = kind === 'in' ? qty : -qty; // 借入 → 库存+ ; 借出 → 库存-
    stmts.push(db.prepare(
      `INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)
       ON CONFLICT(owner,product_id,warehouse_id) DO UPDATE SET qty = qty + ?`)
      .bind(owner, it.product_id, warehouse_id, sign, sign));
    stmts.push(db.prepare(
      `INSERT INTO stock_logs(owner,product_id,warehouse_id,type,qty_change,ref_id,created_at) VALUES(?,?,?,?,?,?,?)`)
      .bind(owner, it.product_id, warehouse_id, kind === 'in' ? 'borrow_in' : 'borrow_out', sign, orderId, now));
  }
  await db.batch(stmts);
  // 库存已动，落实件状态（借出→借出；借入→登记为在库）
  const ser = await commitBorrowSerials(db, owner, { kind, orderId, warehouseId: warehouse_id, plan: pl.plan, actor: created_by });
  await bumpRevision(db, owner);
  const warnings = [];
  if (ser.error) warnings.push({ code: ser.error, product_id: ser.product_id });
  // 代选是近似归属，必须明说让人核对（不阻断单据：货已经实际搬走了）
  if (Number(ser.auto) > 0) warnings.push({ code: 'serial_auto_picked', count: Number(ser.auto) });
  if (Number(ser.shortage) > 0) warnings.push({ code: 'serial_shortage', count: Number(ser.shortage) });
  if (Number(ser.dup) > 0) warnings.push({ code: 'serial_exists', count: Number(ser.dup) });
  return {
    ok: true, id: orderId, kind, total_qty,
    serials: { lent: Number(ser.lent) || 0, registered: Number(ser.registered) || 0, shortage: Number(ser.shortage) || 0, auto: Number(ser.auto) || 0, dup: Number(ser.dup) || 0, sns: ser.sns || [] },
    warnings: warnings.length ? warnings : undefined,
  };
}
// 归还：借出归还 → 库存+ ; 借入归还 → 库存-。
// v3.82：不传 items = 整单一次性归还（旧行为，前端零改动）；传 items=[{product_id,qty}]
// = 按项部分归还，未还完保持 open，使 deleteBorrowOrder 的 partially_returned 分支真正可达。
export async function returnBorrowOrder(db, owner, id, partialItems = null) {
  const o = await getBorrowOrder(db, owner, id);
  if (!o) return { error: 'not_found' };
  if (o.status === 'closed') return { error: 'already_closed' };
  const items = await getBorrowItems(db, id);
  if (!items.length) return { error: 'no_items' };
  const now = Date.now();
  const stmts = [];
  const partial = Array.isArray(partialItems) && partialItems.length > 0;
  const byPid = new Map();
  if (partial) for (const x of partialItems) {
    const k = Number(x.product_id);
    if (k) byPid.set(k, (byPid.get(k) || 0) + Number(x.qty || 0));
  }
  let returnedTotal = 0, allReturned = true;
  const releases = [];   // v3.96 待释放的件（库存批处理之后再做，避免批内批外混写）
  for (const it of items) {
    const remain = Number(it.qty) - Number(it.returned_qty);
    if (remain <= 0) continue;
    const qty = Math.min(remain, partial ? Math.max(0, byPid.get(Number(it.product_id)) || 0) : remain);
    if (!(qty > 0)) { allReturned = false; continue; }
    const sign = o.kind === 'in' ? -qty : qty;
    stmts.push(db.prepare(
      `INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)
       ON CONFLICT(owner,product_id,warehouse_id) DO UPDATE SET qty = qty + ?`)
      .bind(owner, it.product_id, o.warehouse_id, sign, sign));
    stmts.push(db.prepare(
      `INSERT INTO stock_logs(owner,product_id,warehouse_id,type,qty_change,ref_id,created_at) VALUES(?,?,?,?,?,?,?)`)
      .bind(owner, it.product_id, o.warehouse_id, o.kind === 'in' ? 'borrow_in_return' : 'borrow_out_return', sign, id, now));
    stmts.push(db.prepare(`UPDATE borrow_items SET returned_qty = returned_qty + ? WHERE id=?`).bind(qty, it.id));
    releases.push({ item: it, qty });
    returnedTotal += qty;
    if (qty < remain) allReturned = false;
  }
  if (!returnedTotal) return { error: 'nothing_to_return' };
  stmts.push(db.prepare(`UPDATE borrow_orders SET status=?, returned_qty=returned_qty+?, returned_at=? WHERE id=? AND owner=?`)
    .bind(allReturned ? 'closed' : 'open', returnedTotal, allReturned ? now : null, id, owner));
  await db.batch(stmts);
  // v3.96 借出归还 → 件回在库（可再售）；借入归还 → 件置已退回
  let serReleased = 0, serUnverified = 0;
  for (const r of releases) {
    const x = await releaseBorrowSerials(db, owner, {
      kind: o.kind, orderId: id, item: r.item, qty: r.qty,
      warehouseId: o.warehouse_id, actor: '', note: o.kind === 'in' ? '借入归还' : '借出归还',
    });
    serReleased += x.released; serUnverified += x.unverified;
  }
  await bumpRevision(db, owner);
  const warnings = [];
  if (serUnverified > 0) warnings.push({ code: 'serial_unverified', count: serUnverified });
  return { ok: true, returned_qty: returnedTotal, closed: allReturned, serials: { released: serReleased, unverified: serUnverified }, warnings: warnings.length ? warnings : undefined };
}
// 删除/作废借入借出单：仅 open 且未部分归还；反向冲销库存
export async function deleteBorrowOrder(db, owner, id) {
  const o = await getBorrowOrder(db, owner, id);
  if (!o) return { error: 'not_found' };
  if (o.status === 'closed') return { error: 'already_closed' };
  const items = await getBorrowItems(db, id);
  const now = Date.now();
  const stmts = [];
  for (const it of items) {
    if (Number(it.returned_qty) > 0) return { error: 'partially_returned' };
    const sign = o.kind === 'in' ? -Number(it.qty) : Number(it.qty); // 撤销登记：借入- / 借出+
    stmts.push(db.prepare(
      `INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)
       ON CONFLICT(owner,product_id,warehouse_id) DO UPDATE SET qty = qty + ?`)
      .bind(owner, it.product_id, o.warehouse_id, sign, sign));
    stmts.push(db.prepare(
      `INSERT INTO stock_logs(owner,product_id,warehouse_id,type,qty_change,ref_id,created_at) VALUES(?,?,?,?,?,?,?)`)
      .bind(owner, it.product_id, o.warehouse_id, 'borrow_cancel', sign, id, now));
  }
  stmts.push(db.prepare(`DELETE FROM borrow_items WHERE order_id=?`).bind(id));
  stmts.push(db.prepare(`DELETE FROM borrow_orders WHERE id=? AND owner=?`).bind(id, owner));
  await db.batch(stmts);
  // v3.96 作废同样要放件：借出件收回在库（否则永远卡在「借出」再也卖不了）；
  // 借入件置已退回。items 已在内存里，行被删掉也不影响按 SN 改件状态。
  let serReleased = 0, serUnverified = 0;
  for (const it of items) {
    const x = await releaseBorrowSerials(db, owner, {
      kind: o.kind, orderId: id, item: it, qty: Number(it.qty),
      warehouseId: o.warehouse_id, actor: '', note: '借用单作废',
    });
    serReleased += x.released; serUnverified += x.unverified;
  }
  await bumpRevision(db, owner);
  return {
    ok: true,
    serials: { released: serReleased, unverified: serUnverified },
    warnings: serUnverified > 0 ? [{ code: 'serial_unverified', count: serUnverified }] : undefined,
  };
}

// ============================================================================
// v3.71 员工业绩提成：按经手业务员聚合销售额 + 提成规则报表
// ----------------------------------------------------------------------------
export async function commissionStats(db, owner, { from = '', to = '', emp_id = 0 } = {}) {
  let sql = `SELECT so.salesperson_emp_id, COALESCE(e.name,'未知业务员') AS emp_name,
                    COUNT(*) AS order_count,
                    COALESCE(SUM(so.total - so.coupon_discount - so.points_discount),0) AS sales_amount,
                    COALESCE(SUM(so.commission_amount),0) AS commission_amount
             FROM sales_orders so
             LEFT JOIN employees e ON e.id=so.salesperson_emp_id
             WHERE so.owner=? AND so.status='confirmed' AND so.salesperson_emp_id IS NOT NULL`;
  const args = [owner];
  if (from) { sql += ` AND so.created_at >= ?`; args.push(Date.parse(from + 'T00:00:00Z') - SITE_TZ_OFFSET_MIN * 60000); }
  if (to)   { sql += ` AND so.created_at <= ?`; args.push(Date.parse(to + 'T00:00:00Z') - SITE_TZ_OFFSET_MIN * 60000 + 86399999); }
  if (emp_id) { sql += ` AND so.salesperson_emp_id=?`; args.push(emp_id); }
  sql += ` GROUP BY so.salesperson_emp_id, e.name ORDER BY sales_amount DESC`;
  const rows = await all(db, sql, args);
  const total_sales = rows.reduce((s, r) => s + Number(r.sales_amount || 0), 0);
  return { rows, total_sales: +total_sales.toFixed(2) };
}
export async function commissionDetail(db, owner, { emp_id = 0, from = '', to = '', limit = 100 } = {}) {
  let sql = `SELECT so.id, so.code, so.total, so.coupon_discount, so.points_discount, so.commission_rate, so.commission_amount,
                    so.created_at, so.pay_method, so.member_id, m.name AS member_name
             FROM sales_orders so
             LEFT JOIN members m ON m.id=so.member_id
             WHERE so.owner=? AND so.status='confirmed' AND so.salesperson_emp_id IS NOT NULL`;
  const args = [owner];
  if (emp_id) { sql += ` AND so.salesperson_emp_id=?`; args.push(emp_id); }
  if (from) { sql += ` AND so.created_at >= ?`; args.push(Date.parse(from + 'T00:00:00Z') - SITE_TZ_OFFSET_MIN * 60000); }
  if (to)   { sql += ` AND so.created_at <= ?`; args.push(Date.parse(to + 'T00:00:00Z') - SITE_TZ_OFFSET_MIN * 60000 + 86399999); }
  sql += ` ORDER BY so.id DESC LIMIT ?`;
  args.push(Math.min(limit || 100, 500));
  return all(db, sql, args);
}

// 退货单打印数据（销售退货 / 采购退货共用）：对齐 salePrintData 结构，供 openPrintOrder 预览打印
// kind: 'sale' | 'purchase'
export async function returnPrintData(db, owner, id, kind) {
  const isSale = kind === 'sale';
  const o = isSale
    ? await first(db,
        `SELECT sr.*, c.name AS customer_name, c.contact AS customer_contact, c.phone AS customer_phone,
                w.name AS warehouse_name, w.location AS warehouse_location, s.code AS source_code
         FROM sales_returns sr
         LEFT JOIN customers c ON c.id=sr.customer_id
         LEFT JOIN warehouses w ON w.id=sr.warehouse_id
         LEFT JOIN sales_orders s ON s.id=sr.source_sale_id
         WHERE sr.id=? AND sr.owner=?`, [id, owner])
    : await first(db,
        `SELECT pr.*, s.name AS supplier_name, s.contact AS supplier_contact, s.phone AS supplier_phone,
                w.name AS warehouse_name, w.location AS warehouse_location, po.code AS source_code
         FROM purchase_returns pr
         LEFT JOIN suppliers s ON s.id=pr.supplier_id
         LEFT JOIN warehouses w ON w.id=pr.warehouse_id
         LEFT JOIN purchase_orders po ON po.id=pr.source_purchase_id
         WHERE pr.id=? AND pr.owner=?`, [id, owner]);
  if (!o) return null;
  const items = isSale
    ? await all(db,
        `SELECT sri.product_id, p.name AS product_name, p.unit AS base_unit, p.sku, p.barcode, p.spec, p.material_code,
                sri.qty, sri.price, (sri.qty*sri.price) AS subtotal
         FROM sales_return_items sri LEFT JOIN products p ON p.id=sri.product_id
         WHERE sri.return_id=? ORDER BY sri.id`, [id])
    : await all(db,
        `SELECT pri.product_id, p.name AS product_name, p.unit AS base_unit, p.sku, p.barcode, p.spec, p.material_code,
                pri.qty, pri.price, (pri.qty*pri.price) AS subtotal
         FROM purchase_return_items pri LEFT JOIN products p ON p.id=pri.product_id
         WHERE pri.return_id=? ORDER BY pri.id`, [id]);
  let qtyTotal = 0; items.forEach(it => { qtyTotal += Number(it.qty) || 0; });
  return {
    id: o.id, code: o.code, status: o.status, total: Number(o.total), refund: Number(o.refund || 0),
    note: o.note, reason: o.reason, created_at: o.created_at,
    warehouse_id: o.warehouse_id, warehouse_name: o.warehouse_name, warehouse_location: o.warehouse_location,
    customer_id: o.customer_id, customer_name: o.customer_name, customer_contact: o.customer_contact, customer_phone: o.customer_phone,
    supplier_id: o.supplier_id, supplier_name: o.supplier_name, supplier_contact: o.supplier_contact, supplier_phone: o.supplier_phone,
    source_code: o.source_code || '', is_sale: isSale,
    maker_name: o.maker_name || '', receiver_name: o.receiver_name || '',
    due: Number(o.total || 0) - Number(o.refund || 0),
    qty_total: qtyTotal, items,
  };
}

// ================= v3.72 对标智慧商贸：外围能力6项 =================

// ---- 1) 商品套餐/组合销售 ----
export async function listCombos(db, owner, keyword = '') {
  const like = `%${keyword}%`;
  const where = `owner=?${keyword ? ' AND (name LIKE ? OR note LIKE ?)' : ''}`;
  const args = keyword ? [owner, like, like] : [owner];
  const total = (await first(db, `SELECT COUNT(*) AS n FROM combos WHERE ${where}`, args)).n;
  const rows = await all(db,
    `SELECT c.*, COALESCE((SELECT COUNT(*) FROM combo_items ci WHERE ci.combo_id=c.id),0) AS item_kinds,
            COALESCE((SELECT SUM(ci.qty * p.cost_price) FROM combo_items ci LEFT JOIN products p ON p.id=ci.product_id WHERE ci.combo_id=c.id),0) AS cost_total
     FROM combos c WHERE ${where} ORDER BY c.id DESC`, args);
  for (const r of rows) {
    r.items = await all(db,
      `SELECT ci.id, ci.product_id, ci.qty, p.name AS product_name, p.unit, p.sku, p.cost_price,
              COALESCE((SELECT SUM(inv.qty) FROM inventory inv WHERE inv.product_id=ci.product_id),0) AS stock
       FROM combo_items ci LEFT JOIN products p ON p.id=ci.product_id WHERE ci.combo_id=? ORDER BY ci.id`, [r.id]);
    r.cost = Number(r.cost_total || 0);
  }
  return { rows, total };
}
export async function getCombo(db, owner, id) {
  const c = await first(db, `SELECT * FROM combos WHERE id=? AND owner=?`, [id, owner]);
  if (!c) return null;
  c.items = await all(db,
    `SELECT ci.id, ci.product_id, ci.qty, p.name AS product_name, p.unit, p.sku, p.cost_price
     FROM combo_items ci LEFT JOIN products p ON p.id=ci.product_id WHERE ci.combo_id=? ORDER BY ci.id`, [id]);
  return c;
}
export async function createCombo(db, owner, { name, price, note = '', items = [] }) {
  if (!name || !String(name).trim()) return { error: 'name_required' };
  const n = (items || []).filter(i => i.product_id && Number(i.qty) > 0).length;
  if (!n) return { error: 'items_required' };
  const now = Date.now();
  const r = await run(db, `INSERT INTO combos(owner,name,price,note,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?)`,
    [owner, String(name).trim(), Number(price || 0), note || '', 'active', now, now]);
  for (const it of items) {
    if (!it.product_id || !(Number(it.qty) > 0)) continue;
    await run(db, `INSERT INTO combo_items(owner,combo_id,product_id,qty,created_at) VALUES(?,?,?,?,?)`,
      [owner, lid(r), it.product_id, Number(it.qty), now]);
  }
  return { id: lid(r) };
}
export async function updateCombo(db, owner, id, { name, price, note = '', status, items }) {
  const c = await first(db, `SELECT id FROM combos WHERE id=? AND owner=?`, [id, owner]);
  if (!c) return { error: 'not_found' };
  if (name && !String(name).trim()) return { error: 'name_required' };
  const now = Date.now();
  if (items) {
    const valid = (items || []).filter(i => i.product_id && Number(i.qty) > 0);
    if (!valid.length) return { error: 'items_required' };
    await run(db, `DELETE FROM combo_items WHERE combo_id=?`, [id]);
    for (const it of valid) {
      await run(db, `INSERT INTO combo_items(owner,combo_id,product_id,qty,created_at) VALUES(?,?,?,?,?)`,
        [owner, id, it.product_id, Number(it.qty), now]);
    }
  }
  await run(db,
    `UPDATE combos SET name=?, price=?, note=?, status=?, updated_at=? WHERE id=?`,
    [name !== undefined ? String(name).trim() : c.name, price !== undefined ? Number(price) : c.price,
     note !== undefined ? note : c.note, status !== undefined ? status : c.status, now, id]);
  return { ok: true };
}
export async function deleteCombo(db, owner, id) {
  const c = await first(db, `SELECT id FROM combos WHERE id=? AND owner=?`, [id, owner]);
  if (!c) return { error: 'not_found' };
  await run(db, `DELETE FROM combo_items WHERE combo_id=?`, [id]);
  await run(db, `DELETE FROM combos WHERE id=?`, [id]);
  return { ok: true };
}

// ---- 2) 智能开单：客户常购商品推荐（频次 + 最近成交价） ----
export async function recommendForCustomer(db, owner, customerId, limit = 12) {
  const rows = await all(db,
    `SELECT p.id, p.name, p.unit, p.sku, p.cost_price,
            SUM(si.qty) AS total_qty, COUNT(DISTINCT so.id) AS times,
            (SELECT si2.price FROM sales_items si2 JOIN sales_orders so2 ON so2.id=si2.order_id
              WHERE si2.product_id=p.id AND so2.owner=? AND so2.customer_id=? AND so2.status='confirmed'
              ORDER BY so2.created_at DESC LIMIT 1) AS last_price,
            (SELECT so2.created_at FROM sales_orders so2 WHERE so2.id=(
              SELECT MAX(so3.id) FROM sales_orders so3 JOIN sales_items si3 ON si3.order_id=so3.id
              WHERE so3.owner=? AND so3.customer_id=? AND so3.status='confirmed' AND si3.product_id=p.id)) AS last_at
     FROM sales_items si
     JOIN sales_orders so ON so.id=si.order_id
     JOIN products p ON p.id=si.product_id
     WHERE so.owner=? AND so.customer_id=? AND so.status='confirmed'
     GROUP BY p.id ORDER BY times DESC, total_qty DESC, last_at DESC LIMIT ?`,
    [owner, customerId, owner, customerId, owner, customerId, limit]);
  return rows.map(r => ({ ...r, last_price: Number(r.last_price || 0) }));
}

// ---- 3) BI 报表：客户销售排行 + 库存分布 ----
export async function reportTopCustomers(db, owner, limit = 10) {
  return all(db,
    `SELECT c.id, c.name, COUNT(DISTINCT so.id) AS orders, SUM(si.qty) AS qty,
            SUM(si.qty*si.price) AS revenue, SUM(si.qty*(si.price-si.cost)) AS profit
     FROM sales_items si JOIN sales_orders so ON so.id=si.order_id
     LEFT JOIN customers c ON c.id=so.customer_id
     WHERE so.owner=? AND so.status='confirmed' AND so.customer_id IS NOT NULL
     GROUP BY c.id ORDER BY revenue DESC LIMIT ?`,
    [owner, limit]);
}
export async function reportInventoryDistribution(db, owner) {
  // v3.84：products 没有 category 列，真相源是 category_id → categories.name；
  // inventory 必须按 owner 关联，否则 LEFT JOIN 会把其它账套的库存算进本账套。
  return all(db,
    `SELECT COALESCE(NULLIF(c.name,''),'未分类') AS category,
            COUNT(DISTINCT p.id) AS skus,
            COALESCE(SUM(inv.qty),0) AS qty,
            COALESCE(SUM(inv.qty * p.cost_price),0) AS value
     FROM products p
     LEFT JOIN categories c ON c.id=p.category_id AND c.owner=p.owner
     LEFT JOIN inventory inv ON inv.product_id=p.id AND inv.owner=p.owner
     WHERE p.owner=? AND (p.deleted_at IS NULL OR p.deleted_at=0)
     GROUP BY category ORDER BY value DESC, category`,
    [owner]);
}

// ---- 4) 账单分享：确认收货/收款 + 留言，回写单据 ----
export async function confirmShare(db, token, { confirmType, name = '', comment = '', ip = '' }) {
  if (!['receive', 'receipt'].includes(confirmType)) return { error: 'bad_type' };
  const tokenHash = await hashTokenHex(token);
  const s = await first(db, `SELECT * FROM shared_docs WHERE token_hash=?`, [tokenHash]);
  if (!s) return { error: 'not_found' };
  if (s.revoked) return { error: 'revoked' };
  if (s.expires_at && Date.now() > Number(s.expires_at)) return { error: 'expired' };
  if (s.order_kind !== 'sales' && s.order_kind !== 'purchases') return { error: 'bad_order' };
  const exist = await first(db,
    `SELECT id FROM share_confirmations WHERE share_id=? AND confirm_type=?`, [s.id, confirmType]);
  if (exist) return { error: 'already_confirmed' };
  const now = Date.now();
  await run(db,
    `INSERT INTO share_confirmations(owner,share_id,order_kind,order_id,confirm_type,name,comment,confirmed_at,ip)
     VALUES(?,?,?,?,?,?,?,?,?)`,
    [s.owner, s.id, s.order_kind, s.order_id, confirmType, String(name || '').trim(), String(comment || '').trim(), now, ip]);
  const tbl = s.order_kind === 'sales' ? 'sales_orders' : 'purchase_orders';
  const col = s.order_kind === 'sales' ? 'customer_confirmed_at' : 'supplier_confirmed_at';
  await run(db, `UPDATE ${tbl} SET ${col}=? WHERE id=? AND owner=?`, [now, s.order_id, s.owner]);
  await logShareEvent(db, s.id, 'confirm', confirmType, name, `${confirmType === 'receive' ? '确认收货' : '确认收款'}${comment ? '，留言：' + comment : ''}`, ip);
  return { ok: true, order_kind: s.order_kind, order_id: s.order_id };
}
export async function listConfirmationsForOrder(db, owner, orderKind, orderId) {
  return all(db,
    `SELECT * FROM share_confirmations WHERE owner=? AND order_kind=? AND order_id=? ORDER BY id DESC`,
    [owner, orderKind, orderId]);
}

// ---- 5) 待出入库：标记出库/入库 ----
export async function markOrderShipped(db, owner, id) {
  const o = await first(db, `SELECT id,status,shipped_at FROM sales_orders WHERE id=? AND owner=?`, [id, owner]);
  if (!o) return { error: 'not_found' };
  if (o.status !== 'confirmed') return { error: 'not_confirmed' };
  if (o.shipped_at) return { error: 'already_shipped' };
  await run(db, `UPDATE sales_orders SET shipped_at=? WHERE id=?`, [Date.now(), id]);
  return { ok: true };
}
export async function markOrderReceived(db, owner, id) {
  const o = await first(db, `SELECT id,status,received_at FROM purchase_orders WHERE id=? AND owner=?`, [id, owner]);
  if (!o) return { error: 'not_found' };
  if (o.status !== 'confirmed') return { error: 'not_confirmed' };
  if (o.received_at) return { error: 'already_received' };
  await run(db, `UPDATE purchase_orders SET received_at=? WHERE id=?`, [Date.now(), id]);
  return { ok: true };
}

// ---- 6) 云打印队列 ----
export async function createPrintTask(db, owner, { ref_type, ref_id, doc_code = '', created_by }) {
  if (!ref_type || !ref_id) return { error: 'bad_ref' };
  const token = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  const r = await run(db,
    `INSERT INTO print_tasks(owner,ref_type,ref_id,doc_code,status,share_token,created_by,created_at)
     VALUES(?,?,?,?,?,?,?,?)`,
    [owner, ref_type, ref_id, doc_code, 'queued', token, created_by || null, Date.now()]);
  return { id: lid(r), share_token: token };
}
export async function listPrintTasks(db, owner, status = '') {
  const where = status ? `owner=? AND status=?` : `owner=?`;
  const args = status ? [owner, status] : [owner];
  const total = (await first(db, `SELECT COUNT(*) AS n FROM print_tasks WHERE ${where}`, args)).n;
  const rows = await all(db,
    `SELECT * FROM print_tasks WHERE ${where} ORDER BY id DESC LIMIT 200`, args);
  return { rows, total };
}
export async function reprintPrintTask(db, owner, id) {
  const t = await first(db, `SELECT id FROM print_tasks WHERE id=? AND owner=?`, [id, owner]);
  if (!t) return { error: 'not_found' };
  await run(db, `UPDATE print_tasks SET status='queued', printed_at=NULL WHERE id=?`, [id]);
  return { ok: true };
}
export async function finishPrintTask(db, owner, id, ok = true) {
  const t = await first(db, `SELECT id FROM print_tasks WHERE id=? AND owner=?`, [id, owner]);
  if (!t) return { error: 'not_found' };
  await run(db, `UPDATE print_tasks SET status=?, printed_at=? WHERE id=?`, [ok ? 'done' : 'failed', Date.now(), id]);
  return { ok: true };
}
export async function getPrintTaskByToken(db, token) {
  const t = await first(db, `SELECT * FROM print_tasks WHERE share_token=?`, [token]);
  if (!t) return null;
  const meta = { sales: { tbl: 'sales_orders', title: '销售单' }, purchases: { tbl: 'purchase_orders', title: '采购单' } }[t.ref_type];
  if (!meta) return { ...t, order: null, items: [] };
  const order = await first(db, `SELECT * FROM ${meta.tbl} WHERE id=? AND owner=?`, [t.ref_id, t.owner]);
  if (!order) return { ...t, order: null, items: [] };
  const items = await all(db,
    `SELECT p.name AS product_name, p.unit, oi.qty, oi.price FROM ${t.ref_type === 'sales' ? 'sales_items' : 'purchase_items'} oi
     LEFT JOIN products p ON p.id=oi.product_id WHERE oi.order_id=? ORDER BY oi.id`, [t.ref_id]);
  return { ...t, order: { ...order, kind_title: meta.title }, items };
}

// ---- 7) 待出入库面板：列出待出库销售单 / 待入库采购单（工作台直达） ----
export async function getWaitIOOrders(db, owner, limit = 10) {
  const [ship, inn] = await Promise.all([
    // v3.84：订单表只有 customer_id / supplier_id，名称须 JOIN 往来单位；
    // customer_confirmed_at / supplier_confirmed_at 是分享签收回写列，确实存在。
    all(db, `SELECT o.id,o.code,COALESCE(c.name,'') AS customer_name,o.total,o.created_at,o.customer_confirmed_at
             FROM sales_orders o LEFT JOIN customers c ON c.id=o.customer_id AND c.owner=o.owner
             WHERE o.owner=? AND o.status='confirmed' AND o.shipped_at IS NULL
               AND (o.deleted_at IS NULL OR o.deleted_at=0)
             ORDER BY o.id DESC LIMIT ?`, [owner, limit]),
    all(db, `SELECT o.id,o.code,COALESCE(sp.name,'') AS supplier_name,o.total,o.created_at,o.supplier_confirmed_at
             FROM purchase_orders o LEFT JOIN suppliers sp ON sp.id=o.supplier_id AND sp.owner=o.owner
             WHERE o.owner=? AND o.status='confirmed' AND o.received_at IS NULL
               AND (o.deleted_at IS NULL OR o.deleted_at=0)
             ORDER BY o.id DESC LIMIT ?`, [owner, limit]),
  ]);
  return { wait_ship: ship, wait_in: inn };
}

// ============================================================================
// v3.73 精细运营能力6项（迁移034）：客户专属价 / RFM / 促销 / 配货 / 审计 / 账期
// ============================================================================

// ---------- 操作日志（审计） ----------
export async function logAudit(db, owner, { operator_id = null, operator_name = '', action = '', target_type = '', target_id = null, target_code = '', detail = '' } = {}) {
  try {
    await run(db,
      `INSERT INTO audit_logs(owner,operator_id,operator_name,action,target_type,target_id,target_code,detail,created_at) VALUES(?,?,?,?,?,?,?,?,?)`,
      [owner, operator_id || null, operator_name || '', action || '', target_type || '', target_id || null, target_code || '', detail || '', Date.now()]);
  } catch (e) { /* 审计失败不阻断业务 */ }
  return { ok: true };
}
export async function listAuditLogs(db, owner, { action = '', target_type = '', from = 0, to = 0, page = 1, pageSize = 50 } = {}) {
  const where = ['owner = ?']; const params = [owner];
  if (action) { where.push('action = ?'); params.push(action); }
  if (target_type) { where.push('target_type = ?'); params.push(target_type); }
  if (from) { where.push('created_at >= ?'); params.push(Number(from)); }
  if (to) { where.push('created_at <= ?'); params.push(Number(to)); }
  const w = where.join(' AND ');
  const total = await first(db, `SELECT COUNT(*) AS c FROM audit_logs WHERE ${w}`, params);
  const rows = await all(db,
    `SELECT * FROM audit_logs WHERE ${w} ORDER BY id DESC LIMIT ? OFFSET ?`,
    [...params, pageSize, (page - 1) * pageSize]);
  return { total: Number(total?.c || 0), rows };
}
export async function clearAuditLogs(db, owner) {
  await run(db, `DELETE FROM audit_logs WHERE owner=?`, [owner]);
  await bumpRevision(db, owner);
  return { ok: true };
}

// ---------- 1) 客户专属价目表 ----------
export async function listCustomerPrices(db, owner, { customer_id = 0, product_id = 0, q = '', page = 1, pageSize = 50 } = {}) {
  const where = ['cp.owner = ?']; const params = [owner];
  if (customer_id) { where.push('cp.customer_id = ?'); params.push(Number(customer_id)); }
  if (product_id) { where.push('cp.product_id = ?'); params.push(Number(product_id)); }
  if (q) { where.push('(p.name LIKE ? OR p.sku LIKE ? OR c.name LIKE ?)'); const like = `%${q}%`; params.push(like, like, like); }
  const w = where.join(' AND ');
  const total = await first(db, `SELECT COUNT(*) AS c FROM customer_prices cp JOIN products p ON p.id=cp.product_id JOIN customers c ON c.id=cp.customer_id WHERE ${w}`, params);
  const rows = await all(db,
    `SELECT cp.*, p.name AS product_name, p.sku AS product_code, p.retail_price, p.wholesale_price, p.min_sale_price, c.name AS customer_name
     FROM customer_prices cp
     JOIN products p ON p.id=cp.product_id
     JOIN customers c ON c.id=cp.customer_id
     WHERE ${w} ORDER BY cp.id DESC LIMIT ? OFFSET ?`,
    [...params, pageSize, (page - 1) * pageSize]);
  return { total: Number(total?.c || 0), rows };
}
export async function saveCustomerPrices(db, owner, customerId, rows) {
  if (!customerId || !Array.isArray(rows) || !rows.length) return { error: '参数不完整' };
  const now = Date.now();
  const stmts = [];
  for (const r of rows) {
    const pid = Number(r.product_id);
    const price = Number(r.price);
    if (!pid || !isFinite(price) || price < 0) continue;
    stmts.push(db.prepare(
      `INSERT INTO customer_prices(owner,customer_id,product_id,price,updated_at,created_at) VALUES(?,?,?,?,?,?)
       ON CONFLICT(owner,customer_id,product_id) DO UPDATE SET price=excluded.price, updated_at=excluded.updated_at`)
      .bind(owner, Number(customerId), pid, price, now, now));
  }
  if (!stmts.length) return { error: '没有有效价格行' };
  await db.batch(stmts);
  await bumpRevision(db, owner);
  return { ok: true, count: stmts.length };
}
export async function deleteCustomerPrice(db, owner, id) {
  await run(db, `DELETE FROM customer_prices WHERE id=? AND owner=?`, [id, owner]);
  await bumpRevision(db, owner);
  return { ok: true };
}
// 开单选客户后整包拉取该客户专属价（product_id -> price）
export async function getCustomerPriceMap(db, owner, customerId) {
  const rows = await all(db,
    `SELECT cp.id, cp.product_id, cp.price, cp.updated_at,
            COALESCE(p.name,'') AS product_name, COALESCE(p.sku,'') AS product_code
     FROM customer_prices cp LEFT JOIN products p ON p.id=cp.product_id
     WHERE cp.owner=? AND cp.customer_id=? ORDER BY cp.updated_at DESC`, [owner, Number(customerId)]);
  const map = {};
  for (const r of rows) map[Number(r.product_id)] = Number(r.price);
  return { rows, map };
}

// ---------- v3.112 客户生效价：开单取价的唯一真相源 ----------
/**
 * 优先级只在这里定义一次：客户专属价 > 客户档价 > 商品默认售价。
 * 历史真错：Web/小程序/安卓各拼一份「档价 → 专属价覆盖」，AI 一句话开单却只读档价，
 * 于是同一客户同一商品在 AI 开单里会开出另一个价；各端规则漂移是开错价的根因。
 *   map        生效价（档价已 COALESCE 回落默认售价，再被专属价覆盖）
 *   tier_map   纯档价快照；custom_map 专属价覆盖项；sources 每项来源（行内展示/审计）
 * 专属价表查询异常一律回落档价：客户档案是通用 GET，不能因价目表异常整接口 500。
 */
export async function customerEffectivePriceMap(db, owner, customerId) {
  const tier = await customerPriceMap(db, owner, customerId);
  const tierMap = { ...(tier.map || {}) };
  const map = { ...tierMap };
  const sources = {};
  for (const pid of Object.keys(map)) sources[pid] = 'tier_price';
  let customMap = {};
  try { customMap = (await getCustomerPriceMap(db, owner, customerId)).map || {}; }
  catch (_) { customMap = {}; }
  for (const [pid, raw] of Object.entries(customMap)) {
    const v = Number(raw);
    if (!(v > 0)) continue;   // 专属价须 >0（与维护页校验一致），0/负/NaN 不覆盖档价
    map[pid] = v;
    sources[pid] = 'customer_price';
  }
  return {
    customer_id: customerId,
    customer_name: tier.customer_name || '',
    tier_id: tier.tier_id ?? null,
    map, tier_map: tierMap, custom_map: customMap, sources,
  };
}

// ---------- 2) RFM 客户分层 ----------
export async function refreshRfm(db, owner) {
  const now = Date.now();
  // 口径：已确认销售单（status='confirmed'）按客户聚合
  const rows = await all(db,
    `SELECT customer_id,
            MAX(created_at) AS last_at,
            COUNT(*) AS f,
            SUM(total) AS m
     FROM sales_orders
     WHERE owner=? AND status='confirmed' AND customer_id IS NOT NULL
     GROUP BY customer_id`, [owner]);
  const stmts = [];
  for (const r of rows) {
    const cid = Number(r.customer_id);
    const rDays = Math.max(0, Math.round((now - Number(r.last_at)) / 86400000));
    const f = Number(r.f || 0);
    const m = Number(r.m || 0);
    let label = '普通';
    if (rDays <= 30 && f >= 3 && m >= 5000) label = '高价值';
    else if (rDays <= 90 && (f >= 2 || m >= 2000)) label = '潜力';
    else if (rDays > 180) label = '流失风险';
    stmts.push(db.prepare(
      `UPDATE customers SET rfm_label=?, rfm_r=?, rfm_f=?, rfm_m=?, rfm_updated_at=? WHERE id=? AND owner=?`)
      .bind(label, rDays, f, m, now, cid, owner));
  }
  if (stmts.length) await db.batch(stmts);
  await bumpRevision(db, owner);
  return { ok: true, counted: stmts.length };
}
export async function listRfmStats(db, owner) {
  const rows = await all(db,
    `SELECT COALESCE(NULLIF(rfm_label,''),'未分析') AS label, COUNT(*) AS c FROM customers WHERE owner=? GROUP BY label`, [owner]);
  return rows;
}

// ---------- 3) 促销活动管理 ----------
export async function listPromotions(db, owner, { status = '', q = '', page = 1, pageSize = 50 } = {}) {
  const where = ['owner = ?']; const params = [owner];
  if (status) { where.push('status = ?'); params.push(status); }
  if (q) { where.push('name LIKE ?'); params.push(`%${q}%`); }
  const w = where.join(' AND ');
  const total = await first(db, `SELECT COUNT(*) AS c FROM promotions WHERE ${w}`, params);
  const rows = await all(db,
    `SELECT * FROM promotions WHERE ${w} ORDER BY id DESC LIMIT ? OFFSET ?`,
    [...params, pageSize, (page - 1) * pageSize]);
  return { total: Number(total?.c || 0), rows };
}
export async function savePromotion(db, owner, data) {
  const id = Number(data.id || 0);
  const now = Date.now();
  const p = {
    name: String(data.name || '').trim(),
    promo_type: ['reduction', 'discount', 'gift'].includes(data.promo_type) ? data.promo_type : 'reduction',
    start_at: data.start_at || null,
    end_at: data.end_at || null,
    threshold: Number(data.threshold || 0),
    discount_val: Number(data.discount_val || 0),
    gift_product_id: Number(data.gift_product_id || 0) || null,
    gift_qty: Number(data.gift_qty || 1),
    customer_scope: ['all', 'tier', 'customer'].includes(data.customer_scope) ? data.customer_scope : 'all',
    scope_value: String(data.scope_value || ''),
    status: ['active', 'paused', 'ended'].includes(data.status) ? data.status : 'active',
    note: String(data.note || ''),
  };
  if (!p.name) return { error: '请填写活动名称' };
  if (id) {
    if (!data.name && data.status) {
      // 仅状态切换（启用/暂停）：避免覆盖其余字段
      await run(db, `UPDATE promotions SET status=?, updated_at=? WHERE id=? AND owner=?`, [p.status, now, id, owner]);
    } else {
      await run(db,
        `UPDATE promotions SET name=?, promo_type=?, start_at=?, end_at=?, threshold=?, discount_val=?, gift_product_id=?, gift_qty=?, customer_scope=?, scope_value=?, status=?, note=?, updated_at=? WHERE id=? AND owner=?`,
        [p.name, p.promo_type, p.start_at, p.end_at, p.threshold, p.discount_val, p.gift_product_id, p.gift_qty, p.customer_scope, p.scope_value, p.status, p.note, now, id, owner]);
    }
    await logAudit(db, owner, { action: 'update', target_type: 'promotion', target_id: id, target_code: p.name, detail: `更新促销「${p.name}」` });
  } else {
    const r = await run(db,
      `INSERT INTO promotions(owner,name,promo_type,start_at,end_at,threshold,discount_val,gift_product_id,gift_qty,customer_scope,scope_value,status,note,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [owner, p.name, p.promo_type, p.start_at, p.end_at, p.threshold, p.discount_val, p.gift_product_id, p.gift_qty, p.customer_scope, p.scope_value, p.status, p.note, now, now]);
    await logAudit(db, owner, { action: 'create', target_type: 'promotion', target_id: lid(r), target_code: p.name, detail: `新建促销「${p.name}」` });
  }
  await bumpRevision(db, owner);
  return { ok: true };
}
export async function deletePromotion(db, owner, id) {
  const o = await first(db, `SELECT name FROM promotions WHERE id=? AND owner=?`, [id, owner]);
  if (!o) return { error: 'not_found' };
  await run(db, `DELETE FROM promotions WHERE id=? AND owner=?`, [id, owner]);
  await logAudit(db, owner, { action: 'delete', target_type: 'promotion', target_id: id, target_code: o.name, detail: `删除促销「${o.name}」` });
  await bumpRevision(db, owner);
  return { ok: true };
}
// 销售开单匹配可用促销：时间窗内 + 状态生效 + 客户范围命中 + 门槛达标
export async function matchPromotions(db, owner, customerId, total) {
  const now = Date.now();
  const rows = await all(db,
    `SELECT * FROM promotions WHERE owner=? AND status='active' AND (start_at IS NULL OR start_at<=?) AND (end_at IS NULL OR end_at>=?) ORDER BY id DESC`,
    [owner, now, now]);
  const out = [];
  for (const p of rows) {
    if (p.customer_scope === 'tier') {
      const tierIds = String(p.scope_value || '').split(',').map(Number).filter(Boolean);
      const c = await first(db, `SELECT tier_id FROM customers WHERE id=? AND owner=?`, [customerId, owner]);
      if (!tierIds.includes(Number(c?.tier_id || 0))) continue;
    } else if (p.customer_scope === 'customer') {
      const cids = String(p.scope_value || '').split(',').map(Number).filter(Boolean);
      if (!cids.includes(Number(customerId))) continue;
    }
    const t = Number(p.threshold || 0);
    if (t > 0 && total < t) continue;
    let benefit = 0;
    if (p.promo_type === 'reduction') benefit = Math.min(Number(p.discount_val || 0), total);
    else if (p.promo_type === 'discount') benefit = Math.round(total * (1 - Number(p.discount_val || 1)) * 100) / 100;
    out.push({ ...p, benefit, threshold: t });
  }
  return out;
}

// ---------- 4) 智能配货 ----------
// 待配货候选：已确认未出库销售单（status='confirmed' AND shipped_at IS NULL）及商品汇总
export async function pickingCandidates(db, owner) {
  const orders = await all(db,
    `SELECT id, code, customer_id, total, created_at, (SELECT name FROM customers WHERE id=sales_orders.customer_id) AS customer_name
     FROM sales_orders WHERE owner=? AND status='confirmed' AND shipped_at IS NULL ORDER BY id ASC`, [owner]);
  const agg = new Map();
  for (const o of orders) {
    const items = await all(db,
      `SELECT it.product_id, it.qty, p.name AS product_name, p.sku AS product_code
       FROM sales_items it JOIN products p ON p.id=it.product_id
       WHERE it.order_id=?`, [o.id]);
    for (const it of items) {
      const k = Number(it.product_id);
      if (!agg.has(k)) agg.set(k, { product_id: k, product_name: it.product_name, product_code: it.product_code, qty: 0 });
      agg.get(k).qty += Number(it.qty);
    }
  }
  return { orders, items: [...agg.values()] };
}
export async function listPickings(db, owner, { status = '', page = 1, pageSize = 50 } = {}) {
  const where = ['owner = ?']; const params = [owner];
  if (status) { where.push('status = ?'); params.push(status); }
  const w = where.join(' AND ');
  const total = await first(db, `SELECT COUNT(*) AS c FROM picking_orders WHERE ${w}`, params);
  const rows = await all(db,
    `SELECT * FROM picking_orders WHERE ${w} ORDER BY id DESC LIMIT ? OFFSET ?`,
    [...params, pageSize, (page - 1) * pageSize]);
  for (const r of rows) {
    r.items = await all(db, `SELECT * FROM picking_order_items WHERE picking_id=?`, [r.id]);
    r.sales = await all(db, `SELECT * FROM picking_order_sales WHERE picking_id=?`, [r.id]);
  }
  return { total: Number(total?.c || 0), rows };
}
export async function createPicking(db, owner, { warehouse_id = null, sale_ids = [], note = '' } = {}) {
  const ids = (sale_ids || []).map(Number).filter(Boolean);
  if (!ids.length) return { error: '请选择至少一张待出库销售单' };
  // v3.83：同一张销售单不能被多张「未完结」配货单同时占用，否则两张配货单
  // 先后确认时后一张会把 UPDATE 匹配 0 行当成「已出库 N 张」假绿（且审计重复）。
  const orders = await all(db,
    `SELECT so.id, so.code, so.warehouse_id FROM sales_orders so
     WHERE so.owner=? AND so.status='confirmed' AND so.shipped_at IS NULL
       AND so.id IN (${ids.map(() => '?').join(',')})
       AND NOT EXISTS (
         SELECT 1 FROM picking_order_sales pos
         JOIN picking_orders po ON po.id=pos.picking_id AND po.owner=so.owner
         WHERE pos.sale_id=so.id AND po.status IN ('draft','picked')
       )`,
    [owner, ...ids]);
  if (!orders.length) return { error: '所选单据不可配货（需为已确认、未出库且未被其它配货单占用）' };
  const wid = warehouse_id ? Number(warehouse_id) : Number(orders[0].warehouse_id || 0);
  const code = await nextCode(db, owner, 'picking_orders', 'PK');
  const now = Date.now();
  const rid = lid(await run(db,
    `INSERT INTO picking_orders(owner,code,warehouse_id,status,item_kinds,item_qty,sale_count,created_by,created_at,note) VALUES(?,?,?,?,0,0,?,?,?,?)`,
    [owner, code, wid || null, 'draft', orders.length, null, now, note || '']));
  const agg = new Map();
  for (const o of orders) {
    await run(db, `INSERT INTO picking_order_sales(owner,picking_id,sale_id,sale_code) VALUES(?,?,?,?)`, [owner, rid, o.id, o.code]);
    const items = await all(db, `SELECT product_id, qty FROM sales_items WHERE order_id=?`, [o.id]);
    for (const it of items) {
      const k = Number(it.product_id);
      agg.set(k, (agg.get(k) || 0) + Number(it.qty));
    }
  }
  const stmts = [];
  let kinds = 0, qtySum = 0;
  for (const [pid, qty] of agg.entries()) {
    stmts.push(db.prepare(`INSERT INTO picking_order_items(owner,picking_id,product_id,qty,picked_qty) VALUES(?,?,?,?,?)`).bind(owner, rid, pid, qty, 0));
    kinds++; qtySum += qty;
  }
  stmts.push(db.prepare(`UPDATE picking_orders SET item_kinds=?, item_qty=? WHERE id=?`).bind(kinds, qtySum, rid));
  await db.batch(stmts);
  await logAudit(db, owner, { action: 'pick', target_type: 'picking', target_id: rid, target_code: code, detail: `生成配货单 ${code}（${orders.length} 张销售单）` });
  await bumpRevision(db, owner);
  return { ok: true, id: rid, code };
}
// 配货确认：批量出库（逐单标记 shipped_at），写审计
export async function confirmPicking(db, owner, pickingId, operator = {}) {
  const p = await first(db, `SELECT * FROM picking_orders WHERE id=? AND owner=?`, [pickingId, owner]);
  if (!p) return { error: 'not_found' };
  if (p.status === 'shipped') return { error: 'already' };
  if (p.status === 'cancelled') return { error: 'cancelled' };
  // v3.83：只对本账套仍「已确认且未出库」的单据出库，并回读确认真实出库张数；
  // 旧实现无条件 UPDATE 后直接返回 shipping 关联数，遇到被别的配货单抢先出库会报假绿。
  const sales = await all(db,
    `SELECT pos.sale_id, pos.sale_code FROM picking_order_sales pos
     JOIN sales_orders so ON so.id=pos.sale_id AND so.owner=?
     WHERE pos.picking_id=? AND so.status='confirmed' AND so.shipped_at IS NULL`,
    [owner, pickingId]);
  if (!sales.length) return { error: '所选销售单均已出库，无可配货单据' };
  const stmts = [];
  const now = Date.now();
  for (const s of sales) {
    stmts.push(db.prepare(`UPDATE sales_orders SET shipped_at=? WHERE id=? AND owner=? AND status='confirmed' AND shipped_at IS NULL`).bind(now, s.sale_id, owner));
  }
  stmts.push(db.prepare(`UPDATE picking_orders SET status='shipped', confirmed_at=? WHERE id=?`).bind(now, pickingId));
  await db.batch(stmts);
  const shipped = Number((await first(db,
    `SELECT COUNT(*) AS c FROM sales_orders WHERE owner=? AND shipped_at=? AND id IN (${sales.map(() => '?').join(',')})`,
    [owner, now, ...sales.map(s => s.sale_id)]))?.c || 0);
  if (!shipped) return { error: '批量出库未生效，请重试' };
  await logAudit(db, owner, { operator_id: operator.id || null, operator_name: operator.name || '', action: 'batch_out', target_type: 'picking', target_id: pickingId, target_code: p.code, detail: `配货单 ${p.code} 批量出库（${shipped} 张销售单）` });
  await bumpRevision(db, owner);
  return { ok: true, shipped };
}
export async function cancelPicking(db, owner, pickingId, operator = {}) {
  const p = await first(db, `SELECT * FROM picking_orders WHERE id=? AND owner=?`, [pickingId, owner]);
  if (!p) return { error: 'not_found' };
  if (p.status === 'shipped') return { error: 'already_shipped' };
  if (p.status === 'cancelled') return { error: 'already_cancelled' };
  await run(db, `UPDATE picking_orders SET status='cancelled', cancelled_at=? WHERE id=? AND owner=?`, [Date.now(), pickingId, owner]);
  await logAudit(db, owner, { operator_id: operator.id || null, operator_name: operator.name || '', action: 'cancel', target_type: 'picking', target_id: pickingId, target_code: p.code, detail: `取消配货单 ${p.code}` });
  await bumpRevision(db, owner);
  return { ok: true };
}

// ---------- 6) 应收应付账期 ----------
export async function saveCreditDays(db, table, owner, id, days) {
  const t = table === 'suppliers' ? 'suppliers' : 'customers';
  const d = Math.max(0, Math.min(3650, Number(days || 30)));
  await run(db, `UPDATE ${t} SET credit_days=? WHERE id=? AND owner=?`, [d, Number(id), owner]);
  await bumpRevision(db, owner);
  return { ok: true, days: d };
}
// 按账期分组：未到期 / 7天内到期 / 逾期；应收(方向=out,客户)与应付(方向=in,供应商)分别统计
export async function agingBuckets(db, owner) {
  const today = resolveToday('', Date.now());
  const in7 = new Date(Date.now() + 7 * 86400000);
  const in7Str = dayStr(in7.getTime());
  const buckets = { ar: { not_due: 0, due_7d: 0, overdue: 0, overdue_amt: 0 }, ap: { not_due: 0, due_7d: 0, overdue: 0, overdue_amt: 0 } };
  const rows = await all(db,
    `SELECT i.direction, i.due_date, i.amount, i.settled_amt
     FROM invoices i
     WHERE i.owner=? AND i.status='issued'
       AND i.settled_amt < i.amount - 0.001`,
    [owner]);
  for (const r of rows) {
    const remain = Number(r.amount) - Number(r.settled_amt);
    const key = r.direction === 'in' ? 'ap' : 'ar';
    const b = buckets[key];
    if (!r.due_date) { b.not_due += remain; continue; }
    if (r.due_date < today) { b.overdue += remain; b.overdue_amt += remain; }
    else if (r.due_date <= in7Str) { b.due_7d += remain; }
    else { b.not_due += remain; }
  }
  return buckets;
}

// ============================================================
// ========== v3.75 高价值能力6项（迁移036） ==========
// ============================================================

// ---------- 1) 往来对账单（区间版）：期初 / 本期发生 / 期末 ----------
// 口径与 statementForParty 一致（confirmed 单 total-settle；客户退货冲应收，供应商退货单列不冲应付），
// 额外支持 from/to 时间区间，输出期初余额 / 本期发生（订单+收付款+退货）/ 期末余额。
export async function statementForPartyRange(db, owner, kind, partyId, { from = 0, to = 0 } = {}) {
  const isCus = kind === 'customer';
  const tOrd = isCus ? 'sales_orders' : 'purchase_orders';
  const idCol = isCus ? 'customer_id' : 'supplier_id';
  // v3.80 修复：tier_name 不是 customers/suppliers 的物理列（customers 只有 tier_id，
  // 名称在 price_tiers 里；suppliers 连 tier_id 都没有）。旧 SQL 直接 SELECT tier_name
  // → 任何对账区间请求必 `no such column: tier_name` 500 → 前端弹窗永远卡「加载中…」。
  const p = await first(db, isCus
    ? `SELECT c.id,c.name,c.contact,c.phone,c.address,pt.name AS tier_name
       FROM customers c LEFT JOIN price_tiers pt ON pt.id=c.tier_id
       WHERE c.id=? AND c.owner=?`
    : `SELECT id,name,contact,phone,address,'' AS tier_name
       FROM suppliers WHERE id=? AND owner=?`,
    [partyId, owner]);
  if (!p) return { error: 'not_found' };
  from = Number(from) || 0; to = Number(to) || 0;
  const allOrders = await all(db,
    `SELECT id,code,total,settle,created_at,note FROM ${tOrd} WHERE owner=? AND ${idCol}=? AND status='confirmed' ORDER BY id`,
    [owner, partyId]);
  const allPays = await all(db,
    `SELECT id,dir,amount,method,note,created_at FROM payments WHERE owner=? AND party_id=? AND voided=0 AND dir=? ORDER BY id`,
    [owner, partyId, isCus ? 'receive' : 'pay']);
  let allRets = [];
  if (isCus) allRets = await all(db,
    `SELECT id,code,total,created_at,reason FROM sales_returns WHERE owner=? AND customer_id=? AND status='confirmed' ORDER BY id`,
    [owner, partyId]);
  const inRange = ts => (!from || ts >= from) && (!to || ts <= to);
  // 期初：区间起点之前已确认单余额（客户再减退货）
  let openTotal = 0, openSettled = 0, openRet = 0;
  for (const o of allOrders) { if (from && o.created_at >= from) continue; openTotal += Number(o.total || 0); openSettled += Number(o.settle || 0); }
  for (const r of allRets) { if (from && r.created_at >= from) continue; openRet += Number(r.total || 0); }
  const opening = +Math.max(0, openTotal - openSettled - openRet).toFixed(2);
  // 本期发生
  const orders = allOrders.filter(o => inRange(o.created_at)).map(o => ({
    id: o.id, code: o.code, date: o.created_at, total: Number(o.total || 0),
    settle: Number(o.settle || 0), due: +(Number(o.total || 0) - Number(o.settle || 0)).toFixed(2), note: o.note || '',
  }));
  const payments = allPays.filter(x => inRange(x.created_at)).map(x => ({
    id: x.id, dir: x.dir, amount: Number(x.amount), method: x.method || '', note: x.note || '', date: x.created_at,
  }));
  const returns = allRets.filter(r => inRange(r.created_at)).map(r => ({
    id: r.id, code: r.code, total: Number(r.total || 0), date: r.created_at, reason: r.reason || '',
  }));
  const periodTotal = +orders.reduce((s, o) => s + o.total, 0).toFixed(2);
  const periodSettled = +payments.reduce((s, x) => s + x.amount, 0).toFixed(2);
  const periodRet = +returns.reduce((s, r) => s + r.total, 0).toFixed(2);
  const closing = +(opening + periodTotal - periodSettled - (isCus ? periodRet : 0)).toFixed(2);
  return {
    kind, from, to,
    party: { id: p.id, name: p.name || '', contact: p.contact || '', phone: p.phone || '',
             address: p.address || '', tier_name: p.tier_name || '' },
    direction: isCus ? '应收' : '应付',
    opening, period_total: periodTotal, period_settled: periodSettled, period_return: periodRet,
    closing: Math.max(0, closing),
    order_count: orders.length, orders, payments, returns,
    generated_at: Date.now(),
  };
}

// ---------- 2) 智能预警中心：统一聚合 8 类预警 ----------
export async function alertCenter(db, owner) {
  const now = Date.now(), DAY = 86400000;
  const [lowRows, invAgg, slowHealth, due, credC, credS, memberRows, promoRows] = await Promise.all([
    // 低库存 / 超储：多仓合并后与上下限比较（缺货 qty<=0 也计入低库存）
    all(db,
      `SELECT p.id, p.name, p.sku, p.unit, p.safety_stock, p.max_stock,
              COALESCE((SELECT SUM(qty) FROM inventory WHERE product_id=p.id),0) AS qty,
              COALESCE((SELECT SUM(qty*cost_price) FROM inventory WHERE product_id=p.id),0) AS val
       FROM products p WHERE p.owner=? AND p.enabled=1`,
      [owner]),
    null,
    reportInventoryHealth(db, owner),
    dueSummary(db, owner, { days: 7, tz: SITE_TZ_OFFSET_MIN }),
    creditOverview(db, owner, 'customer'),
    creditOverview(db, owner, 'supplier'),
    // 会员沉睡：无消费记录 或 最近消费 > 90 天
    all(db,
      `SELECT m.id, m.name, m.phone, m.level, m.points, m.balance, m.created_at,
              (SELECT MAX(created_at) FROM member_points_log l WHERE l.member_id=m.id AND l.reason='consume') AS last_consume
       FROM members m WHERE m.owner=?`,
      [owner]),
    // 促销过期：已到 end_at 仍未结束
    all(db,
      `SELECT id, name, promo_type, start_at, end_at, status FROM promotions WHERE owner=? AND status='active' AND end_at IS NOT NULL AND end_at<?`,
      [owner, now]),
  ]);
  void invAgg;
  const low_stock = [], high_stock = [];
  for (const r of lowRows) {
    const qty = Number(r.qty || 0), ss = Number(r.safety_stock || 0), ms = Number(r.max_stock || 0);
    if (ss > 0 && qty <= ss) low_stock.push({ product_id: r.id, name: r.name, sku: r.sku, unit: r.unit, qty, line: ss, shortage: +(ss - qty).toFixed(2) });
    if (ms > 0 && qty >= ms) high_stock.push({ product_id: r.id, name: r.name, sku: r.sku, unit: r.unit, qty, line: ms, over: +(qty - ms).toFixed(2) });
  }
  low_stock.sort((a, b) => (a.shortage - b.shortage) || (a.qty - b.qty));
  high_stock.sort((a, b) => b.over - a.over);
  const slow = { count: slowHealth.slow.count, value: slowHealth.slow.value, top: (slowHealth.top_slow || []).slice(0, 10) };
  const ar_due = (due.overdue || []).filter(x => x.direction !== 'in');
  const ap_due = (due.overdue || []).filter(x => x.direction === 'in');
  const ar_soon = (due.due_soon || []).filter(x => x.direction !== 'in');
  const ap_soon = (due.due_soon || []).filter(x => x.direction === 'in');
  const credit = [
    ...(credC || []).filter(x => x.exceeded).map(x => ({ kind: 'customer', party_id: x.party_id, name: x.name, due: x.due, credit_limit: x.credit_limit, usage: x.usage })),
    ...(credS || []).filter(x => x.exceeded).map(x => ({ kind: 'supplier', party_id: x.party_id, name: x.name, due: x.due, credit_limit: x.credit_limit, usage: x.usage })),
  ];
  const member_sleep = (memberRows || []).filter(m => {
    const lc = Number(m.last_consume || 0);
    return !lc || (now - lc) > 90 * DAY;
  }).map(m => ({ member_id: m.id, name: m.name, phone: m.phone, level: m.level,
    last_consume: Number(m.last_consume || 0), sleep_days: m.last_consume ? Math.max(0, Math.floor((now - Number(m.last_consume)) / DAY)) : -1 }));
  const promo_end = (promoRows || []).map(r => ({ id: r.id, name: r.name, promo_type: r.promo_type, end_at: r.end_at, expired_days: Math.max(0, Math.floor((now - Number(r.end_at)) / DAY)) }));
  const counts = {
    low_stock: low_stock.length, high_stock: high_stock.length, slow: slow.count,
    ar_overdue: ar_due.length, ap_overdue: ap_due.length,
    ar_due_soon: ar_soon.length, ap_due_soon: ap_soon.length,
    credit: credit.length, member_sleep: member_sleep.length, promo_end: promo_end.length,
  };
  counts.total = Object.values(counts).reduce((s, v) => s + Number(v || 0), 0);
  return { counts, now, low_stock, high_stock, slow, ar_due, ap_due, ar_due_soon: ar_soon, ap_due_soon: ap_soon,
    credit, member_sleep, promo_end };
}

// ---------- 3) 商品批量调价 + 价格历史 ----------
// 范围：category_id 分类 / ids 指定商品 / 全部；mode：fixed 固定值 / percent 百分比；field：sale_price 售价 / cost_price 进价
export async function bulkAdjustPrice(db, owner, { category_id = 0, ids = [], field = 'sale_price', mode = 'fixed', value = 0, note = '' } = {}) {
  value = Number(value) || 0;
  if (!['sale_price', 'cost_price'].includes(field)) return { error: '字段仅支持 sale_price/cost_price' };
  if (!['fixed', 'percent'].includes(mode)) return { error: '模式仅支持 fixed/percent' };
  let sql = `SELECT id,name,${field} AS old_price FROM products WHERE owner=?`;
  const args = [owner];
  if (Number(category_id)) { sql += ` AND category_id=?`; args.push(Number(category_id)); }
  else if (Array.isArray(ids) && ids.length) { sql += ` AND id IN (${ids.map(() => '?').join(',')})`; args.push(...ids.map(Number)); }
  const rows = await all(db, sql, args);
  if (!rows.length) return { ok: true, updated: 0, skipped: 0 };
  const batchId = 'B' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const now = Date.now();
  let updated = 0, skipped = 0;
  const scope = Number(category_id)
    ? `分类:${Number(category_id)}`
    : (Array.isArray(ids) && ids.length ? `指定商品(${ids.length})` : '全部商品');
  for (const r of rows) {
    const oldP = Number(r.old_price || 0);
    const newP = mode === 'fixed' ? value : +(oldP * (1 + value / 100)).toFixed(4);
    if (Math.abs(newP - oldP) < 0.001) { skipped++; continue; }
    await run(db, `UPDATE products SET ${field}=? WHERE id=? AND owner=?`, [newP, r.id, owner]);
    await run(db,
      `INSERT INTO price_history(owner,product_id,field,old_price,new_price,change_type,scope,batch_id,operator_id,note,created_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      [owner, r.id, field, oldP, newP, mode, scope, batchId, null, note || '', now]);
    updated++;
  }
  return { ok: true, updated, skipped, batch_id: batchId, scope };
}

export async function listPriceHistory(db, owner, productId, { limit = 50 } = {}) {
  return all(db,
    `SELECT ph.*, u.name AS operator_name FROM price_history ph
     LEFT JOIN users u ON u.id=ph.operator_id
     WHERE ph.owner=? AND ph.product_id=? ORDER BY ph.id DESC LIMIT ?`,
    [owner, productId, limit]);
}

// ---------- 4) 单据附件 ----------
export async function addDocAttachment(db, owner, { ref_type = '', ref_id = 0, file_key = '', file_name = '', file_size = 0, mime = '', uploaded_by = null } = {}) {
  if (!ref_type || !ref_id || !file_key) return { error: '参数缺失' };
  const now = Date.now();
  const r = await run(db,
    `INSERT INTO doc_attachments(owner,ref_type,ref_id,file_key,file_name,file_size,mime,uploaded_by,created_at) VALUES(?,?,?,?,?,?,?,?,?)`,
    [owner, ref_type, ref_id, file_key, file_name || '', Number(file_size) || 0, mime || '', uploaded_by, now]);
  return { ok: true, id: lid(r) };
}
export async function listDocAttachments(db, owner, { ref_type = '', ref_id = 0 } = {}) {
  if (!ref_type || !ref_id) return [];
  return all(db,
    `SELECT a.*, u.name AS uploader_name FROM doc_attachments a
     LEFT JOIN users u ON u.id=a.uploaded_by
     WHERE a.owner=? AND a.ref_type=? AND a.ref_id=? ORDER BY a.id DESC`,
    [owner, ref_type, ref_id]);
}
// 返回被删记录的 file_key，由路由层负责 R2 删除
export async function deleteDocAttachment(db, owner, id) {
  const r = await first(db, `SELECT * FROM doc_attachments WHERE id=? AND owner=?`, [id, owner]);
  if (!r) return { error: 'not_found' };
  await run(db, `DELETE FROM doc_attachments WHERE id=? AND owner=?`, [id, owner]);
  return { ok: true, file_key: r.file_key };
}

// ---------- 5) 经营快报 ----------
// 今日快报：今日销售额/毛利/收款/开单数/入库数，对比前7日（不含今日）日均值，输出涨跌箭头所需 delta
export async function dailyBrief(db, owner) {
  const now = Date.now(), DAY = 86400000;
  // v3.84：原手写 `Date.parse(todayStr+'T00:00:00+08:00') + 8h` 把「今日」起点
  // 推到站点时间 08:00，凌晨 0~8 点的单据全被算进「前 7 日」；且 today0 是月初、
  // 注释声称兜底却直接 void 丢弃。一律改走 day.js 同源的 dayStartTs()。
  const todayStr = resolveToday('', now, SITE_TZ_OFFSET_MIN);
  const dayStart = dayStartTs(now, SITE_TZ_OFFSET_MIN);
  const from7 = dayStart - 7 * DAY;
  const sum = (rows, key) => Number(rows.reduce((s, r) => s + Number(r[key] || 0), 0).toFixed(2));
  // v3.84：原本 10 个查询只解构了 [td, wk]，导致 tdGross/tdColl/tdInQty/
  // wkGross/wkColl/wkInQty 全部 ReferenceError ⇒ /api/brief/daily 线上恒 500，
  // 而工作台用 .catch(()=>null) 吞掉，今日快报长期空白。
  const [td, tdGross, tdColl, tdInCnt, tdInQty, wk, wkGross, wkColl, wkInCnt, wkInQty] = await Promise.all([
    // 今日：已确认销售单
    first(db, `SELECT COALESCE(SUM(total),0) AS sales, COUNT(*) AS orders FROM sales_orders WHERE owner=? AND status='confirmed' AND created_at>=? AND created_at<?`, [owner, dayStart, now]),
    // 今日毛利
    first(db, `SELECT COALESCE(SUM(si.qty*(si.price-si.cost)),0) AS gross FROM sales_items si JOIN sales_orders so ON so.id=si.order_id WHERE so.owner=? AND so.status='confirmed' AND so.created_at>=? AND so.created_at<?`, [owner, dayStart, now]),
    // 今日收款（未作废）
    first(db, `SELECT COALESCE(SUM(amount),0) AS collected, COUNT(*) AS cnt FROM payments WHERE owner=? AND voided=0 AND dir='receive' AND created_at>=? AND created_at<?`, [owner, dayStart, now]),
    // 今日入库单数（已确认采购）
    first(db, `SELECT COUNT(*) AS cnt FROM purchase_orders WHERE owner=? AND status='confirmed' AND created_at>=? AND created_at<?`, [owner, dayStart, now]),
    // 今日入库数量（stock_logs 正向）
    first(db, `SELECT COALESCE(SUM(qty_change),0) AS qty FROM stock_logs WHERE owner=? AND qty_change>0 AND created_at>=? AND created_at<?`, [owner, dayStart, now]),
    // 前7日（不含今日）聚合
    first(db, `SELECT COALESCE(SUM(total),0) AS sales, COUNT(*) AS orders FROM sales_orders WHERE owner=? AND status='confirmed' AND created_at>=? AND created_at<?`, [owner, from7, dayStart]),
    first(db, `SELECT COALESCE(SUM(si.qty*(si.price-si.cost)),0) AS gross FROM sales_items si JOIN sales_orders so ON so.id=si.order_id WHERE so.owner=? AND so.status='confirmed' AND so.created_at>=? AND so.created_at<?`, [owner, from7, dayStart]),
    first(db, `SELECT COALESCE(SUM(amount),0) AS collected, COUNT(*) AS cnt FROM payments WHERE owner=? AND voided=0 AND dir='receive' AND created_at>=? AND created_at<?`, [owner, from7, dayStart]),
    first(db, `SELECT COUNT(*) AS cnt FROM purchase_orders WHERE owner=? AND status='confirmed' AND created_at>=? AND created_at<?`, [owner, from7, dayStart]),
    first(db, `SELECT COALESCE(SUM(qty_change),0) AS qty FROM stock_logs WHERE owner=? AND qty_change>0 AND created_at>=? AND created_at<?`, [owner, from7, dayStart]),
  ]);
  const tdSales = Number(td.sales || 0), wkSales = Number(wk.sales || 0);
  const item = (label, cur, avg, digits = 2) => {
    const delta = avg > 0 ? +((cur - avg) / avg * 100).toFixed(1) : (cur > 0 ? 100 : 0);
    return { label, cur: +Number(cur).toFixed(digits), avg: +avg.toFixed(digits), delta, up: delta >= 0 };
  };
  return {
    today: todayStr,
    items: [
      item('今日销售额', tdSales, wkSales / 7),
      item('今日毛利', Number(tdGross.gross || 0), Number(wkGross.gross || 0) / 7),
      item('今日收款', Number(tdColl.collected || 0), Number(wkColl.collected || 0) / 7),
      item('今日开单数', Number(td.orders || 0), Number(wk.orders || 0) / 7, 0),
      item('今日入库数', Number(tdInQty.qty || 0), Number(wkInQty.qty || 0) / 7, 0),
    ],
    generated_at: now,
  };
}

// 任意区间经营简报：销售趋势（按日）+ 品类 Top（金额/毛利）+ 毛利构成 + 收款/入库汇总
export async function businessBrief(db, owner, { from = 0, to = 0 } = {}) {
  from = Number(from) || 0; to = Number(to) || 0;
  const trend = await all(db,
    `SELECT date(so.created_at/1000 + ${TZ_SHIFT_SEC},'unixepoch') AS day,
            COALESCE(SUM(si.qty*si.price),0) AS revenue,
            COALESCE(SUM(si.qty*(si.price-si.cost)),0) AS gross,
            COUNT(DISTINCT so.id) AS orders
     FROM sales_items si JOIN sales_orders so ON so.id=si.order_id
     WHERE so.owner=? AND so.status='confirmed' AND so.created_at>=? AND so.created_at<=?
     GROUP BY day ORDER BY day`, [owner, from, to]);
  const cat = await all(db,
    `SELECT COALESCE(c.name,'未分类') AS cat_name,
            COALESCE(SUM(si.qty*si.price),0) AS revenue,
            COALESCE(SUM(si.qty*(si.price-si.cost)),0) AS gross,
            COALESCE(SUM(si.qty),0) AS qty
     FROM sales_items si JOIN sales_orders so ON so.id=si.order_id
     LEFT JOIN products p ON p.id=si.product_id
     LEFT JOIN categories c ON c.id=p.category_id
     WHERE so.owner=? AND so.status='confirmed' AND so.created_at>=? AND so.created_at<=?
     GROUP BY COALESCE(c.name,'未分类') ORDER BY revenue DESC LIMIT 10`, [owner, from, to]);
  const [summ, pay, pur] = await Promise.all([
    first(db, `SELECT COALESCE(SUM(si.qty*si.price),0) AS revenue,
                      COALESCE(SUM(si.qty*(si.price-si.cost)),0) AS gross,
                      COUNT(DISTINCT so.id) AS orders
               FROM sales_items si JOIN sales_orders so ON so.id=si.order_id
               WHERE so.owner=? AND so.status='confirmed' AND so.created_at>=? AND so.created_at<=?`, [owner, from, to]),
    first(db, `SELECT COALESCE(SUM(amount),0) AS amt, COUNT(*) AS cnt FROM payments WHERE owner=? AND voided=0 AND created_at>=? AND created_at<=?`, [owner, from, to]),
    first(db, `SELECT COALESCE(SUM(total),0) AS amt, COUNT(*) AS cnt FROM purchase_orders WHERE owner=? AND status='confirmed' AND created_at>=? AND created_at<=?`, [owner, from, to]),
  ]);
  const revenue = Number(summ.revenue || 0), gross = Number(summ.gross || 0);
  return {
    from, to,
    summary: { revenue: +revenue.toFixed(2), gross: +gross.toFixed(2), margin: revenue > 0 ? +((gross / revenue) * 100).toFixed(1) : 0, orders: Number(summ.orders || 0) },
    trend: trend.map(r => ({ day: r.day, revenue: Number(r.revenue), gross: Number(r.gross), orders: Number(r.orders) })),
    category_top: cat.map(r => ({ name: r.cat_name, revenue: Number(r.revenue), gross: Number(r.gross), qty: Number(r.qty), share: revenue > 0 ? +((Number(r.revenue) / revenue) * 100).toFixed(1) : 0 })),
    collect: { amount: +Number(pay.amt || 0).toFixed(2), count: Number(pay.cnt || 0) },
    purchase: { amount: +Number(pur.amt || 0).toFixed(2), count: Number(pur.cnt || 0) },
    generated_at: Date.now(),
  };
}

// ---------- 6) 库存上下限批量设置 ----------
// 范围：category_id 分类 / supplier_id 供应商（经 purchase_items 关联）/ ids 指定 / 全部
// mode：fixed 固定值（safety_stock/max_stock 直接用传入值）；ratio 按当前库存比例（safety=round(qty*ratio_s)，max=round(qty*ratio_m)）
export async function bulkSetStockLimits(db, owner, { category_id = 0, supplier_id = 0, ids = [], mode = 'fixed', safety_stock = null, max_stock = null, ratio_s = 0, ratio_m = 0 } = {}) {
  let sql = `SELECT p.id, p.name, p.safety_stock, p.max_stock, COALESCE((SELECT SUM(qty) FROM inventory WHERE product_id=p.id),0) AS qty FROM products p WHERE p.owner=?`;
  const args = [owner];
  if (Number(category_id)) { sql += ` AND p.category_id=?`; args.push(Number(category_id)); }
  else if (Number(supplier_id)) {
    sql += ` AND p.id IN (SELECT DISTINCT pi.product_id FROM purchase_items pi JOIN purchase_orders po ON po.id=pi.order_id WHERE po.owner=? AND po.supplier_id=?)`;
    args.push(owner, Number(supplier_id));
  }
  else if (Array.isArray(ids) && ids.length) { sql += ` AND p.id IN (${ids.map(() => '?').join(',')})`; args.push(...ids.map(Number)); }
  const rows = await all(db, sql, args);
  if (!rows.length) return { ok: true, updated: 0 };
  const now = Date.now();
  let updated = 0;
  for (const r of rows) {
    const qty = Number(r.qty || 0);
    const ss = mode === 'ratio'
      ? Math.round(qty * (Number(ratio_s) || 0))
      : (safety_stock == null ? Number(r.safety_stock || 0) : Number(safety_stock) || 0);
    const ms = mode === 'ratio'
      ? Math.round(qty * (Number(ratio_m) || 0))
      : (max_stock == null ? Number(r.max_stock || 0) : Number(max_stock) || 0);
    await run(db, `UPDATE products SET safety_stock=?, max_stock=?, updated_at=? WHERE id=? AND owner=?`,
      [ss, ms, now, r.id, owner]);
    updated++;
  }
  return { ok: true, updated, mode };
}

// ============================================================================
// v3.76 高价值功能2（037）：审批流 / 消息中心 / 常用单据模板 / 草稿箱 / 客户关怀 / 数据回收站
// ============================================================================

// ---------- 单据审批流 ----------
const APPROVAL_REF_TABLES = {
  sale: 'sales_orders', purchase: 'purchase_orders', transfer: 'transfers', stocktake: 'stock_takes'
};
const APPROVAL_REF_TITLE = { sale: '销售单', purchase: '采购单', transfer: '调拨单', stocktake: '盘点单' };

// 提交审批：单据须存在且未在审批中；生成 pending flow + 提交日志 + 待办消息
export async function submitApproval(db, owner, { ref_type = '', ref_id = 0, note = '', operator_id = null, operator_name = '' } = {}) {
  const table = APPROVAL_REF_TABLES[ref_type];
  if (!table) return { error: 'bad_ref_type' };
  const doc = await first(db, `SELECT id, code, total, status FROM ${table} WHERE id=? AND owner=?`, [ref_id, owner]);
  if (!doc) return { error: 'not_found' };
  const now = Date.now();
  const exist = await first(db, `SELECT id, status FROM approval_flows WHERE owner=? AND ref_type=? AND ref_id=?`, [owner, ref_type, ref_id]);
  if (exist && exist.status === 'pending') return { error: 'already_pending' };
  if (exist) {
    await run(db, `UPDATE approval_flows SET status='pending', submitter_id=?, submitter_name=?, submitted_at=?, review_note=?, created_at=? WHERE id=?`,
      [operator_id, operator_name, now, note || '', now, exist.id]);
  } else {
    await run(db, `INSERT INTO approval_flows (owner, ref_type, ref_id, status, submitter_id, submitter_name, submitted_at, created_at) VALUES (?,?,?,?,?,?,?,?)`,
      [owner, ref_type, ref_id, 'pending', operator_id, operator_name, now, now]);
  }
  await run(db, `INSERT INTO approval_logs (owner, ref_type, ref_id, action, operator_id, operator_name, note, created_at) VALUES (?,?,?,?,?,?,?,?)`,
    [owner, ref_type, ref_id, 'submit', operator_id, operator_name, note || '', now]);
  const code = doc.code || `${APPROVAL_REF_TITLE[ref_type]}#${ref_id}`;
  await createMessage(db, owner, { type: 'approval', title: `审批待办：${code}`, body: `${operator_name || '有人'}提交了${APPROVAL_REF_TITLE[ref_type]}「${code}」待审批`, extra: JSON.stringify({ ref_type, ref_id, code }) });
  await bumpRevision(db, owner);
  return { ok: true, flow_id: exist ? exist.id : undefined };
}

// 审批列表：pending 全部 / 可按状态过滤；附带单据 code/金额/客户
export async function listApprovalFlows(db, owner, { status = '', page = 1, pageSize = 30 } = {}) {
  const cond = ['owner = ?'];
  const params = [owner];
  if (status) { cond.push('status = ?'); params.push(status); }
  const total = (await first(db, `SELECT COUNT(*) AS n FROM approval_flows WHERE ${cond.join(' AND ')}`, params)).n;
  const rows = await all(db, `SELECT * FROM approval_flows WHERE ${cond.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
    [...params, pageSize, (page - 1) * pageSize]);
  const out = [];
  for (const f of rows) {
    const table = APPROVAL_REF_TABLES[f.ref_type];
    let doc = null;
    if (table) {
      doc = await first(db, `SELECT * FROM ${table} WHERE id=? AND owner=?`, [f.ref_id, owner]);
      if (doc && (f.ref_type === 'sale')) doc.party_name = (await first(db, `SELECT name FROM customers WHERE id=?`, [doc.customer_id]) || {}).name || '';
      if (doc && (f.ref_type === 'purchase')) doc.party_name = (await first(db, `SELECT name FROM suppliers WHERE id=?`, [doc.supplier_id]) || {}).name || '';
      if (doc && f.ref_type === 'transfer') {
        const ws = await all(db, `SELECT id, name FROM warehouses WHERE id IN (?,?)`, [doc.from_wh, doc.to_wh]);
        const m = Object.fromEntries(ws.map(w => [w.id, w.name]));
        doc.party_name = `${m[doc.from_wh] || '?'} → ${m[doc.to_wh] || '?'}`;
      }
    }
    out.push({ ...f, doc: doc ? { code: doc.code, total: doc.total, status: doc.status, party_name: doc.party_name || '' } : null });
  }
  return { rows: out, total, page, pageSize };
}

// 审批/驳回：仅 pending 可审；写 flow 终态 + 动作日志 + 结果消息
export async function reviewApproval(db, owner, flowId, { approve = true, note = '', operator_id = null, operator_name = '' } = {}) {
  const f = await first(db, `SELECT * FROM approval_flows WHERE id=? AND owner=?`, [flowId, owner]);
  if (!f) return { error: 'not_found' };
  if (f.status !== 'pending') return { error: 'not_pending' };
  const now = Date.now();
  const st = approve ? 'approved' : 'rejected';
  await run(db, `UPDATE approval_flows SET status=?, reviewer_id=?, reviewer_name=?, reviewed_at=?, review_note=? WHERE id=?`,
    [st, operator_id, operator_name, now, note || '', flowId]);
  await run(db, `INSERT INTO approval_logs (owner, ref_type, ref_id, action, operator_id, operator_name, note, created_at) VALUES (?,?,?,?,?,?,?,?)`,
    [owner, f.ref_type, f.ref_id, approve ? 'approve' : 'reject', operator_id, operator_name, note || '', now]);
  const table = APPROVAL_REF_TABLES[f.ref_type];
  const code = table ? ((await first(db, `SELECT code FROM ${table} WHERE id=?`, [f.ref_id])) || {}).code || `${APPROVAL_REF_TITLE[f.ref_type]}#${f.ref_id}` : `#${f.ref_id}`;
  await createMessage(db, owner, { type: 'approval', title: `${APPROVAL_REF_TITLE[f.ref_type]}「${code}」${approve ? '已通过' : '已驳回'}`, body: `${operator_name || '审批人'}${approve ? '通过了' : '驳回了'}${APPROVAL_REF_TITLE[f.ref_type]}「${code}」${note ? '：' + note : ''}`, extra: JSON.stringify({ ref_type: f.ref_type, ref_id: f.ref_id, code }) });
  await bumpRevision(db, owner);
  return { ok: true, status: st };
}

// 审批记录（随单展示）
export async function listApprovalLogs(db, owner, { ref_type = '', ref_id = 0 } = {}) {
  if (!ref_type || !ref_id) return [];
  return all(db, `SELECT * FROM approval_logs WHERE owner=? AND ref_type=? AND ref_id=? ORDER BY id ASC`, [owner, ref_type, ref_id]);
}

// 单条单据的审批流（详情页/开单页展示状态）
export async function getApprovalFlow(db, owner, ref_type, ref_id) {
  return first(db, `SELECT * FROM approval_flows WHERE owner=? AND ref_type=? AND ref_id=?`, [owner, ref_type, ref_id]);
}

export async function countPendingApprovals(db, owner) {
  return (await first(db, `SELECT COUNT(*) AS n FROM approval_flows WHERE owner=? AND status='pending'`, [owner])).n;
}

// ---------- 消息中心 ----------
export async function createMessage(db, owner, { type = 'system', title = '', body = '', extra = '' } = {}) {
  await run(db, `INSERT INTO messages (owner, type, title, body, extra, is_read, created_at) VALUES (?,?,?,?,?,0,?)`,
    [owner, type, title || '', body || '', extra || '', Date.now()]);
}

export async function listMessages(db, owner, { page = 1, pageSize = 30, unread_only = false } = {}) {
  const cond = ['owner = ?'];
  const params = [owner];
  if (unread_only) { cond.push('is_read = 0'); }
  const total = (await first(db, `SELECT COUNT(*) AS n FROM messages WHERE ${cond.join(' AND ')}`, params)).n;
  const rows = await all(db, `SELECT * FROM messages WHERE ${cond.join(' AND ')} ORDER BY id DESC LIMIT ? OFFSET ?`,
    [...params, pageSize, (page - 1) * pageSize]);
  return { rows, total, page, pageSize };
}

export async function markMessageRead(db, owner, id) {
  await run(db, `UPDATE messages SET is_read=1 WHERE id=? AND owner=?`, [id, owner]);
  return { ok: true };
}

export async function markAllMessagesRead(db, owner) {
  await run(db, `UPDATE messages SET is_read=1 WHERE owner=? AND is_read=0`, [owner]);
  return { ok: true };
}

export async function unreadMessageCount(db, owner) {
  return (await first(db, `SELECT COUNT(*) AS n FROM messages WHERE owner=? AND is_read=0`, [owner])).n;
}

// ---------- 常用单据模板 ----------
export async function saveDocTemplate(db, owner, { id = 0, name = '', ref_type = 'sale', customer_id = null, discount_type = '', discount_value = 0, note = '', items = '' } = {}) {
  if (!name) return { error: 'name_required' };
  if (!['sale', 'purchase', 'transfer'].includes(ref_type)) ref_type = 'sale';
  const now = Date.now();
  const it = typeof items === 'string' ? items : JSON.stringify(items || []);
  if (id) {
    const r = await run(db, `UPDATE doc_templates SET name=?, ref_type=?, customer_id=?, discount_type=?, discount_value=?, note=?, items=?, updated_at=? WHERE id=? AND owner=?`,
      [name, ref_type, customer_id, discount_type, discount_value, note || '', it, now, id, owner]);
    if (!r || changesOf(r) === 0) return { error: 'not_found' };
  } else {
    await run(db, `INSERT INTO doc_templates (owner, name, ref_type, customer_id, discount_type, discount_value, note, items, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`,
      [owner, name, ref_type, customer_id, discount_type, discount_value, note || '', it, now, now]);
  }
  await bumpRevision(db, owner);
  return { ok: true };
}

export async function listDocTemplates(db, owner, { ref_type = '' } = {}) {
  const cond = ['owner = ?'];
  const params = [owner];
  if (ref_type) { cond.push('ref_type = ?'); params.push(ref_type); }
  const rows = await all(db, `SELECT * FROM doc_templates WHERE ${cond.join(' AND ')} ORDER BY id DESC`, params);
  const out = [];
  for (const t of rows) {
    let customer_name = '';
    if (t.customer_id) { customer_name = ((await first(db, `SELECT name FROM customers WHERE id=?`, [t.customer_id])) || {}).name || ''; }
    out.push({ ...t, customer_name, item_count: (() => { try { return JSON.parse(t.items || '[]').length; } catch (_) { return 0; } })() });
  }
  return out;
}

export async function deleteDocTemplate(db, owner, id) {
  await run(db, `DELETE FROM doc_templates WHERE id=? AND owner=?`, [id, owner]);
  await bumpRevision(db, owner);
  return { ok: true };
}

// ---------- 草稿箱（聚合各单据类型 draft；草稿不参与库存/财务，仅 draft 可删） ----------
const DRAFT_VIEWS = [
  { ref_type: 'sale', table: 'sales_orders', title: '销售单', code_prefix: 'SA' },
  { ref_type: 'purchase', table: 'purchase_orders', title: '采购单', code_prefix: 'PR' },
  { ref_type: 'transfer', table: 'transfers', title: '调拨单', code_prefix: 'TR' },
];
export async function listDrafts(db, owner) {
  const out = [];
  for (const v of DRAFT_VIEWS) {
    const rows = await all(db, `SELECT * FROM ${v.table} WHERE owner=? AND status='draft' ORDER BY id DESC LIMIT 100`, [owner]);
    for (const r of rows) {
      let party_name = '';
      if (v.ref_type === 'sale' && r.customer_id) party_name = ((await first(db, `SELECT name FROM customers WHERE id=?`, [r.customer_id])) || {}).name || '';
      if (v.ref_type === 'purchase' && r.supplier_id) party_name = ((await first(db, `SELECT name FROM suppliers WHERE id=?`, [r.supplier_id])) || {}).name || '';
      out.push({ ref_type: v.ref_type, ref_id: r.id, code: r.code, title: v.title, total: r.total, party_name, note: r.note || '', created_at: r.created_at, status: r.status });
    }
  }
  out.sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
  return out;
}

export async function deleteDraft(db, owner, { ref_type = '', ref_id = 0 } = {}) {
  const v = DRAFT_VIEWS.find(x => x.ref_type === ref_type);
  if (!v) return { error: 'bad_ref_type' };
  const d = await first(db, `SELECT id, status FROM ${v.table} WHERE id=? AND owner=?`, [ref_id, owner]);
  if (!d) return { error: 'not_found' };
  if (d.status !== 'draft') return { error: 'not_draft' };
  await run(db, `DELETE FROM ${v.table} WHERE id=? AND owner=?`, [ref_id, owner]);
  const ITEM_TABLE = { sale: 'sales_items', purchase: 'purchase_items', transfer: 'transfer_items' };
  const ITEM_FK = { sale: 'order_id', purchase: 'order_id', transfer: 'transfer_id' };
  await run(db, `DELETE FROM ${ITEM_TABLE[v.ref_type]} WHERE ${ITEM_FK[v.ref_type]}=?`, [ref_id]);
  await run(db, `DELETE FROM approval_flows WHERE owner=? AND ref_type=? AND ref_id=?`, [owner, ref_type, ref_id]);
  await run(db, `DELETE FROM approval_logs WHERE owner=? AND ref_type=? AND ref_id=?`, [owner, ref_type, ref_id]);
  await bumpRevision(db, owner);
  return { ok: true };
}

// ---------- 客户关怀计划 ----------
export async function saveCareRecord(db, owner, { customer_id = 0, contact_way = '', content = '', next_follow_at = null, operator_id = null, operator_name = '' } = {}) {
  if (!customer_id) return { error: 'customer_required' };
  const c = await first(db, `SELECT id FROM customers WHERE id=? AND owner=?`, [customer_id, owner]);
  if (!c) return { error: 'not_found' };
  await run(db, `INSERT INTO care_records (owner, customer_id, contact_way, content, next_follow_at, operator_id, operator_name, created_at) VALUES (?,?,?,?,?,?,?,?)`,
    [owner, customer_id, contact_way || '', content || '', next_follow_at || null, operator_id, operator_name || '', Date.now()]);
  await bumpRevision(db, owner);
  return { ok: true };
}

export async function listCareRecords(db, owner, customerId) {
  return all(db, `SELECT * FROM care_records WHERE owner=? AND customer_id=? ORDER BY id DESC LIMIT 100`, [owner, customerId]);
}

// 待关怀：沉睡客户（超 sleep_days 未购，且从未在关怀中）、生日客户（birthday 月内）、待跟进（next_follow_at 到期）
export async function careTodoList(db, owner, { sleep_days = 60, upcoming_days = 7 } = {}) {
  const now = Date.now();
  const p8 = 8 * 3600 * 1000;
  const today = new Date(now + p8).toISOString().slice(0, 10);
  const monthAhead = new Date(now + p8 + upcoming_days * 86400000).toISOString().slice(0, 10);
  const sleep = Number(sleep_days) || 60;
  const items = [];
  const sleepRows = await all(db, `SELECT c.id, c.name, c.phone, c.rfm_r, c.rfm_label FROM customers c
    WHERE c.owner=? AND c.deleted_at IS NULL AND (c.rfm_r > ? OR (c.rfm_r <= 0 AND (SELECT COUNT(*) FROM sales_orders so WHERE so.owner=c.owner AND so.customer_id=c.id AND so.status='confirmed' AND so.deleted_at IS NULL)=0)) ORDER BY c.rfm_r DESC LIMIT 200`, [owner, sleep]);
  for (const r of sleepRows) {
    const lastCare = await first(db, `SELECT MAX(created_at) AS t FROM care_records WHERE owner=? AND customer_id=?`, [owner, r.id]);
    const lastCareDay = lastCare && lastCare.t ? Math.floor((now - lastCare.t) / 86400000) : -1;
    if (lastCareDay >= 0 && lastCareDay <= sleep) continue;
    items.push({ kind: 'sleep', customer_id: r.id, name: r.name, phone: r.phone || '', reason: `沉睡客户（${Math.round(r.rfm_r || 0)}天未消费${r.rfm_label ? ' · ' + r.rfm_label : ''}）` });
  }
  const bdayRows = await all(db, `SELECT c.id, c.name, c.phone, c.birthday FROM customers c
    WHERE c.owner=? AND c.deleted_at IS NULL AND c.birthday IS NOT NULL AND c.birthday > 0`, [owner]);
  for (const r of bdayRows) {
    const dt = new Date(r.birthday);
    if (dt.getMonth() === new Date(now + p8).getMonth()) {
      items.push({ kind: 'birthday', customer_id: r.id, name: r.name, phone: r.phone || '', reason: `本月生日（${dt.getMonth() + 1}月${dt.getDate()}日）` });
    }
  }
  const followRows = await all(db, `SELECT c.id, c.name, c.phone, c.next_follow_at FROM customers c
    WHERE c.owner=? AND c.deleted_at IS NULL AND c.next_follow_at IS NOT NULL AND c.next_follow_at <= ?`, [owner, now + upcoming_days * 86400000]);
  for (const r of followRows) {
    const overdue = r.next_follow_at < now;
    items.push({ kind: 'follow', customer_id: r.id, name: r.name, phone: r.phone || '', reason: overdue ? `跟进已逾期（${Math.floor((now - r.next_follow_at) / 86400000)}天）` : `${upcoming_days}天内需跟进` });
  }
  const seen = new Set();
  const uniq = items.filter(i => { const k = i.kind + ':' + i.customer_id; if (seen.has(k)) return false; seen.add(k); return true; });
  return { rows: uniq, generated_at: now };
}

// ---------- 数据回收站（软删除 / 恢复 / 彻底删除） ----------
const RECYCLE_TYPES = [
  { type: 'product', table: 'products', title: '商品', name_col: 'name' },
  { type: 'customer', table: 'customers', title: '客户', name_col: 'name' },
  { type: 'supplier', table: 'suppliers', title: '供应商', name_col: 'name' },
  { type: 'sale', table: 'sales_orders', title: '销售单', name_col: 'code', sub: 'total' },
  { type: 'purchase', table: 'purchase_orders', title: '采购单', name_col: 'code', sub: 'total' },
  { type: 'transfer', table: 'transfers', title: '调拨单', name_col: 'code', sub: 'total' },
];
export async function recycleList(db, owner, { type = '' } = {}) {
  const out = [];
  for (const t of RECYCLE_TYPES) {
    if (type && t.type !== type) continue;
    const rows = await all(db, `SELECT * FROM ${t.table} WHERE owner=? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC LIMIT 500`, [owner]);
    for (const r of rows) {
      out.push({ type: t.type, title: t.title, id: r.id, name: r[t.name_col] || '', sub: t.sub ? r[t.sub] : '', deleted_at: r.deleted_at });
    }
  }
  out.sort((a, b) => (b.deleted_at || 0) - (a.deleted_at || 0));
  return out;
}

export async function restoreDeleted(db, owner, { type = '', id = 0 } = {}) {
  const t = RECYCLE_TYPES.find(x => x.type === type);
  if (!t) return { error: 'bad_type' };
  // v3.82：只恢复「确已删除」的行；否则对未删除单据也回 ok:true，前端会误报已恢复。
  const r = await run(db, `UPDATE ${t.table} SET deleted_at=NULL WHERE id=? AND owner=? AND deleted_at IS NOT NULL`, [id, owner]);
  if (!r || changesOf(r) === 0) return { error: 'not_found' };
  await bumpRevision(db, owner);
  return { ok: true };
}

// 彻底删除：商品需先做历史引用校验（被销售/采购/调拨/退货引用则拒绝，保留台账）
export async function purgeDeleted(db, owner, { type = '', id = 0 } = {}) {
  const t = RECYCLE_TYPES.find(x => x.type === type);
  if (!t) return { error: 'bad_type' };
  const row = await first(db, `SELECT id FROM ${t.table} WHERE id=? AND owner=? AND deleted_at IS NOT NULL`, [id, owner]);
  if (!row) return { error: 'not_found' };
  if (type === 'product') {
    const refTables = ['sales_items', 'purchase_items', 'transfer_items', 'sales_return_items', 'purchase_return_items'];
    for (const tb of refTables) {
      const hit = await first(db, `SELECT 1 AS u FROM ${tb} WHERE product_id=? LIMIT 1`, [id]);
      if (hit) return { error: 'in_use', msg: '该商品已被销售/采购/调拨/退货单据引用，无法彻底删除（历史台账须保留）' };
    }
    await run(db, `DELETE FROM stock_logs WHERE owner=? AND product_id=?`, [owner, id]);
    await run(db, `DELETE FROM inventory WHERE owner=? AND product_id=?`, [owner, id]);
    await run(db, `DELETE FROM product_prices WHERE owner=? AND product_id=?`, [owner, id]);
    await run(db, `DELETE FROM batch_moves WHERE owner=? AND product_id=?`, [owner, id]);
    await run(db, `DELETE FROM product_batches WHERE owner=? AND product_id=?`, [owner, id]);
    await run(db, `DELETE FROM product_model_fit WHERE owner=? AND product_id=?`, [owner, id]);
  }
  await run(db, `DELETE FROM ${t.table} WHERE id=? AND owner=?`, [id, owner]);
  await bumpRevision(db, owner);
  return { ok: true };
}

// ---------- 软删除入口（替换原硬删） ----------
export async function softDeleteProduct(db, owner, id) {
  const p = await first(db, `SELECT id FROM products WHERE id=? AND owner=?`, [id, owner]);
  if (!p) return { error: 'not_found' };
  await run(db, `UPDATE products SET deleted_at=? WHERE id=? AND owner=?`, [Date.now(), id, owner]);
  await bumpRevision(db, owner);
  return { ok: true };
}

export async function softDeleteParty(db, table, owner, id) {
  if (table !== 'customers' && table !== 'suppliers') return { error: 'bad_table' };
  const p = await first(db, `SELECT id FROM ${table} WHERE id=? AND owner=?`, [id, owner]);
  if (!p) return { error: 'not_found' };
  await run(db, `UPDATE ${table} SET deleted_at=? WHERE id=? AND owner=?`, [Date.now(), id, owner]);
  await bumpRevision(db, owner);
  return { ok: true };
}

// 单据软删除：仅 draft 可删进回收站（confirmed 走既有作废回滚）
export async function softDeleteOrder(db, owner, { ref_type = '', ref_id = 0 } = {}) {
  const v = DRAFT_VIEWS.find(x => x.ref_type === ref_type);
  if (!v) return { error: 'bad_ref_type' };
  const d = await first(db, `SELECT id, status FROM ${v.table} WHERE id=? AND owner=?`, [ref_id, owner]);
  if (!d) return { error: 'not_found' };
  if (d.status !== 'draft') return { error: 'not_draft', msg: '仅草稿单据可删除（已确认单据请用作废）' };
  await run(db, `UPDATE ${v.table} SET deleted_at=? WHERE id=? AND owner=?`, [Date.now(), ref_id, owner]);
  await run(db, `DELETE FROM approval_flows WHERE owner=? AND ref_type=? AND ref_id=?`, [owner, ref_type, ref_id]);
  await run(db, `DELETE FROM approval_logs WHERE owner=? AND ref_type=? AND ref_id=?`, [owner, ref_type, ref_id]);
  await bumpRevision(db, owner);
  return { ok: true };
}

// ================= 038 高价值 6 项（v3.77） =================

// ---- 1) 单据编号规则 ----
export async function getDocNumberRules(db, owner) {
  const rows = await all(db, `SELECT id, doc_type, prefix, date_format, seq_digits, include_wh, updated_at FROM doc_number_rules WHERE owner=? ORDER BY id ASC`, [owner]);
  const base = [
    { doc_type: 'purchase',  label: '采购单',  defaultPrefix: 'PR', table: 'purchase_orders' },
    { doc_type: 'sale',      label: '销售单',  defaultPrefix: 'SA', table: 'sales_orders' },
    { doc_type: 'stock',     label: '出入库单', defaultPrefix: 'RT', table: 'sales_returns' },
    { doc_type: 'transfer',  label: '调拨单',  defaultPrefix: 'TR', table: 'transfers' },
    { doc_type: 'stocktake', label: '盘点单',  defaultPrefix: 'PD', table: 'stock_takes' },
    { doc_type: 'payment',   label: '收付款单', defaultPrefix: 'INV', table: 'invoices' },
    { doc_type: 'voucher',   label: '记账凭证', defaultPrefix: '记-', table: 'vouchers' },
  ];
  return base.map(b => {
    const r = rows.find(x => x.doc_type === b.doc_type);
    return {
      doc_type: b.doc_type, label: b.label, default_prefix: b.defaultPrefix, table: b.table,
      prefix: r ? r.prefix : b.defaultPrefix,
      date_format: r ? r.date_format : 'YYYYMMDD',
      seq_digits: r ? r.seq_digits : 3,
      include_wh: r ? Number(r.include_wh) : 0,
      configured: !!r, updated_at: r ? r.updated_at : 0,
    };
  });
}
export async function saveDocNumberRule(db, owner, { doc_type = '', prefix = '', date_format = 'YYYYMMDD', seq_digits = 3, include_wh = 0 } = {}) {
  const allowed = ['purchase', 'sale', 'stock', 'transfer', 'stocktake', 'payment', 'voucher'];
  if (!allowed.includes(doc_type)) return { error: 'bad_doc_type' };
  const cleanPrefix = String(prefix || '').replace(/[^0-9A-Za-z\u4e00-\u9fa5_-]/g, '').slice(0, 12);
  const digits = Math.min(Math.max(Number(seq_digits) || 3, 2), 6);
  const fmt = ['YYYYMMDD', 'YYYYMM', 'YYMMDD', 'NONE'].includes(date_format) ? date_format : 'YYYYMMDD';
  await run(db, `INSERT INTO doc_number_rules(owner,doc_type,prefix,date_format,seq_digits,include_wh,updated_at) VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(owner,doc_type) DO UPDATE SET prefix=excluded.prefix, date_format=excluded.date_format, seq_digits=excluded.seq_digits, include_wh=excluded.include_wh, updated_at=excluded.updated_at`,
    [owner, doc_type, cleanPrefix, fmt, digits, include_wh ? 1 : 0, Date.now()]);
  await bumpRevision(db, owner);
  return { ok: true, doc_type };
}
// 各类型下一号预览（按当前规则计算，新单即按此号生成）
export async function previewNextNumbers(db, owner) {
  const rules = await docRulesMap(db, owner);
  const out = [];
  for (const [dt, meta] of Object.entries({
    purchase: { prefix: 'PR', table: 'purchase_orders' },
    sale: { prefix: 'SA', table: 'sales_orders' },
    stock: { prefix: 'RT', table: 'sales_returns' },
    transfer: { prefix: 'TR', table: 'transfers' },
    stocktake: { prefix: 'PD', table: 'stock_takes' },
    payment: { prefix: 'INV', table: 'invoices' },
    voucher: { prefix: '记-', table: 'vouchers' },
  })) {
    const r = rules[dt];
    const prefix = (r && r.prefix) || meta.prefix;
    const datePart = r ? docDatePart(r.date_format, Date.now()) : docDatePart('YYYYMMDD', Date.now());
    const whPart = (r && Number(r.include_wh)) ? '-W1' : '';
    const like = `${prefix}${datePart ? '-' + datePart : ''}${whPart}-%`;
    const row = await first(db, `SELECT COUNT(*) c FROM ${meta.table} WHERE code LIKE ?`, [like]);
    const seq = (row ? row.c : 0) + 1;
    const digits = (r && r.seq_digits) || 3;
    out.push({ doc_type: dt, next_code: `${prefix}${datePart ? '-' + datePart : ''}${whPart}-${String(seq).padStart(digits, '0')}` });
  }
  return out;
}

// ---- 2) 系统参数设置（持久化于 workspace_settings key='sys_params'） ----
const SYS_PARAMS_DEFAULT = { currency: '¥', money_digits: 2, qty_digits: 2, default_warehouse: 0, default_branch: '', cost_method: 'moving_avg', approval_enabled: 1, notify_enabled: 1, print_copies: 1 };
export async function getSysParams(db, owner) {
  const row = await first(db, `SELECT value FROM workspace_settings WHERE owner=? AND key='sys_params'`, [owner]);
  let v = {};
  if (row && row.value) {
    try {
      let x = JSON.parse(row.value);
      // v3.81：兼容历史双层 JSON（写入侧曾多序列化一次）；读到字符串再解一层。
      if (typeof x === 'string') { try { x = JSON.parse(x); } catch (_) { x = {}; } }
      if (x && typeof x === 'object' && !Array.isArray(x)) v = x;
    } catch (e) { v = {}; }
  }
  return { ...SYS_PARAMS_DEFAULT, ...v };
}
export async function saveSysParams(db, owner, p = {}) {
  const cur = await getSysParams(db, owner);
  const next = { ...cur };
  if ('currency' in p) next.currency = String(p.currency || '¥').slice(0, 4);
  if ('money_digits' in p) next.money_digits = Math.min(Math.max(Number(p.money_digits) || 2, 0), 4);
  if ('qty_digits' in p) next.qty_digits = Math.min(Math.max(Number(p.qty_digits) || 2, 0), 4);
  if ('default_warehouse' in p) next.default_warehouse = Number(p.default_warehouse) || 0;
  if ('default_branch' in p) next.default_branch = String(p.default_branch || '');
  if ('cost_method' in p) next.cost_method = (p.cost_method === 'fifo' ? 'fifo' : 'moving_avg');
  if ('approval_enabled' in p) next.approval_enabled = p.approval_enabled ? 1 : 0;
  if ('notify_enabled' in p) next.notify_enabled = p.notify_enabled ? 1 : 0;
  if ('print_copies' in p) next.print_copies = Math.min(Math.max(Number(p.print_copies) || 1, 1), 9);
  // setWorkspaceSetting 内部自带 JSON.stringify，这里必须传对象，不能再序列化一次。
  await setWorkspaceSetting(db, owner, 'sys_params', next);
  await bumpRevision(db, owner);
  return next;
}

// ---- 4) 业绩排行看板增强：员工业绩榜 + 时段热力 ----
export async function reportStaffRanking(db, owner, { days = 30, limit = 10 } = {}) {
  const from = Date.now() - Math.max(days, 1) * 86400000;
  return all(db, `SELECT COALESCE(e.name, so.maker_name, '未署名') AS staff,
      COUNT(DISTINCT so.id) AS orders,
      COALESCE(SUM(so.total),0) AS revenue,
      COALESCE(SUM(si.gross),0) AS gross
    FROM sales_orders so
    LEFT JOIN (SELECT order_id, SUM(qty*(price-cost)) AS gross FROM sales_items GROUP BY order_id) si ON si.order_id=so.id
    LEFT JOIN employees e ON e.id=so.salesperson_emp_id
    WHERE so.owner=? AND so.status='confirmed' AND so.deleted_at IS NULL
      AND so.created_at>=? AND so.created_at<=?
    GROUP BY staff ORDER BY revenue DESC LIMIT ?`, [owner, from, Date.now(), limit]);
}
export async function reportSalesHourly(db, owner, { days = 30 } = {}) {
  const from = Date.now() - Math.max(days, 1) * 86400000;
  return all(db, `SELECT CAST(strftime('%H', datetime(so.created_at/1000 + ?, 'unixepoch')) AS INTEGER) AS hour,
      COUNT(*) AS orders, COALESCE(SUM(so.total),0) AS revenue
    FROM sales_orders so
    WHERE so.owner=? AND so.status='confirmed' AND so.deleted_at IS NULL
      AND so.created_at>=? AND so.created_at<=?
    GROUP BY hour ORDER BY hour ASC`, [SITE_TZ_OFFSET_MIN * 60, owner, from, Date.now()]);
}

// ---- 5) 成本核算增强：移动加权口径汇总 + 近30天成本变动明细 ----
export async function reportCostSummary(db, owner) {
  const params = await getSysParams(db, owner);
  const [byWh, byCat, totalRow] = await Promise.all([
    all(db, `SELECT i.warehouse_id, w.name AS wh_name, COUNT(*) AS skus,
        COALESCE(SUM(i.qty),0) AS qty, COALESCE(SUM(i.qty*p.cost_price),0) AS value
      FROM inventory i JOIN products p ON p.id=i.product_id
      LEFT JOIN warehouses w ON w.id=i.warehouse_id
      WHERE i.owner=? AND p.deleted_at IS NULL
      GROUP BY i.warehouse_id ORDER BY value DESC`, [owner]),
    all(db, `SELECT p.category_id, c.name AS cat_name, COUNT(*) AS skus,
        COALESCE(SUM(i.qty),0) AS qty, COALESCE(SUM(i.qty*p.cost_price),0) AS value
      FROM inventory i JOIN products p ON p.id=i.product_id
      LEFT JOIN categories c ON c.id=p.category_id
      WHERE i.owner=? AND p.deleted_at IS NULL
      GROUP BY p.category_id ORDER BY value DESC`, [owner]),
    first(db, `SELECT COALESCE(SUM(i.qty*p.cost_price),0) AS value, COUNT(DISTINCT p.id) AS skus
      FROM inventory i JOIN products p ON p.id=i.product_id WHERE i.owner=? AND p.deleted_at IS NULL`, [owner]),
  ]);
  return { byWh, byCat, total: totalRow ? totalRow.value : 0, skus: totalRow ? totalRow.skus : 0, cost_method: params.cost_method };
}
export async function reportCostChanges(db, owner, { days = 30, limit = 200 } = {}) {
  const from = Date.now() - Math.max(days, 1) * 86400000;
  return all(db, `SELECT l.id, l.created_at, l.type, l.qty_change, l.warehouse_id,
      w.name AS wh_name, p.name AS product_name, p.sku, p.cost_price AS unit_cost,
      ROUND(l.qty_change * p.cost_price, 2) AS amount
    FROM stock_logs l
    LEFT JOIN products p ON p.id=l.product_id
    LEFT JOIN warehouses w ON w.id=l.warehouse_id
    WHERE l.owner=? AND l.type IN ('purchase','transfer_in','transfer_out','adjust')
      AND l.created_at>=? AND l.created_at<=?
    ORDER BY l.created_at DESC LIMIT ?`, [owner, from, Date.now(), limit]);
}

// ===================== 039 高价值 6 项（v3.78） =====================
// ---- 1) 供应商报价与比价：supplier_quotes 增删查 + 有效期内最低报价映射 ----
export async function listSupplierQuotes(db, owner, { supplier_id = 0, product_id = 0 } = {}) {
  const cond = ['sq.owner=?'], args = [owner];
  if (supplier_id) { cond.push('sq.supplier_id=?'); args.push(supplier_id); }
  if (product_id) { cond.push('sq.product_id=?'); args.push(product_id); }
  return all(db, `SELECT sq.id, sq.supplier_id, s.name AS supplier_name, sq.product_id,
      p.name AS product_name, p.sku AS product_sku, p.unit AS product_unit,
      sq.price, sq.valid_from, sq.valid_until, sq.note, sq.created_at, sq.updated_at
    FROM supplier_quotes sq
    LEFT JOIN suppliers s ON s.id=sq.supplier_id
    LEFT JOIN products p ON p.id=sq.product_id
    WHERE ${cond.join(' AND ')}
    ORDER BY sq.updated_at DESC, sq.id DESC`, args);
}
export async function saveSupplierQuote(db, owner, d = {}) {
  const id = Number(d.id || 0);
  const supplier_id = Number(d.supplier_id || 0);
  const product_id = Number(d.product_id || 0);
  const price = Number(d.price || 0);
  const now = Date.now();
  if (!supplier_id || !product_id) return { error: '供应商与商品必填' };
  if (!(price > 0)) return { error: '报价需大于 0' };
  const sup = await first(db, `SELECT id FROM suppliers WHERE id=? AND owner=? AND deleted_at IS NULL`, [supplier_id, owner]);
  if (!sup) return { error: '供应商不存在' };
  const prod = await first(db, `SELECT id FROM products WHERE id=? AND owner=? AND deleted_at IS NULL`, [product_id, owner]);
  if (!prod) return { error: '商品不存在' };
  const valid_from = d.valid_from ? Number(d.valid_from) : null;
  const valid_until = d.valid_until ? Number(d.valid_until) : null;
  if (valid_from && valid_until && valid_until <= valid_from) return { error: '失效日期需晚于生效日期' };
  if (id > 0) {
    await run(db, `UPDATE supplier_quotes SET supplier_id=?, product_id=?, price=?, valid_from=?, valid_until=?, note=?, updated_at=? WHERE id=? AND owner=?`,
      [supplier_id, product_id, price, valid_from, valid_until, String(d.note || ''), now, id, owner]);
    return { ok: true, id };
  }
  const r = await run(db, `INSERT INTO supplier_quotes(owner, supplier_id, product_id, price, valid_from, valid_until, note, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?)`,
    [owner, supplier_id, product_id, price, valid_from, valid_until, String(d.note || ''), now, now]);
  return { ok: true, id: lid(r) };
}
export async function deleteSupplierQuote(db, owner, id) {
  await run(db, `DELETE FROM supplier_quotes WHERE id=? AND owner=?`, [id, owner]);
  return { ok: true };
}
/** 有效期内最低报价映射：{product_id: {price, supplier_id, supplier_name, valid_until}}；无有效报价则返回 null 值 */
export async function bestQuoteMap(db, owner, productIds = []) {
  const now = Date.now();
  const cond = ['sq.owner=?', '(sq.valid_from IS NULL OR sq.valid_from<=?)', '(sq.valid_until IS NULL OR sq.valid_until>=?)'];
  const args = [owner, now, now];
  if (productIds && productIds.length) { cond.push('sq.product_id IN (' + productIds.map(() => '?').join(',') + ')'); args.push(...productIds); }
  const rows = await all(db, `SELECT sq.product_id, MIN(sq.price) AS price, sq.supplier_id, s.name AS supplier_name, sq.valid_until
    FROM supplier_quotes sq LEFT JOIN suppliers s ON s.id=sq.supplier_id
    WHERE ${cond.join(' AND ')}
    GROUP BY sq.product_id`, args);
  const map = {};
  for (const r of rows) map[r.product_id] = { price: Number(r.price), supplier_id: r.supplier_id, supplier_name: r.supplier_name, valid_until: r.valid_until };
  return map;
}
/** 商品比价列表（含已过期报价，标记过期），供商品详情展示：最低价高亮 */
export async function quoteCompareForProduct(db, owner, product_id) {
  const now = Date.now();
  const rows = await all(db, `SELECT sq.id, sq.supplier_id, s.name AS supplier_name, sq.price, sq.valid_from, sq.valid_until, sq.note
    FROM supplier_quotes sq LEFT JOIN suppliers s ON s.id=sq.supplier_id
    WHERE sq.owner=? AND sq.product_id=? ORDER BY sq.price ASC, sq.valid_until DESC`, [owner, product_id]);
  // v3.83：有效期为空 = 长期有效（与 bestQuoteMap 的 `IS NULL OR ...` 同口径）。
  // 旧判定把 Number(null)=0 拿去和 now 比 ⇒ 长期有效报价被标「已过期」、且永远拿不到最低价高亮，
  // 比价页显示的最低价与 best-map 返回的最低报价互相矛盾。
  const isValid = r => (!r.valid_from || Number(r.valid_from) <= now) && (!r.valid_until || Number(r.valid_until) >= now);
  const valid = rows.filter(isValid);
  const minPrice = valid.length ? Math.min(...valid.map(r => Number(r.price))) : 0;
  return rows.map(r => ({ ...r, expired: !isValid(r), is_min: !!(valid.length && isValid(r) && Number(r.price) === minPrice) }));
}

// ---- 2) 经营驾驶舱辅助：仓库库存价值占比（只读，无新表） ----
export async function reportWarehouseValue(db, owner) {
  return all(db, `SELECT i.warehouse_id, COALESCE(w.name,'未命名仓') AS name,
      COUNT(DISTINCT p.id) AS skus, COALESCE(SUM(i.qty),0) AS qty,
      COALESCE(SUM(i.qty * COALESCE(p.cost_price,0)),0) AS value
    FROM inventory i JOIN products p ON p.id=i.product_id
    LEFT JOIN warehouses w ON w.id=i.warehouse_id
    WHERE i.owner=? AND p.deleted_at IS NULL
    GROUP BY i.warehouse_id ORDER BY value DESC`, [owner]);
}

// ---- 3) 智能销售预测：历史 N 个月月度销量/金额聚合 ----
export async function salesMonthly(db, owner, months = 12) {
  const start = Date.now() - Math.max(months, 3) * 31 * 86400000;
  return all(db, `SELECT strftime('%Y-%m', datetime(so.created_at/1000 + ${TZ_SHIFT_SEC}, 'unixepoch')) AS ym,
      COALESCE(SUM(si.qty),0) AS qty, COALESCE(SUM(so.total),0) AS amount, COUNT(DISTINCT so.id) AS orders
    FROM sales_orders so
    LEFT JOIN (SELECT order_id, SUM(qty) AS qty FROM sales_items GROUP BY order_id) si ON si.order_id=so.id
    WHERE so.owner=? AND so.status='confirmed' AND so.deleted_at IS NULL AND so.created_at>=?
    GROUP BY ym ORDER BY ym ASC`, [owner, start]);
}
/** 规则预测：历史12月 → 未来3月（趋势率 + 去年同月季节系数）；返回历史序列与预测序列 */
export async function forecastRule(db, owner, months = 12) {
  const hist = await salesMonthly(db, owner, months);
  const out = [];
  const now = new Date(Date.now() + TZ_SHIFT_SEC * 1000);
  const cy = now.getUTCFullYear(), cm = now.getUTCMonth() + 1;
  const ymOf = (y, m) => `${y}-${String(m).padStart(2, '0')}`;
  const prev3 = hist.slice(-4, -1), last3 = hist.slice(-3);   // 更早3月 与 最近3月
  const avg = arr => arr.length ? arr.reduce((s, x) => s + Number(x.amount || 0), 0) / arr.length : 0;
  const avgQ = arr => arr.length ? arr.reduce((s, x) => s + Number(x.qty || 0), 0) / arr.length : 0;
  const base = avg(last3), baseQ = avgQ(last3), older = avg(prev3);
  const trend = older > 0 ? (base - older) / older : 0;       // 近3月相对前3月增长率
  const histAvg = hist.length ? hist.reduce((s, x) => s + Number(x.amount || 0), 0) / hist.length : 0;
  const histAvgQ = hist.length ? hist.reduce((s, x) => s + Number(x.qty || 0), 0) / hist.length : 0;
  for (let i = 1; i <= 3; i++) {
    let y = cy, m = cm + i;
    if (m > 12) { m -= 12; y += 1; }
    const ym = ymOf(y, m);
    const lastYear = hist.find(h => h.ym === ymOf(y - 1, m));
    const season = lastYear && histAvg > 0 ? Number(lastYear.amount) / histAvg : 1;   // 去年同月相对均值
    const seasonQ = lastYear && histAvgQ > 0 ? Number(lastYear.qty) / histAvgQ : 1;
    const amount = Math.max(0, Math.round((base * (1 + trend) * season) * 100) / 100);
    const qty = Math.max(0, Math.round(baseQ * (1 + trend) * seasonQ));
    const prevAmount = lastYear ? Number(lastYear.amount) : (hist.length ? Number(hist[hist.length - 1].amount) : 0);
    out.push({ ym, qty, amount, vs_last_pct: prevAmount > 0 ? +((amount / prevAmount - 1) * 100).toFixed(1) : null, season_used: !!lastYear });
  }
  return { history: hist.slice(-13), forecast: out, trend_pct: +(trend * 100).toFixed(1), base_amount: +base.toFixed(2) };
}

// ---- 4) 经营目标拆解：周拆分 + 按人分配 + 员工完成度 ----
export async function getGoalSplit(db, owner, ym) {
  const [weeks, assign] = await Promise.all([
    all(db, `SELECT * FROM goal_weeks WHERE owner=? AND ym=? ORDER BY week_no ASC`, [owner, ym]),
    all(db, `SELECT ga.id, ga.emp_id, ga.emp_name, ga.amount, ga.note
      FROM goal_assignments ga LEFT JOIN employees e ON e.id=ga.emp_id
      WHERE ga.owner=? AND ga.ym=? ORDER BY ga.amount DESC, ga.id ASC`, [owner, ym]),
  ]);
  return { weeks, assign };
}
/** 历史周权重建议：取最近 12 个月同月日销售额按周窗口聚合占比（无历史则均分） */
export async function suggestGoalWeeks(db, owner, ym) {
  const [y, m] = String(ym).split('-').map(Number);
  const now = Date.now();
  const buckets = [0, 0, 0, 0, 0];
  for (let back = 1; back <= 12; back++) {
    let yy = y, mm = m - back;
    while (mm <= 0) { mm += 12; yy -= 1; }
    const from = new Date(Date.UTC(yy, mm - 1, 1)).getTime() - TZ_SHIFT_SEC * 1000;
    const to = new Date(Date.UTC(yy, mm, 1)).getTime() - TZ_SHIFT_SEC * 1000;
    const rows = await all(db, `SELECT date(created_at/1000 + ${TZ_SHIFT_SEC}, 'unixepoch') AS day, SUM(total) AS total
      FROM sales_orders WHERE owner=? AND status='confirmed' AND deleted_at IS NULL AND created_at>=? AND created_at<? GROUP BY day`, [owner, from, to]);
    if (!rows.length) continue;
    rows.forEach(r => {
      const d = new Date((r.day + 'T00:00:00Z').replace(/-/g, '/'));  // date 字符串转周窗口
      const dom = Number(r.day.slice(8, 10));
      const idx = Math.min(4, Math.floor((dom - 1) / 7));
      buckets[idx] += Number(r.total || 0);
    });
  }
  const total = buckets.reduce((s, x) => s + x, 0);
  if (!total) return buckets.map((_, i) => ({ week_no: i + 1, weight: +(100 / 5).toFixed(1), amount: 0 }));
  return buckets.map((x, i) => ({ week_no: i + 1, weight: +(x / total * 100).toFixed(1), amount: 0 }));
}
export async function saveGoalWeeks(db, owner, ym, rows = []) {
  const goal = await first(db, `SELECT sale_goal FROM monthly_goals WHERE owner=? AND ym=?`, [owner, ym]);
  const goalAmount = goal ? Number(goal.sale_goal || 0) : 0;
  await run(db, `DELETE FROM goal_weeks WHERE owner=? AND ym=?`, [owner, ym]);
  const now = Date.now();
  for (const r of rows) {
    const week_no = Number(r.week_no || 0);
    if (week_no < 1 || week_no > 6) continue;
    const weight = Number(r.weight || 0);
    await run(db, `INSERT INTO goal_weeks(owner, ym, week_no, weight, amount, note, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)`,
      [owner, ym, week_no, weight, goalAmount > 0 ? +(goalAmount * weight / 100).toFixed(2) : 0, String(r.note || ''), now, now]);
  }
  return { ok: true, goal_amount: goalAmount };
}
export async function saveGoalAssignments(db, owner, ym, rows = []) {
  await run(db, `DELETE FROM goal_assignments WHERE owner=? AND ym=?`, [owner, ym]);
  const now = Date.now();
  for (const r of rows) {
    const amount = Number(r.amount || 0);
    if (!(amount > 0)) continue;
    await run(db, `INSERT INTO goal_assignments(owner, ym, emp_id, emp_name, amount, note, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)`,
      [owner, ym, r.emp_id ? Number(r.emp_id) : null, String(r.emp_name || ''), amount, String(r.note || ''), now, now]);
  }
  return { ok: true };
}
/** 员工目标完成度：分配目标 vs 当月实际销售额（salesperson_emp_id 归属） */
export async function goalStaffProgress(db, owner, ym) {
  const [y, m] = String(ym || '').split('-').map(Number);
  if (!y || !m) return [];
  const from = new Date(Date.UTC(y, m - 1, 1)).getTime() - TZ_SHIFT_SEC * 1000;
  const to = new Date(Date.UTC(y, m, 1)).getTime() - TZ_SHIFT_SEC * 1000;
  const [assign, sales] = await Promise.all([
    all(db, `SELECT ga.id, ga.emp_id, ga.emp_name, ga.amount FROM goal_assignments ga WHERE ga.owner=? AND ga.ym=?`, [owner, ym]),
    all(db, `SELECT COALESCE(e.id, 0) AS emp_id, COALESCE(e.name, so.maker_name, '未署名') AS emp_name,
        COUNT(DISTINCT so.id) AS orders, COALESCE(SUM(so.total),0) AS revenue
      FROM sales_orders so LEFT JOIN employees e ON e.id=so.salesperson_emp_id
      WHERE so.owner=? AND so.status='confirmed' AND so.deleted_at IS NULL AND so.created_at>=? AND so.created_at<?
      GROUP BY emp_id, emp_name ORDER BY revenue DESC`, [owner, from, to]),
  ]);
  // v3.83：旧实现用 `String(a.emp_id || 0)` 查以 emp_id 为键的 Map，
  // 所有「只填姓名未绑定员工」的分配行都会命中 emp_id=0 的「未署名」汇总，
  // 导致每个人完成额都等于同一笔总额（假数据）；且按姓名回退查的是数字键 Map，恒不命中。
  const byEmp = new Map(sales.filter(s => Number(s.emp_id) > 0).map(s => [String(s.emp_id), s]));
  const byName = new Map(sales.filter(s => s.emp_name).map(s => [String(s.emp_name), s]));
  return assign.map(a => {
    const eid = Number(a.emp_id || 0);
    const s = (eid > 0 ? byEmp.get(String(eid)) : null)
      || (a.emp_name ? byName.get(String(a.emp_name)) : null)
      || { orders: 0, revenue: 0, emp_name: a.emp_name };
    const revenue = Number(s.revenue || 0);
    return { emp_id: a.emp_id, emp_name: a.emp_name || s.emp_name || '未署名', target: Number(a.amount || 0), revenue, orders: Number(s.orders || 0), pct: Number(a.amount) > 0 ? +(revenue / Number(a.amount) * 100).toFixed(1) : 0 };
  });
}
