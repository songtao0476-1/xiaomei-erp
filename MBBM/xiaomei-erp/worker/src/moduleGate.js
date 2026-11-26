// ============================================================================
// 账套功能模块 · 服务端门禁（v3.28）
// ----------------------------------------------------------------------------
// v3.26 引入 workspaces.features 时，模块开关只作用于前端导航（隐藏入口），
// 接口本身仍可被直接调用 —— 行业模块隔离是「假隔离」：汽配账套把 features 调成
// 不含 machines，仍能 curl /api/machines 拿到整机档案。
//
// 本模块把开关下沉到 API 层：
//   1) RULES 按「先精确、后前缀」顺序把请求路径映射到 MODULES 里的模块 id；
//   2) 命中模块且该模块被账套禁用 → 403 module_disabled（附升级提示，便于前端引导）；
//   3) 未命中任何规则的系统路径（认证/账套/设置/分享/AI/工作台）一律放行，
//      既避免误伤，也保证「关掉模块后仍能进系统工具把它开回来」不自锁。
//
// 设计取舍：用「黑名单式」判定（只拦已知映射），因为新增接口若忘了登记只会
// 保持放宽而不是误拦全站；配合 tools/audit_module_gate.mjs 巡检未登记路径。
// ============================================================================

// 恒放行模块：工作台与 AI 助手是「关多了也得有落地页」的兜底入口
const ALWAYS_ON = new Set(['dash', 'ai']);

// 路径 → 模块映射。顺序敏感：具体路径必须排在它的前缀之前。
// m:null = 显式放行（系统/账套/工具类，不参与硬门禁）
const RULES = [
  // ---- 系统与账套体系：认证、账套、模块设置本身（放行，否则用户无法自助开回模块）----
  { m: null, re: /^\/api\/(auth|me|workspaces|settings|industries|sync|stream|upload|image|health|prefs|custom-fields|entities)/ },

  // ---- 匿名分享链路：凭一次性 token 访问，天然无账套上下文 ----
  { m: null, re: /^\/api\/(share|statement-links)/ },

  // ---- 软隐藏类：工作台/AI/备份/权限 仅前端隐藏入口，后端放行，
  //      防止「关多了没有落地页」或「管理员被锁死无法运维」 ----
  { m: null, re: /^\/api\/(ai|rbac|backup)(\/|$|\?)/ },
  { m: null, re: /^\/api\/reports\/(cockpit|todos)/ },

  // ---- 以下为硬门禁：模块禁用即 403，接口不可绕过 ----
  { m: 'products', re: /^\/api\/products\/(fits|interchange|interchangeables|interchange-group|interchange-candidates)/ },
  { m: 'models', re: /^\/api\/(machine-models|models|parts)(\/|$)/ },
  { m: 'products', re: /^\/api\/products(\/|$)/ },
  { m: 'products', re: /^\/api\/(categories|price-tiers|price-grid|costs)(\/|$|\?)/ },

  // ---- 进销存 ----
  { m: 'purchase', re: /^\/api\/(purchases|purchase-returns)(\/|$|\?)/ },
  { m: 'sale', re: /^\/api\/(sales|returns)(\/|$|\?)/ },
  { m: 'racks', re: /^\/api\/racks?(\/|$|\?)/ },
  { m: 'inventory', re: /^\/api\/(inventory|warehouses|transfers|stocktakes|stocktake-reports|batches|logs\/stock)(\/|$|\?)/ },
  // v3.48 序列号（一物一码）：与批次效期同款，随「库存管理」模块开关。
  // 不单独立模块：存量账套 features 列表里没有新 id，单独立会让老用户既看不到入口也被 403。
  { m: 'inventory', re: /^\/api\/serials(\/|$|\?)/ },

  // ---- 报表（先具体、后通用）----
  { m: 'wreport', re: /^\/api\/reports\/warehouse/ },
  { m: 'inventory', re: /^\/api\/reports\/inventory-health/ },
  { m: 'balances', re: /^\/api\/reports\/trial-balance/ },
  { m: 'ledger', re: /^\/api\/reports\/(ledger|account-balance)/ },
  { m: 'bsheet', re: /^\/api\/reports\/balance-sheet/ },
  { m: 'finance', re: /^\/api\/reports\/cash/ },
  { m: 'reports', re: /^\/api\/reports(\/|$)/ },

  // ---- 财务 ----
  { m: 'finance', re: /^\/api\/(finance|payments|aging)(\/|$|\?)/ },
  { m: 'finance', re: /^\/api\/fpq(\/|$|\?)/ }, // v3.29 富掌柜在线收款（随财务模块开关；异步通知 /api/fpq/notify 在鉴权前放行）
  { m: 'vouchers', re: /^\/api\/vouchers(\/|$|\?)/ },
  { m: 'accounts', re: /^\/api\/accounts(\/|$|\?)/ },

  // ---- 客户与服务 ----
  // v3.46：发票台账/核销归属财务域，但售后工单的「核销开票」环节也要用，
  //         故声明为「任一模块开启即放行」（数组形式），避免关掉财务就发不出票。
  { m: ['finance', 'service'], re: /^\/api\/(invoices|invoice-settle|invoice-settlements)(\/|$|\?)/ },
  { m: 'crm', re: /^\/api\/crm(\/|$)/ },
  { m: 'service', re: /^\/api\/(service-orders|service-commissions|service-material)(\/|$|\?)/ },
  { m: 'machines', re: /^\/api\/machines(\/|$|\?)/ },
  { m: 'parties', re: /^\/api\/(suppliers|customers)(\/|$|\?)/ },

  // ---- 人事 ----
  { m: 'employees', re: /^\/api\/hr(\/|$)/ },
];

/**
 * 路径 → 模块 id。
 * m 为字符串 = 单模块；m 为数组 = 「任一模块开启即放行」（跨域共用能力，如发票）。
 * @returns {{module:string|string[]|null, matched:boolean}} matched=false 表示未登记（放行但可巡检）
 */
export function moduleOfPath(pathname) {
  for (const r of RULES) {
    if (r.re.test(pathname)) return { module: r.m, matched: true };
  }
  return { module: null, matched: false };
}

/** 归一化模块声明为数组（便于统一判定与报错文案） */
function asModules(moduleId) {
  if (!moduleId) return [];
  return Array.isArray(moduleId) ? moduleId : [moduleId];
}

/**
 * 判断某模块是否被账套禁用。
 * @param {{all:boolean, enabled:string[]}} feats getWorkspaceFeatures 的返回
 * @param {string|string[]|null} moduleId 单个模块 id，或「任一即可」的模块数组
 */
export function isModuleDisabled(feats, moduleId) {
  const mods = asModules(moduleId);
  if (!mods.length) return false;
  if (mods.some((id) => ALWAYS_ON.has(id))) return false;
  if (!feats || feats.all) return false;
  return !mods.some((id) => feats.enabled.includes(id));   // 任一开启即放行
}

/**
 * 请求级门禁判定（供 index.js 在鉴权后、路由分发前调用一次）。
 * @returns {null|{error:'module_disabled', module:string, status:number, hint:string}}
 */
export function gateModule(feats, pathname) {
  const { module } = moduleOfPath(pathname);
  if (!isModuleDisabled(feats, module)) return null;
  const mods = asModules(module);
  return {
    error: 'module_disabled',
    module: mods.join('/'),
    status: 403,
    hint: '该功能模块未在「系统工具 → 功能模块」中启用',
  };
}

export const MODULE_RULES = RULES;
