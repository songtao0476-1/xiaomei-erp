// 小莓ERP · 演示账号 & 行业模板演示（v3.56）
// ---------------------------------------------------------------------------
// 目标：
//   ① 恢复演示账号：一次请求即可拿到可登录的演示账号（mbbm/1234）+ 已开账的演示账套 + 完整可跑通的演示数据；
//   ② 行业模板自由切换演示：按行业为演示账套重建数据（切换行业 → 演示数据随之对应）。
//
// 设计约束（重要）：
//   - 演示数据一律通过既有业务函数写入（createProduct / createPurchase / confirmPurchase /
//     createSale / confirmSale / setOpeningStocks / saveOpeningBalances ...），
//     保证「演示数据 == 真实业务数据」，库存成本、单据状态、报表口径与真实经营完全一致；
//   - 期初余额只写 accounts.init_balance（saveOpeningBalances + autoBalanceOpening），
//     绝不生成「期初凭证」——否则试算表/资产负债表会把期初与凭证各算一遍（历史踩坑）；
//   - 幂等：演示账套以 workspace_settings(key='demo_seed') 作播种哨兵，重复调用不会重复造数；
//   - 切换行业 = 清空演示账套业务数据 + 按新行业重建（仅作用于演示账套，用名字前缀严格识别）。
import {
  createUser, getUserByIdentifier,
  createWorkspaceOfType, listMyWorkspaces, getWorkspaceStatus, openWorkspace,
  seedWorkspaceByIndustry, normIndustry, featuresForIndustry, listIndustries,
  listCategories, createCategory, listWarehouses, createWarehouse,
  createProduct, createParty,
  createPurchase, confirmPurchase, createSale, confirmSale,
  setOpeningStocks, getWorkspaceSetting, setWorkspaceSetting, setWorkspaceFeatures,
} from './store.js';
import {
  seedAccounts, saveOpeningBalances, autoBalanceOpening, openingCheck,
  autoVoucherFromOrder, postVoucher,
} from './accounting.js';
import { hashPassword, verifyPassword } from './util.js';

/* ============================ 基础常量 ============================ */
export const DEMO_USERNAME = 'mbbm';
export const DEMO_PASSWORD = '1234';
export const DEMO_NAME = '演示账号';
export const DEMO_BIZ = '小莓演示商贸';
export const DEMO_WS_PREFIX = '演示账套 · ';
const SEED_KEY = 'demo_seed';
const SEED_VER = 1;

// 演示可选行业 = 行业模板库全量（v3.56：不再手工截取 8 个，改为与「行业模板」完全一致，用户可自由挑）
export const DEMO_INDUSTRIES = listIndustries();
export const DEMO_DEFAULT_INDUSTRY = DEMO_INDUSTRIES.includes('工程机械') ? '工程机械' : (DEMO_INDUSTRIES[0] || '其他');

/* ============================ D1 小助手 ============================ */
const stmt = (db, sql, args = []) => { const s = db.prepare(sql); return args.length ? s.bind(...args) : s; };
const all = async (db, sql, args = []) => ((await stmt(db, sql, args).all()).results) || [];
const first = async (db, sql, args = []) => (await all(db, sql, args))[0] || null;

/* ============================ 行业演示商品 ============================ */
const G = (name, cat, unit, cost, price, open) => ({ name, cat, unit, cost, price, open });

const DEMO_GOODS = {
  '工程机械': [
    G('液压泵总成 ZX200', '整机配件', '台', 4200, 5900, 6),
    G('液压滤芯 HF-10', '整机配件', '个', 85, 145, 60),
    G('履带链轨总成', '整机配件', '副', 3200, 4500, 8),
    G('斗齿（岩石型）', '整机配件', '个', 55, 98, 120),
    G('工程机械专用液压油 18L', '油品耗材', '桶', 260, 380, 40),
    G('柴油滤清器 CX-3', '油品耗材', '个', 32, 58, 200),
    G('扭力扳手 1200N·m', '工装工具', '把', 680, 1100, 5),
  ],
  '汽配维修': [
    G('机油滤清器 OC-90', '油液滤芯', '个', 18, 35, 150),
    G('空气滤芯 AF-220', '油液滤芯', '个', 35, 68, 90),
    G('刹车片（前轮一套）', '底盘件', '套', 120, 220, 40),
    G('火花塞 4 支装', '发动机件', '套', 120, 210, 50),
    G('蓄电池 60Ah', '轮胎电瓶', '只', 380, 560, 12),
    G('发动机皮带', '发动机件', '条', 65, 120, 60),
  ],
  '五金建材': [
    G('内六角螺栓 M8×40', '紧固件', '盒', 35, 58, 80),
    G('自攻螺钉 4×30', '紧固件', '盒', 22, 38, 120),
    G('PPR 水管 DN25', '水暖管件', '米', 6.5, 11, 600),
    G('PVC 弯头 DN50', '水暖管件', '个', 3.2, 6, 800),
    G('冲击电钻 800W', '五金工具', '台', 260, 420, 15),
    G('乳胶漆 5L', '涂料辅料', '桶', 95, 168, 60),
    G('劳保手套（12 双装）', '劳保用品', '包', 28, 45, 100),
  ],
  '餐饮': [
    G('五花肉', '食材原料', '斤', 22, 38, 80),
    G('本地土鸡', '食材原料', '只', 48, 88, 30),
    G('精制大米 25kg', '食材原料', '袋', 110, 150, 20),
    G('啤酒 330ml×24', '酒水饮料', '箱', 72, 108, 40),
    G('一次性餐盒', '一次性用品', '件', 85, 120, 30),
    G('生抽 5L', '调料干货', '桶', 42, 65, 25),
  ],
  '超市便利': [
    G('花生油 5L', '粮油副食', '桶', 88, 118, 50),
    G('大米 10kg', '粮油副食', '袋', 52, 72, 60),
    G('可乐 500ml×24', '零食饮料', '箱', 52, 72, 45),
    G('薯片 104g', '零食饮料', '袋', 6.5, 10, 200),
    G('抽纸 3 包装', '日用百货', '提', 18, 28, 120),
    G('鲜鸡蛋', '生鲜', '斤', 5.2, 7.5, 150),
    G('速冻水饺 500g', '冷冻冷藏', '袋', 12, 18, 80),
  ],
  '批发零售': [
    G('纯牛奶 250ml×24', '食品饮料', '箱', 52, 68, 60),
    G('洗衣液 3kg', '家清个护', '瓶', 28, 42, 80),
    G('浓香白酒 500ml', '酒水', '瓶', 68, 118, 40),
    G('冻鸡翅 1kg', '生鲜冻品', '袋', 18, 26, 90),
    G('加厚垃圾袋', '日用百货', '卷', 6, 10, 300),
    G('饮用矿泉水 24 瓶', '食品饮料', '箱', 22, 32, 120),
  ],
  '服装鞋帽': [
    G('纯棉圆领 T 恤', '上衣', '件', 35, 89, 120),
    G('休闲直筒牛仔裤', '裤装', '条', 65, 159, 80),
    G('针织连衣裙', '裙装', '件', 88, 229, 45),
    G('运动跑鞋', '鞋靴', '双', 120, 299, 60),
    G('纯棉船袜（5 双装）', '内衣配件', '包', 15, 39, 200),
  ],
  '电商': [
    G('无线蓝牙耳机（爆款）', '爆款主营', '件', 62, 129, 300),
    G('不锈钢保温杯', '爆款主营', '只', 28, 69, 260),
    G('数据线 1m', '长尾商品', '条', 3.5, 9.9, 800),
    G('快递纸箱 3 层', '包装耗材', '个', 1.2, 2.5, 2000),
    G('快递气泡袋', '包装耗材', '个', 0.6, 1.2, 3000),
    G('赠品钥匙扣', '赠品配件', '个', 1.8, 5, 500),
  ],
};

/** 通用兜底商品名/单位池（行业模板无手写商品清单时使用） */
const FALLBACK_GOODS_NAME = ['常规商品', '畅销商品', '主力商品', '备货商品', '辅料耗材', '包装材料', '通用配件', '其他用品'];
const FALLBACK_UNITS = ['个', '件', '台', '套', '箱', '包', '瓶', '把'];

/** 未逐行业撰写清单的模板 → 用该行业自有分类生成占位商品，保证「分类—商品」自洽
 *  数量下限 8：演示需铺满「采购 2 张 + 销售 3 张」（最多用到第 5 个商品），
 *  历史 bug：「其他」模板分类为空时只生成 1 个商品，导致 seedDemoData 取 buy[3] 时 undefined 崩溃。 */
function demoGoodsFor(industry, cats) {
  const authored = DEMO_GOODS[industry];
  if (authored && authored.length) return authored;
  const names = (cats || []).map((c) => c.name).filter(Boolean);
  const src = names.length ? names : ['通用商品'];
  const n = Math.max(8, src.length);
  const out = [];
  for (let i = 0; i < n; i++) {
    const catName = src[i % src.length];
    const base = FALLBACK_GOODS_NAME[i % FALLBACK_GOODS_NAME.length];
    // 多分类时带分类前缀避免重名；单分类（如「其他」）直接用通用名
    out.push(G(src.length > 1 ? `${catName}·${base}` : base, catName, FALLBACK_UNITS[i % FALLBACK_UNITS.length],
      20 * (i + 1), 36 * (i + 1), 50 + 10 * i));
  }
  return out;
}

/** 演示往来单位（按行业选词） */
const PARTY_TERMS = {
  '餐饮': { c: '门店顾客', s: '食材供应商' },
  '超市便利': { c: '到店顾客', s: '快消品经销商' },
  '汽配维修': { c: '车主', s: '配件供应商' },
  '服装鞋帽': { c: '门店客户', s: '服装加工厂' },
  '电商': { c: '平台买家', s: '货品供应商' },
  '工程机械': { c: '工程队', s: '整机配件厂' },
  '五金建材': { c: '装修队', s: '建材批发商' },
  '批发零售': { c: '下级批发商', s: '食品经销商' },
};

/* ============================ 演示用户 / 账套 ============================ */
function isDemoWsName(name) {
  const n = String(name || '');
  return n.startsWith(DEMO_WS_PREFIX) || /^演示账套/.test(n);
}

/** 保证演示账号存在且可用（用户名 mbbm / 密码 1234） */
export async function ensureDemoUser(db) {
  const exist = await getUserByIdentifier(db, DEMO_USERNAME);
  if (exist) {
    const ok = await verifyPassword(DEMO_PASSWORD, exist.pass_hash || '');
    if (!ok) {
      await stmt(db, 'UPDATE users SET pass_hash=? WHERE id=?', [await hashPassword(DEMO_PASSWORD), exist.id]).run();
      return { id: exist.id, created: false, pwd_reset: true };
    }
    return { id: exist.id, created: false, pwd_reset: false };
  }
  const uid = await createUser(db, {
    email: 'demo@mbbm.asia',
    name: DEMO_NAME,
    biz_name: DEMO_BIZ,
    pass_hash: await hashPassword(DEMO_PASSWORD),
  });
  // createUser 只写 email/name/biz_name/pass_hash，这里补上 username 以支持用户名登录
  await stmt(db, 'UPDATE users SET username=? WHERE id=? AND (username IS NULL OR username=?)', [DEMO_USERNAME, uid, DEMO_USERNAME]).run();
  return { id: uid, created: true, pwd_reset: false };
}

/** 取（或建）某行业的演示账套，返回 workspace_id */
export async function ensureDemoWorkspace(db, userId, industry) {
  const ind = normIndustry(industry);
  const wantName = DEMO_WS_PREFIX + ind;
  const mine = await listMyWorkspaces(db, userId);
  const demoWs = mine.filter((w) => isDemoWsName(w.name));
  let target = demoWs.find((w) => w.name === wantName) || null;

  if (!target && demoWs.length) {
    // 复用一个既有演示账套，直接改造成目标行业（避免账套无限增长）
    const reuse = demoWs.find((w) => w.role === 'owner') || demoWs[0];
    target = reuse;
    if (reuse.name !== wantName) {
      await stmt(db, 'UPDATE workspaces SET name=?, industry=? WHERE id=?', [wantName, ind, reuse.id]).run();
    }
  }

  if (!target) {
    const created = await createWorkspaceOfType(db, userId, {
      name: wantName, type: 'company', industry: ind,
    });
    const wid = (typeof created === 'object' && created !== null) ? created.id : created;
    target = { id: wid, name: wantName, industry: ind, role: 'owner', status: 'initial' };
  }

  await seedWorkspaceByIndustry(db, target.id, ind);
  // 演示账套启用全部功能模块：演示的目的是展示完整能力，且演示数据里本就含凭证/库存，
  // 若照搬行业默认禁用清单（餐饮/超市/批发/服装/电商等行业默认关掉财务五件套），
  // 切换过去后会出现「有凭证却看不到报表」的自相矛盾。
  await setWorkspaceFeatures(db, target.id, null);
  return { workspace_id: target.id, industry: ind, name: wantName };
}

/** 把演示账套的行业切到目标行业（清空业务数据 → 按新行业重建） */
export async function switchDemoIndustry(db, userId, industry) {
  const ind = normIndustry(industry);
  const ws = await ensureDemoWorkspace(db, userId, ind);
  await purgeDemoData(db, ws.workspace_id, ind);
  const data = await seedDemoData(db, userId, ws.workspace_id, ind);
  return { ...ws, ...data };
}

/**
 * 清空演示账套的业务数据（仅限演示账套）。
 * 保留：workspaces / workspace_members / accounts（科目结构）/ categories / warehouses /
 *      workspace_settings / RBAC 配置。清空：商品、库存、往来、单据、凭证、期初余额。
 */
async function purgeDemoData(db, wid, ind) {
  const ws = await first(db, 'SELECT id, name FROM workspaces WHERE id=?', [wid]);
  if (!ws || !isDemoWsName(ws.name)) return { ok: false, error: 'not_demo_workspace' };
  // 明细表（voucher_entries / sales_items / purchase_items）无 owner 列，须经父单子查询删除；
  // 顺序：先删明细，再删主单。
  const deletes = [
    ['voucher_entries', 'DELETE FROM voucher_entries WHERE voucher_id IN (SELECT id FROM vouchers WHERE owner=?)'],
    ['sales_items', 'DELETE FROM sales_items WHERE order_id IN (SELECT id FROM sales_orders WHERE owner=?)'],
    ['purchase_items', 'DELETE FROM purchase_items WHERE order_id IN (SELECT id FROM purchase_orders WHERE owner=?)'],
    ['inventory', 'DELETE FROM inventory WHERE owner=?'],
    ['stock_logs', 'DELETE FROM stock_logs WHERE owner=?'],
    ['products', 'DELETE FROM products WHERE owner=?'],
    ['sales_orders', 'DELETE FROM sales_orders WHERE owner=?'],
    ['purchase_orders', 'DELETE FROM purchase_orders WHERE owner=?'],
    ['customers', 'DELETE FROM customers WHERE owner=?'],
    ['suppliers', 'DELETE FROM suppliers WHERE owner=?'],
    ['vouchers', 'DELETE FROM vouchers WHERE owner=?'],
    // 分类随行业重建（否则切换行业后仍是上一行业的分类，与商品不自洽）；
    // 仓库不重建：多张业务表以 FK 引用 warehouses，删除有外键牵连风险，保留名称中性的演示仓即可。
    ['categories', 'DELETE FROM categories WHERE owner=?'],
  ];
  for (const [t, sql] of deletes) {
    const has = await first(db, `SELECT name FROM sqlite_master WHERE type='table' AND name=?`, [t]);
    if (!has) continue;
    await stmt(db, sql, [wid]).run();
  }
  // 期初余额归零（避免与上一行业数据叠加）
  await stmt(db, 'UPDATE accounts SET init_balance=0 WHERE owner=?', [wid]).run();
  await stmt(db, 'UPDATE workspaces SET status=?, industry=? WHERE id=?', ['initial', ind, wid]).run();
  await setWorkspaceSetting(db, wid, SEED_KEY, null);
  return { ok: true };
}

/* ============================ 演示数据播种 ============================ */
const pickWh = (whs) => (whs || []).find((w) => w.kind === 'hub') || (whs || [])[0] || null;
// 销售出库仓与采购入库仓取同一仓（演示数据自洽：货入哪仓就从哪仓出，避免出现「出库仓无库存」）
const pickSaleWh = (whs) => pickWh(whs);

/**
 * 为演示账套播种完整业务数据（幂等）。
 * 结果结构：{ already, counts:{products,categories,warehouses,customers,suppliers,purchases,sales,vouchers},
 *            opening:{balanced,debit_total,credit_total,diff}, warnings:[] }
 */
export async function seedDemoData(db, userId, wid, industry) {
  const ind = normIndustry(industry);
  const guard = await getWorkspaceSetting(db, wid, SEED_KEY, null);
  const prodCnt0 = await first(db, 'SELECT COUNT(*) AS c FROM products WHERE owner=?', [wid]);
  if (guard && Number(guard.ver) === SEED_VER && Number(prodCnt0?.c || 0) > 0) {
    return { already: true, counts: guard.counts || {}, opening: guard.opening || null, warnings: [] };
  }

  const warnings = [];
  const counts = { products: 0, categories: 0, warehouses: 0, customers: 0, suppliers: 0, purchases: 0, sales: 0, vouchers: 0 };
  const user = { id: userId, name: DEMO_NAME };

  await seedAccounts(db, wid);
  await seedWorkspaceByIndustry(db, wid, ind);

  let cats = await listCategories(db, wid);
  let whs = await listWarehouses(db, wid);
  if (!whs.length) {
    await createWarehouse(db, wid, '总仓', '演示仓', { kind: 'hub', code: 'HUB' });
    whs = await listWarehouses(db, wid);
  }
  if (!cats.length) {
    await createCategory(db, wid, '通用商品', 0);
    cats = await listCategories(db, wid);
  }
  counts.categories = (cats || []).length;
  counts.warehouses = (whs || []).length;
  const catIdByName = new Map((cats || []).map((c) => [c.name, c.id]));
  const wh = pickWh(whs);
  const saleWh = pickSaleWh(whs);

  /* 1) 商品 */
  const goods = demoGoodsFor(ind, cats);
  const products = [];
  for (const g of goods) {
    const pid = await createProduct(db, wid, {
      name: g.name,
      category_id: catIdByName.get(g.cat) || (cats[0] && cats[0].id) || null,
      unit: g.unit,
      cost_price: g.cost,
      sale_price: g.price,
      remark: '演示数据',
    });
    products.push({ ...g, id: (typeof pid === 'object' && pid !== null) ? pid.id : pid });
  }
  counts.products = products.length;

  /* 2) 期初库存（写库存，不经凭证） */
  await setOpeningStocks(db, wid, products.map((p) => ({ product_id: p.id, warehouse_id: wh.id, qty: p.open })));

  /* 3) 期初余额（只写 init_balance；差额进 4001 实收资本） */
  const invValue = +(products.reduce((s, p) => s + p.cost * p.open, 0)).toFixed(2);
  await saveOpeningBalances(db, wid, [
    { code: '1001', balance: 20000 },       // 库存现金
    { code: '1002', balance: 500000 },      // 银行存款
    { code: '1122', balance: 80000 },       // 应收账款
    { code: '1405', balance: invValue },    // 库存商品
    { code: '1601', balance: 200000 },      // 固定资产
    { code: '2001', balance: 150000 },      // 短期借款
    { code: '2202', balance: 120000 },      // 应付账款
  ]);
  const opening = await autoBalanceOpening(db, wid);

  /* 4) 往来单位 */
  const terms = PARTY_TERMS[ind] || { c: '演示客户', s: '演示供应商' };
  const custIds = [];
  const supIds = [];
  const custNames = [`${terms.c}A`, `${terms.c}B`];
  const supNames = [`${terms.s}A`, `${terms.s}B`];
  for (const n of custNames) custIds.push(await createParty(db, 'customers', wid, { name: n, contact: '演示', phone: '13800000000' }));
  for (const n of supNames) supIds.push(await createParty(db, 'suppliers', wid, { name: n, contact: '演示', phone: '13900000000' }));
  counts.customers = custIds.length;
  counts.suppliers = supIds.length;

  const sell = products.filter((p) => Number(p.price) > 0);
  const buy = [...products].sort((a, b) => Number(b.open) - Number(a.open));

  /* 5) 采购入库（2 张，含确认过账） */
  const purchasePlans = [
    { party: supIds[0], items: [buy[1], buy[2]], qty: [30, 40] },
    { party: supIds[1], items: [buy[3], buy[4]], qty: [20, 25] },
  ];
  for (const plan of purchasePlans) {
    const items = plan.items.map((p, i) => ({ product_id: p.id, qty: plan.qty[i], price: p.cost }));
    if (items.some((x) => !x.product_id)) continue;
    const r = await createPurchase(db, wid, {
      supplier_id: plan.party, warehouse_id: wh.id, remark: '演示采购入库', date: Date.now(),
    }, items);
    const oid = (typeof r === 'object' && r !== null) ? (r.id || r.orderId) : r;
    if (!oid) { warnings.push('采购单创建失败'); continue; }
    const cf = await confirmPurchase(db, wid, oid);
    if (cf && cf.error) warnings.push('采购确认失败:' + cf.error); else counts.purchases++;
    const av = await autoVoucherFromOrder(db, wid, 'purchase', oid, user);
    if (av && av.id) {
      const pv = await postVoucher(db, wid, av.id, user);
      if (pv && pv.error) warnings.push('采购凭证过账失败:' + pv.error); else counts.vouchers++;
    } else if (av && av.error) warnings.push('采购凭证生成失败:' + av.error);
  }

  /* 6) 销售出库（3 张，含确认过账） */
  const salePlans = [
    { party: custIds[0], items: [sell[0]], qty: [3] },
    { party: custIds[1], items: [sell[1], sell[3]], qty: [2, 4] },
    { party: custIds[0], items: [sell[2]], qty: [5] },
  ];
  for (const plan of salePlans) {
    const items = plan.items.filter(Boolean).map((p, i) => ({ product_id: p.id, qty: plan.qty[i], price: p.price }));
    if (!items.length || items.some((x) => !x.product_id)) continue;
    const r = await createSale(db, wid, {
      customer_id: plan.party, warehouse_id: saleWh.id, remark: '演示销售出库', date: Date.now(),
    }, items);
    const oid = (typeof r === 'object' && r !== null) ? (r.id || r.orderId) : r;
    if (!oid) { warnings.push('销售单创建失败'); continue; }
    const cf = await confirmSale(db, wid, oid);
    if (cf && cf.error) warnings.push('销售确认失败:' + cf.error); else counts.sales++;
    const av = await autoVoucherFromOrder(db, wid, 'sale', oid, user);
    if (av && av.id) {
      const pv = await postVoucher(db, wid, av.id, user);
      if (pv && pv.error) warnings.push('销售凭证过账失败:' + pv.error); else counts.vouchers++;
    } else if (av && av.error) warnings.push('销售凭证生成失败:' + av.error);
  }

  /* 7) 开账（置 opened，演示账套不消耗用户开账配额） */
  const ow = await openWorkspace(db, wid, userId);
  if (ow && ow.error && ow.error !== 'already_opened') warnings.push('开账失败:' + ow.error);

  const chk = await openingCheck(db, wid);
  const result = {
    already: false,
    counts,
    opening: {
      balanced: !!chk.balanced, debit_total: chk.debit_total, credit_total: chk.credit_total,
      diff: chk.diff, inventory_value: invValue,
    },
    warnings,
  };
  await setWorkspaceSetting(db, wid, SEED_KEY, {
    ver: SEED_VER, industry: ind, at: Date.now(), counts: result.counts, opening: result.opening,
  });
  return result;
}

/* ============================ 一键演示入口 ============================ */
/**
 * 一键进入演示：保证演示账号 + 指定行业的演示账套 + 完整演示数据，返回可直接登录的凭据。
 * industry 缺省 = DEMO_DEFAULT_INDUSTRY。
 */
export async function enterDemo(db, industry) {
  const ind = normIndustry(industry || DEMO_DEFAULT_INDUSTRY);
  const u = await ensureDemoUser(db);
  const ws = await ensureDemoWorkspace(db, u.id, ind);
  const prev = await getWorkspaceSetting(db, ws.workspace_id, SEED_KEY, null);
  const needRebuild = !prev || Number(prev.ver) !== SEED_VER || normIndustry(prev.industry) !== ind;
  let data = { already: true, counts: (prev && prev.counts) || {}, opening: (prev && prev.opening) || null, warnings: [] };
  if (needRebuild) {
    await purgeDemoData(db, ws.workspace_id, ind);
    data = await seedDemoData(db, u.id, ws.workspace_id, ind);
  }
  return {
    username: DEMO_USERNAME,
    password: DEMO_PASSWORD,
    created_user: !!u.created,
    pwd_reset: !!u.pwd_reset,
    workspace_id: ws.workspace_id,
    workspace_name: ws.name,
    industry: ind,
    industries: DEMO_INDUSTRIES,
    demo_workspace_prefix: DEMO_WS_PREFIX,
    seeded: !data.already,
    counts: data.counts || {},
    opening: data.opening || null,
    warnings: data.warnings || [],
  };
}
