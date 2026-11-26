// 小莓ERP系统 —— Cloudflare Worker 入口
// 路由：/api/auth/* 免鉴权；其余 /api/* 需 Bearer JWT；D1 存数据、R2 存图、AI 智能、DO 实时同步
import {
  json, fail as rawFail, corsPreflight, bearer,
  hashPassword, verifyPassword,
} from './util.js';
// v3.42 一句话开单：自然语言 → 草稿单（规则解析优先，Workers AI 兜底）
import { draftFromText, commitAiOrder, quickCreateEntity, learnAlias } from './aiorder.js';
import {
  getUserById, getUserByEmail, getUserByIdentifier, createUser, createWarehouse,
  getUserPrefs, putUserPrefs,
  listCategories, createCategory, updateCategory, deleteCategory,
  listWarehouses, createWarehouse as createWH, updateWarehouse, deleteWarehouse,
  listProducts, getProduct, createProduct, updateProduct, deleteProduct, createBulkProducts, productStockByWarehouse, findProductByCode,
  listRacks, autoRack, setRack, clearRacks,
  rackView, updateRack, batchUpdateRacks, deleteRack, batchDeleteRacks, importRacks, rackStats,
  parseRackCode, formatRackCode, getRackRule, setRackRule,
  MODULES, MODULE_IDS, featuresForIndustry, disabledForIndustry, getWorkspaceFeatures, setWorkspaceFeatures, parseFeatures,
  listParties, createParty, updateParty, deleteParty, getPartyProfile, findPartyByName,
  loadAliases, setAlias, clearAlias, normAlias,
  listCustomFieldDefs, listAllCustomFieldDefs, upsertCustomFieldDef, deleteCustomFieldDef,
  getEntityAttrsBulk, setEntityAttrs, attachExtraFields,
  getModuleCustomization, setModuleCustomization, applyModuleCustomization, moduleCustomHealth,
  listPriceTiers, createPriceTier, updatePriceTier, deletePriceTier, priceGrid, setProductTierPrices, batchPriceTier, customerPriceMap, priceFor,
  listInventory, adjustInventory, recomputeAllCosts,
  createAssembleOrder, listAssembleOrders, getAssembleOrder, deleteAssembleOrder, confirmAssembleOrder,
  addIncome, updateIncome, voidIncome, listIncomes, incomesByCategory,
  addFundTransfer, listFundTransfers, voidFundTransfer,
  bulkImportProducts, bulkImportParties, normalizePartyTable,
  listPurchases, getPurchase, getPurchaseItems, purchasePrintData, createPurchase, updatePurchase, confirmPurchase, cancelPurchase,
  listSales, getSale, getSaleItems, salePrintData, createSale, updateSale, confirmSale, cancelSale,
  bumpSalePrintCount, bumpPurchasePrintCount, listPrintLogs,
  returnableOfSale, createSaleReturn, getSaleReturn, getSaleReturnDetail, getSaleReturnItems, listSaleReturns, confirmSaleReturn, cancelSaleReturn, returnPrintData,
  returnableOfPurchase, createPurchaseReturn, getPurchaseReturn, getPurchaseReturnDetail, getPurchaseReturnItems, listPurchaseReturns, confirmPurchaseReturn, cancelPurchaseReturn,
  createOrReuseShare, getShareByToken, signShare, listShareForOrder, revokeShare, revokeAllActiveShares,
  getShareRoles, setShareRoles,
  createStatementLink, statementForParty, getStatementByToken, listStatementLinks, revokeStatementLink,
  listTransfers, getTransfer, getTransferItems, createTransfer, confirmTransfer, cancelTransfer,
  reportOverview, reportSalesByDay, reportTopProducts, reportLowStock, reportProfit, reportProfitByDay, reportReorderSuggestions, reportReorderSuggestionsAll, productLastSuppliers, supplierPriceMap, createReorderPurchaseOrders, listStockLogs, reportCashFlow, getRevision,
  createSession, getSession, deleteSession, updateSessionWorkspace,
  systemHasWorkspaces, createWorkspaceOfType, getWorkspaceStatus, ensureOpened, openWorkspace, updateWorkspaceProfile,
  seedWorkspaceByIndustry, normIndustry, listIndustries, listIndustriesDetail, industryTerms, industryNote,
  bootstrapLegacyWorkspace, listMyWorkspaces, createWorkspace, getMemberRole,
  RBAC_ACTIONS, RBAC_MODULES, hasPerm, roleModuleActions, listRbacRoles, rolePermMap, setRbacPerms, currentUserPermSummary, assignMemberRole,
  listDepartments, listDepartmentsTree, createDepartment, updateDepartment, deleteDepartment,
  listPositions, createPosition, deletePosition,
  listEmployees, getEmployee, createEmployee, updateEmployee, deleteEmployee,
  availableMemberUsers, hrSummary,
  peekInvite, createInvite, redeemInvite, listWorkspaceMembers, listActiveInvites, revokeInvite, leaveWorkspace, getWorkspaceInfo,
  createRegisterCode, redeemRegisterCode, listRegisterCodes, revokeRegisterCode,
  createPayment, voidPayment, listPayments, partyBalance, agingReport,
  listSerials, serialStats, registerSerials, traceSerial, serialTransit, serialWarranty, SERIAL_STATUS,
  listAvailableSerials,
  planAdjustSerials, commitAdjustSerials,
  crmOverview, crmCustomerList, crmCustomerDetail, crmUpdateCustomer,
  addCustomerActivity, listCustomerActivities, deleteCustomerActivity,
  listLeads, createLead, updateLead, deleteLead, convertLeadToCustomer,
  listOpportunities, createOpportunity, updateOpportunity, deleteOpportunity,
  createStockTake, listStockTakes, getStockTake, getStockTakeItems, setStockTakeItemCount, completeStockTake, cancelStockTake,
  submitStockTakeForReview, rejectStockTake, stockTakeDiffReport,
  getStockTakeReport, listStockTakeReports,
  exportModuleCsv,
  listBatches, batchExpiring, initBatchesFromStock, traceBatches, reportInventoryHealth, reportCockpit, reportTodos,
  listMachineModels, createMachineModel, updateMachineModel, deleteMachineModel,
  setProductModelFits, getProductModelFits, partsFitModel, setModelFits,
  listInterchangeables, addInterchangeable, removeInterchangeable, interchangeCandidates, listInterchangeableGroup,
  warehouseReportList, warehouseReportDetail,
  listMachines, createMachine, updateMachine, deleteMachine, machineServiceHistory,
  listServiceOrders, getServiceOrder, createServiceOrder, updateServiceOrder, confirmServiceOrder, cancelServiceOrder,
  serviceReturnItem, serviceTransferToSale, finishServiceOrder,
  listInvoices, createInvoice, voidInvoice,
  getInvoice, settleInvoice, voidInvoiceSettlement, invoiceSettleCandidates, invoiceSummary, settleStatusOf,
  serviceCommissionSetting, setServiceCommissionSetting, calcServiceCommission, listServiceCommissions, payServiceCommission,
  addExpense, updateExpense, voidExpense, listExpenses, expensesByCategory,
  financeTransactions, financeOverview, financePnl,
  // v3.37 标签与打印：输出设置走通用账套 KV（workspace_settings），零 schema 迁移
  getWorkspaceSetting, setWorkspaceSetting,
  getStockPolicy, setStockPolicy,
  // v3.52 工作台布局（账套级 KV）与客户出库记忆（只读聚合）
  getDashLayout, setDashLayout, dashLayoutMeta,
  getCustomerReorder,
  // v3.71 会员营销 / 零售收银 / 借入借出 / 业绩提成
  listMembers, getMember, createMember, updateMember, deleteMember,
  rechargeMember, adjustMemberPoints, listMemberPointsLog, listMemberRecharges, listMemberConsumes,
  listCoupons, issueCoupon, voidCoupon,
  createPosSale,
  listBorrowOrders, getBorrowOrder, getBorrowItems, createBorrowOrder, returnBorrowOrder, deleteBorrowOrder,
  commissionStats, commissionDetail,
  // v3.72 对标智慧商贸：套餐/智能开单/BI客户排行/账单确认/待出入库/云打印
  listCombos, getCombo, createCombo, updateCombo, deleteCombo,
  recommendForCustomer,
  reportTopCustomers, reportInventoryDistribution,
  confirmShare, listConfirmationsForOrder,
  markOrderShipped, markOrderReceived,
  createPrintTask, listPrintTasks, reprintPrintTask, finishPrintTask, getPrintTaskByToken,
  getWaitIOOrders,
  // v3.73 精细运营6项（迁移034）：客户专属价 / RFM / 促销 / 配货 / 审计 / 账期
  logAudit, listAuditLogs, clearAuditLogs,
  listCustomerPrices, saveCustomerPrices, deleteCustomerPrice, getCustomerPriceMap,
  refreshRfm, listRfmStats,
  listPromotions, savePromotion, deletePromotion, matchPromotions,
  pickingCandidates, listPickings, createPicking, confirmPicking, cancelPicking,
  saveCreditDays,
  // v3.30 期初开账：开账配额/快照/期初库存（均走 workspace_settings，零 schema 迁移）
  FREE_OPENING_QUOTA, openingQuota, recordOpening, getOpeningSnapshot, setOpeningSnapshot, setOpeningStocks,
  // v3.74 运营层（迁移035）：信用额度 / 经营目标 / 到期提醒 / 催收记录
  // v3.81：这一组函数在 store.js 早有导出，却整段漏写 import —— 接口一律 ReferenceError 500，
  // 前端只能靠 try/catch 降级（往来单位页曾因此整页空白）。补回归用例后不再允许脱节。
  creditOverview, listMonthlyGoals, saveMonthlyGoal, deleteMonthlyGoal, goalProgress,
  dueSummary, addCollectionRecord, listCollectionRecords,
  // v3.82：同组还有两个漏网（信用额度写入 / 账龄桶），探针实测 3 个接口 ReferenceError。
  // 护栏：v382_deep_water.test.mjs 逐条打这三个接口，杜绝「补一批漏一批」。
  setPartyCreditLimit, agingBuckets,
  // v3.75 高价值能力6项（迁移036）：对账区间 / 预警中心 / 批量调价+价格历史 / 单据附件 / 经营快报 / 库存上下限
  statementForPartyRange, alertCenter, bulkAdjustPrice, listPriceHistory,
  addDocAttachment, listDocAttachments, deleteDocAttachment,
  dailyBrief, businessBrief, bulkSetStockLimits,
  // v3.76 高价值功能2（迁移037）：审批流 / 消息中心 / 常用单据模板 / 草稿箱 / 客户关怀 / 数据回收站
  submitApproval, listApprovalFlows, reviewApproval, listApprovalLogs, getApprovalFlow, countPendingApprovals,
  createMessage, listMessages, markMessageRead, markAllMessagesRead, unreadMessageCount,
  saveDocTemplate, listDocTemplates, deleteDocTemplate,
  listDrafts, deleteDraft,
  saveCareRecord, listCareRecords, careTodoList,
  recycleList, restoreDeleted, purgeDeleted,
  softDeleteProduct, softDeleteParty, softDeleteOrder,
  // v3.77 高价值功能3（迁移038）：单据编号规则 / 系统参数 / 业绩排行增强 / 成本核算 / 快捷收藏
  getDocNumberRules, saveDocNumberRule, previewNextNumbers,
  getSysParams, saveSysParams,
  reportStaffRanking, reportSalesHourly,
  reportCostSummary, reportCostChanges,
  listSupplierQuotes, saveSupplierQuote, deleteSupplierQuote, quoteCompareForProduct, bestQuoteMap,
  reportWarehouseValue, salesMonthly, forecastRule,
  getGoalSplit, suggestGoalWeeks, saveGoalWeeks, saveGoalAssignments, goalStaffProgress,
  // v3.113 销售报价单（新增模块）：建/查/改/删/转单/状态机
  createSalesQuote, getSalesQuote, listSalesQuotes, updateSalesQuote, deleteSalesQuote, setSalesQuoteStatus, convertSalesQuoteToSale,
} from './store.js';
// v3.61「容差 / 日期」单一真源：容差常量只定义在 eps.js，避免 fpq、accounting、前端各写一份；
// day.js 提供站点时区日期，修掉 Workers(UTC) 运行时「北京 0:00–8:00 逾期少算 1 天」的缺陷。
import { INV_EPS, MONEY_EPS } from './eps.js';
import { dayStr, tzOffsetOf, fmtDateTime } from './day.js';
import {
  seedAccounts, listAccounts, createAccount, updateAccount,
  createVoucher, updateVoucher, postVoucher, voidVoucher, getVoucher, listVouchers, deleteVoucher,
  reportTrialBalance, reportAccountBalance, reportLedger, reportBalanceSheet, autoVoucherFromOrder, closingVoucher,
  DEFAULT_ACCOUNTS, ACC,
  // v3.30 期初开账：期初余额录入 / 试算平衡 / 一键平衡
  OPENING_CORE, saveOpeningBalances, getOpeningBalance, openingCheck, autoBalanceOpening,
} from './accounting.js';
import { renderShareHtml, renderShareError, renderPrintShareHtml } from './shareRender.js';
import { renderStatementHtml, renderStatementError } from './statementRender.js';
import { aiAnswer, aiForecast, genForecastInsight } from './ai.js';
import { moduleOfPath, gateModule } from './moduleGate.js';
// 富掌柜（富友）在线收款模块（v3.29）：独立子模块，凭据走环境变量，未配置时自动停用
import { handleFpqRoutes, handleFpqNotify } from './fpq/index.js';
import { getFpqOrderById, fpqShareView } from './fpq/store.js';
// 演示账号与行业模板演示（v3.56）：一键进入演示 / 演示账套按行业重建
import {
  enterDemo, switchDemoIndustry,
  DEMO_USERNAME, DEMO_INDUSTRIES, DEMO_DEFAULT_INDUSTRY, DEMO_WS_PREFIX,
} from './demo.js';
export { Realtime } from './realtime.js';

async function body(req) { try { return await req.json(); } catch (e) { return {}; } }

async function requireAuth(req, env) {
  const token = bearer(req);
  const session = token ? await getSession(env.DB, token) : null;
  if (!session) return { error: true, response: fail('unauthorized', 401) };
  const u = await getUserById(env.DB, session.owner);
  if (!u) return { error: true, response: fail('unauthorized', 401) };
  // 校验 active workspace 仍是成员（防止被踢出后仍能操作）
  const role = await getMemberRole(env.DB, session.activeWorkspaceId, session.owner);
  if (!role) return { error: true, response: fail('workspace_access_denied', 403) };
  return { error: false, user: u, activeWorkspaceId: session.activeWorkspaceId, role };
}

// 网点仓库增删改的校验错误 → 人类可读中文
function whErrMsg(r) {
  const map = {
    code_dup: '该网点编码已存在',
    parent_not_found: '上级网点不存在',
    parent_not_hub: '服务站只能挂靠到中心库/总仓下',
    parent_self: '上级网点不能是自身',
    parent_cycle: '上级网点构成循环，请检查',
    has_inventory: '该网点仍有库存，请先移走或盘点清零后再删',
    has_batches: '该网点仍有批次库存，无法删除',
    has_children: '该网点下仍有子网点，请先解除挂靠',
    has_machines: '该网点仍有整机在库，无法删除',
    not_found: '网点不存在',
  };
  return map[r.error] || r.error || '操作失败';
}

function notify(env, owner, table) {
  try {
    const id = env.REALTIME.idFromName(String(owner));
    const hub = env.REALTIME.get(id);
    hub.fetch(new Request('https://do/broadcast', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-owner': String(owner) },
      body: JSON.stringify({ type: 'update', table, ts: Date.now() }),
    })).catch(() => {});
  } catch (e) {}
}

// 服务工单全流程(v3.21)错误码 → 中文文案
const SVC_ERR = {
  not_found: '工单不存在', not_issued: '尚未领料开工', bad_status: '当前状态不可执行该操作',
  item_not_found: '领料行不存在', qty_required: '数量必须大于0', over_return: '退库数量超过已领未退余量',
  over_transfer: '转销数量超过已领未转余量', lines_required: '请选择要转销的配件行', no_valid_lines: '没有可转销的有效行',
  sale_confirm_failed: '转销销售单确认失败', amount_required: '金额必须大于0', over_invoice: '开票金额超过可开票余额',
  already_void: '已作废', already_paid: '已发放', tech_required: '请先指定维修技师(领料人)',
  unsettled_first: '工单尚未收齐全款，不能完工', unsettled: '工单尚有未收款', tech_not_found: '技师不存在',
  no_items: '工单没有领料明细', insufficient: '库存不足（如需先出后补，请在「实时库存」开启「允许负库存」）', insufficient_expired: '含已过期批次不可出库',
  insufficient_expiring: '未过期批次可售量不足', order_cancelled: '订单已取消', already: '已完成',
  // v3.46 发票核销
  over_settle: '核销金额超过未核销余额', has_settlement: '该发票已有核销记录，请先反核销再作废',
  payment_not_found: '关联的收付款单不存在', payment_voided: '关联的收付款单已作废',
  payment_dir_mismatch: '收付款单方向与发票不符（销项配收款 / 进项配付款）', bad_direction: '发票方向参数不合法',
  // v3.85 写操作业务失败统一 4xx：后端直接给中文，三端不必各维护一份映射
  target_not_found: '目标不存在或已被删除', machine_no_required: '请填写机号',
  bad_ref_type: '该单据类型不支持审批', already_pending: '该单据已提交审批，请勿重复提交',
  not_pending: '该审批已处理，请勿重复操作', name_required: '请填写模板名称',
  customer_required: '请选择客户', invalid_alias: '别名不合法',
  alias_store_unavailable: '别名存储暂不可用', not_saved: '别名未保存',
  invalid: '别名内容不合法', alias_too_short: '别名太短', invalid_scope: '别名作用域不合法',
  ref_not_found: '关联的商品或往来单位不存在', same_as_name: '别名与名称相同，无需保存',
  name_conflict: '别名与其它名称冲突',
  // v3.87 开单确认链路：与 web/index.html 的 ERR_MSG 对齐，后端一次给中文，
  // 三端不再各维护一份映射（小程序/安卓只看 HTTP status 与 error 原文）。
  serial_required: '该商品需逐件登记序列号，请在网页端或安卓端开单',
  serial_qty_mismatch: '序列号件数量与已登记序列号件数不一致',
  insufficient_machine: '该机型在该仓无足够在库整机，无法出库',
  machine_unavailable: '所选机号已不在库/已售/不在该仓，请重新选择',
  not_draft: '仅草稿单可编辑', cancelled: '该单据已作废',
  owner_locked: '老板（超管）权限不可修改',
  // v3.100 组装/拆卸整机件联动：后端一次给中文，三端不再各维护一份映射
  serial_not_tracked: '该商品未启用序列号追踪，不应传序列号',
  serial_not_found: '序列号不存在，请先登记',
  serial_wrong_product: '序列号不属于该商品',
  serial_not_instock: '该序列号不是在库状态，不能耗用',
  serial_wrong_warehouse: '序列号不在本单仓库，请先调拨归位',
  serial_duplicate: '同一张单里序列号重复',
  serial_exists: '产出的序列号已存在，不能重复登记',
  already_confirmed: '该单据已确认，请勿重复操作',
  // CRM（v4.x）：P1/P2 缺陷修复新增的稳定错误码 -> 中文
  duplicate_customer: '已存在同名客户/供应商',
  lead_already_converted: '该线索已转为客户，请勿重复转换',
  invalid_stage: '商机阶段不合法',
  bad_closed_at: '成交日期格式不合法',
  id_required: '缺少记录ID',
  // P3-5：补齐 store 层返回但此前缺中文的业务码（wr() 未命中会原样回传英文码给用户）
  already_cancelled: '该单据已取消',
  already_closed: '已结案，请勿重复操作',
  already_completed: '已完成，请勿重复操作',
  already_converted: '已转换，请勿重复操作',
  already_member: '该成员已在该账套中',
  already_opened: '账套已开账',
  already_received: '已收货，请勿重复操作',
  already_shipped: '已发货，请勿重复操作',
  already_signed: '已签收，请勿重复操作',
  already_voided: '已作废，请勿重复操作',
  at_least_one: '至少需要一条记录',
  bad_args: '请求参数有误',
  bad_customer: '客户信息有误',
  bad_doc_type: '单据类型不正确',
  bad_entity_type: '对象类型不正确',
  bad_export_type: '不支持的导出类型',
  bad_from_status: '源状态不正确',
  bad_id: '记录ID不正确',
  bad_kind: '类型不正确',
  bad_order: '单据信息有误',
  bad_order_kind: '单据种类不正确',
  bad_parent: '上级对象不正确',
  bad_product: '商品信息有误',
  bad_ref: '关联单据不正确',
  bad_role: '角色不正确',
  bad_roles: '角色组合不正确',
  bad_rows: '明细数据有误',
  bad_signature: '签名校验失败，请重新操作',
  bad_supplier: '供应商信息有误',
  bad_table: '数据表不存在',
  bad_to_status: '目标状态不正确',
  bad_transition: '当前状态不允许该流转',
  bad_type: '类型不正确',
  bad_user: '用户信息有误',
  bad_value: '填写值不合法',
  bad_warehouse: '仓库信息有误',
  balance_insufficient: '余额不足',
  change_required: '请填写变更内容',
  code_dup: '编码重复，请换一个',
  completed_cannot_cancel: '已完成的单据不能取消',
  converted_cannot_delete: '已转换的记录不能删除',
  converted_cannot_edit: '已转换的记录不能编辑',
  converted_locked: '已转换，不可修改',
  coupon_not_active: '优惠券未生效或已过期',
  coupon_not_found: '优惠券不存在',
  credit_exceeded: '已超出授信额度',
  cross_workspace_ref: '不能引用其他账套的数据',
  customer_required_for_direct: '直销出库必须选择客户',
  dup: '记录重复，请勿重复提交',
  duplicate: '记录重复，请勿重复提交',
  empty: '内容不能为空',
  exhausted: '使用次数已用尽',
  expired: '已过期',
  expired_cannot_edit: '已过期的记录不能编辑',
  forbidden: '无权执行该操作',
  has_batches: '存在批次记录，不能删除',
  has_children: '存在下级数据，不能删除',
  has_employees: '存在关联员工，不能删除',
  has_fit: '存在适配关系，不能删除',
  has_inventory: '存在库存记录，不能删除',
  has_machine: '存在关联机号，不能删除',
  has_machines: '存在关联机号，不能删除',
  has_service: '存在服务记录，不能删除',
  in_use: '正在使用中，不能操作',
  invalid_code: '邀请码无效',
  item_dup: '明细重复',
  item_invalid: '明细数据不合法',
  items_required: '请至少填写一条明细',
  locked: '已锁定，不可修改',
  locked_items: '存在锁定的明细',
  member_in_use: '该成员仍在使用中，不能移除',
  member_not_found: '成员不存在',
  method_required: '请选择方式',
  model_dup: '型号重复',
  model_not_found: '型号不存在',
  need_warehouse: '请先选择仓库',
  not_active: '未激活',
  not_approved: '尚未审批通过',
  not_confirmed: '尚未确认',
  not_member: '你不是该账套的成员',
  not_reviewed: '尚未审核',
  not_reviewing: '该单据不在审核中',
  nothing: '没有可处理的数据',
  nothing_to_return: '没有可退货的明细',
  order_missing: '缺少关联单据',
  over_payment: '付款金额超出应付金额',
  owner_assign_disallowed: '不能变更所有者',
  owner_cannot_leave: '所有者不能退出该账套',
  owner_only: '仅所有者可执行该操作',
  parent_as_child: '上级不能同时作为下级',
  parent_cycle: '上级关系存在循环',
  parent_not_found: '上级对象不存在',
  parent_not_hub: '上级必须是集散仓',
  parent_qty_required: '请填写上级数量',
  parent_required: '请选择上级对象',
  parent_self: '上级不能是自己',
  partially_returned: '已部分退货，不能执行该操作',
  party_not_found: '往来单位不存在',
  points_insufficient: '积分不足',
  product_not_found: '商品不存在',
  quota_exceeded: '已超出配额',
  revoked: '已撤销',
  rows_empty: '明细不能为空',
  same_method: '与当前方式相同',
  scope_required: '请选择适用范围',
  self: '不能选择自己',
  self_parent: '不能把自己设为上级',
  serial_bad_status: '序列号当前状态不可执行该操作',
  serial_transit_failed: '序列号在途处理失败',
  slot_taken: '该位置已被占用',
  source_not_confirmed: '来源单据尚未确认',
  source_not_found: '来源单据不存在',
  stock_not_enough: '库存不足',
  supplier_required: '请选择供应商',
  supplier_required_for_direct: '直购入库必须选择供应商',
  table_invalid: '数据表不合法',
  type_invalid: '类型不合法',
  user_bound: '该用户已绑定其他账号',
  value_required: '请填写该项',
  warehouse_not_found: '仓库不存在',
  warehouse_required: '请选择仓库',
};
function svcErrMsg(r) {
  const base = SVC_ERR[r && r.error] || (r && r.error) || '操作失败';
  if (r && r.error === 'over_invoice' && r.max !== undefined) return `${base}（最多 ${r.max}）`;
  if (r && r.error === 'over_settle' && r.max !== undefined) return `${base}（最多 ${r.max}）`;
  if (r && r.error === 'has_settlement' && r.settled_amt !== undefined) return `${base}（已核销 ${r.settled_amt}）`;
  if (r && r.error === 'payment_dir_mismatch' && r.need) return `${base}（需要${r.need === 'pay' ? '付款' : '收款'}单）`;
  if (r && (r.error === 'over_return' || r.error === 'over_transfer') && r.avail !== undefined) return `${base}（可用 ${r.avail}）`;
  if (r && r.error === 'unsettled_first' && r.due !== undefined) return `工单尚欠 ${r.due}，先核销收款再完工`;
  if (r && r.error === 'unsettled' && r.due !== undefined) return `工单尚欠 ${r.due}`;
  return base;
}

// v3.87 业务失败文案统一出口：error 恒为「码」，额外挂 message 中文。
// 🔴 绝不能把 error 直接换成中文：web/index.html 的确认出库靠 error==='insufficient'
// 弹「是否允许负库存」二次确认，改文案会让该分支失效（禁无差别中性化）。
// 小程序/安卓此前只能显示 insufficient / serial_required 这类原始码 ⇒ 现在直接读 message，
// 与 v3.85「后端给中文、三端不各维护映射」同口径。extra 可覆盖 message。
function fail(msg, status = 400, extra = {}) {
  const m = (typeof msg === 'string' && Object.prototype.hasOwnProperty.call(SVC_ERR, msg))
    ? SVC_ERR[msg] : '';
  if (m) return rawFail(msg, status, { message: m, ...extra });
  // P3-5b：历史写法直接 fail('名称必填') 这类中文自由文本，此前没有 message 字段，
  // 三端取词只能靠 error 兜底。统一补 message，保证「任一错误响应都带中文 message」。
  const t = (typeof msg === 'string') ? msg.trim() : '';
  return rawFail(msg, status, { message: (t || '请求无法完成'), ...extra });
}

// v3.85 写操作结果统一出口。🔴 小程序 / 安卓客户端只看 HTTP status：
// 200 + {error} 或 200 + {ok:false} 会被当成成功 ⇒ 界面显示「已保存」但库里没写，
// 且不报错、日志无异常。所有写路由直接返回 store 结果时必须走 wr()，
// 业务失败一律 400 并复用 SVC_ERR 给中文；成功原样返回。
function wr(r) {
  if (r && typeof r === 'object' && (r.error || r.skipped || r.ok === false || r.ok === 0 || r.success === false)) {
    const code = r.error || r.skipped || 'target_not_found';
    // SVC_ERR.not_found 是工单模块的「工单不存在」；审批/模板/关怀等非工单写操作
    // 借这个码会显示错对象，统一换成通用文案（工单路由自有 svcErrMsg 不受影响）。
    const msg = code === 'not_found' ? SVC_ERR.target_not_found : svcErrMsg({ ...r, error: code });
    return fail(msg, 400, r.skipped ? { skipped: r.skipped } : {});
  }
  return json(r);
}

function openStream(request, env, owner) {
  const id = env.REALTIME.idFromName(String(owner));
  const hub = env.REALTIME.get(id);
  return hub.fetch(new Request(request.url, { method: 'GET', headers: { 'x-owner': String(owner) } }));
}

async function upload(request, env, owner) {
  try {
    const form = await request.formData();
    const file = form.get('file');
    if (!file || typeof file.arrayBuffer !== 'function') return fail('no file');
    const buf = await file.arrayBuffer();
    const ct = file.type || 'image/jpeg';
    const ext = (ct.split('/')[1] || 'jpg').replace('+xml', '').replace('jpeg', 'jpg');
    const key = `products/${owner}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
    await env.FILES.put(key, buf, { httpMetadata: { contentType: ct } });
    return json({ key, url: `/api/image/${key}` });
  } catch (e) { return fail('upload failed: ' + e.message); }
}

async function serveImage(env, key) {
  const obj = await env.FILES.get(key);
  if (!obj) return fail('not found', 404);
  return new Response(obj.body, {
    headers: {
      'content-type': obj.httpMetadata?.contentType || 'image/jpeg',
      'cache-control': 'public, max-age=86400',
      'access-control-allow-origin': '*',
    },
  });
}

/* ============================================================================
 * 2026-09-24 免费化 · 惰性定时（Lazy Cron）+ 分片备份
 *
 * 背景：账号级 Cron 上限 5 个/账号，家族原有 4 条需收敛到 1 条（让给 xiaomei-ai 每小时认知循环）。
 *      本 Worker 的 [triggers] cron 已注释，改为「被访问即补跑」：每次 HTTP 请求顺带检查
 *      「今天的分片备份是否齐」，缺则响应后补跑——不占用任何 cron 配额。
 *
 * 为什么改成分片：免费档单请求 subrequest 上限 50，原实现「一次性 dump 全部 owner × 13 张表
 *      → 一个大 JSON 写 R2」在多 owner 时必然撞墙（13×N+ 次 D1 查询），撞墙=整次备份作废。
 *      现按 owner 分片写 backups/<date>/<owner>.json，单次最多处理 BACKUP_SLICE_FREE 个 owner
 *      （2×13 表 ≈ 26 次 IO，稳在 50 以内；付费档不切、仍是原聚合单文件语义）。
 *      幂等：以 R2 中已存在的分片为判据，重复触发不会重跑已完成的分片。
 * ========================================================================== */
const BACKUP_TABLES = ['categories', 'warehouses', 'products', 'inventory', 'suppliers', 'customers',
  'purchase_orders', 'purchase_items', 'sales_orders', 'sales_items', 'transfers', 'transfer_items', 'stock_logs'];
const BACKUP_NO_OWNER = new Set(['purchase_items', 'sales_items', 'transfer_items']);
const BACKUP_SLICE_FREE = 2;   // 免费档单次最多备份的 owner 数（2×13 表 ≈ 26 次 IO，留足余量）
const BACKUP_DELETE_MAX = 10;  // 单次清理最多删的对象数（同样为免费档 subrequest 留余量）

function isFreeTierEnv(env) { return String((env && env.FREE_TIER) || '') === '1'; }

/** 每日备份（分片；付费档保持原聚合单文件语义）。 */
async function runDailyBackup(env) {
  const db = env.DB;
  // v3.61：备份按「站点时区日期」分片，与账套业务日期同口径（原先 UTC 日期，中国用户早上看到的是昨天的备份目录）
  const date = dayStr(Date.now(), tzOffsetOf(env));
  const free = isFreeTierEnv(env);
  const owners = (await db.prepare('SELECT id FROM users').all()).results.map((u) => u.id);
  const done = new Set();
  if (free) {
    try {
      const l = await env.FILES.list({ prefix: `backups/${date}/` });
      for (const o of l.objects) done.add(String(o.key).split('/').pop().replace(/\.json$/, ''));
    } catch (_) {}
  }
  const pending = free ? owners.filter((o) => !done.has(String(o))) : owners;
  const limit = free ? BACKUP_SLICE_FREE : pending.length;
  const dump = {};
  let n = 0;
  for (const o of pending) {
    if (n >= limit) break;
    const ud = {};
    for (const t of BACKUP_TABLES) {
      const sql = BACKUP_NO_OWNER.has(t) ? `SELECT * FROM ${t}` : `SELECT * FROM ${t} WHERE owner=?`;
      const args = BACKUP_NO_OWNER.has(t) ? [] : [o];
      ud[t] = (await db.prepare(sql).bind(...args).all()).results;
    }
    n++;
    if (free) await env.FILES.put(`backups/${date}/${o}.json`, JSON.stringify(ud), { httpMetadata: { contentType: 'application/json' } });
    else dump[o] = ud;
  }
  if (!free) await env.FILES.put(`backups/${date}.json`, JSON.stringify(dump), { httpMetadata: { contentType: 'application/json' } });
  // 保留策略：按"日期"归档单位（兼容旧的 <date>.json 与新的 <date>/ 两种形态）
  const retain = parseInt(env.BACKUP_RETAIN || '14', 10);
  try {
    const all = await env.FILES.list({ prefix: 'backups/' });
    const keys = all.objects.map((o) => String(o.key));
    const days = [...new Set(keys.map((k) => (k.match(/^backups\/(\d{4}-\d{2}-\d{2})/) || [])[1]).filter(Boolean))].sort();
    const drop = days.slice(0, Math.max(0, days.length - retain));
    let deleted = 0;
    for (const d of drop) {
      for (const k of keys.filter((x) => x.startsWith(`backups/${d}`))) {
        if (deleted >= BACKUP_DELETE_MAX) break;
        try { await env.FILES.delete(k); deleted++; } catch (_) {}
      }
      if (deleted >= BACKUP_DELETE_MAX) break;
    }
  } catch (_) {}
  return { ok: true, date, mode: free ? 'sharded' : 'aggregate', owners: owners.length, processed: n };
}

/**
 * 惰性定时入口（免费化）：判断"今天是否还有没备完的分片"，有才在响应后补跑。
 * 节流：同实例 5 分钟内最多检查一次（避免每个请求都多花 1~3 次 IO）；确认齐全后当天不再查。
 */
async function maybeDailyBackup(env, ctx) {
  if (!env || !env.FILES || !env.DB) return;
  const today = dayStr(Date.now(), tzOffsetOf(env));
  if (globalThis.__xmBackupDone === today) return;
  const now = Date.now();
  if (globalThis.__xmBackupCheckAt && now - globalThis.__xmBackupCheckAt < 5 * 60 * 1000) return;
  globalThis.__xmBackupCheckAt = now;
  const free = isFreeTierEnv(env);
  try {
    if (!free) {
      const head = await env.FILES.head(`backups/${today}.json`);
      if (head) { globalThis.__xmBackupDone = today; return; }
    } else {
      const owners = (await env.DB.prepare('SELECT id FROM users').all()).results.map((u) => u.id);
      if (!owners.length) { globalThis.__xmBackupDone = today; return; }
      const l = await env.FILES.list({ prefix: `backups/${today}/` });
      const done = new Set(l.objects.map((o) => String(o.key).split('/').pop().replace(/\.json$/, '')));
      if (owners.every((o) => done.has(String(o)))) { globalThis.__xmBackupDone = today; return; }
    }
  } catch (_) { return; }
  try { await runDailyBackup(env); } catch (_) {}
}

export default {
  // 2026-09-24 免费化 · 惰性定时：cron 已注释，改由「被访问即补跑」维持每日备份（详见 maybeDailyBackup）
  async fetch(request, env, ctx) {
    if (ctx) ctx.waitUntil(maybeDailyBackup(env, ctx));
    const url = new URL(request.url);
    const p = url.pathname;
    const method = request.method;
    if (method === 'OPTIONS') return corsPreflight();
    if (p === '/api' || p === '/api/') return json({ name: '小莓ERP系统 API', ok: true });
    // 静态前端由 ASSETS 提供（同域一体：erp.mbbm.asia/ 即 SPA，/api/* 与 /share/* 走下方业务）
    if (!p.startsWith('/api/') && !p.startsWith('/share/') && !p.startsWith('/print/t/')) {
      if (method === 'GET' || method === 'HEAD') {
        try {
          const a = await env.ASSETS.fetch(request);
          // ASSETS 命中（含 /pay.html 等带扩展名精确资源）直接返回
          if (a && a.status !== 404) return a;
          // v3.58 语义修正：带扩展名的静态资源确实不存在时应返回 404。
          // 此前这类请求会穿透到下方鉴权门返 401，让「文件不存在」看起来像「未登录」，
          // 排查资源路径错误时极易误导（且 no-store 避免 CDN 长期缓存 404）。
          const hasExt = /\.[a-z0-9]+$/i.test(p);
          if (p !== '/' && hasExt) {
            return new Response('Not Found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
          }
          // html_handling=none 下 Cloudflare 不做目录索引 / SPA 回退：
          // 友好 URL（根路径 / 与无扩展名业务页，如 /dashboard、/login）手动回退 index.html
          if (p === '/' || !hasExt) {
            const idx = await env.ASSETS.fetch(new Request(new URL('/index.html', request.url)));
            if (idx && idx.status === 200) {
              // v3.58 缓存头一致性修复：此前 SPA 回退手工构造 Response 并硬编码 cache-control: no-cache，
              // 会覆盖 web/_headers 中 `/` 与 `/index.html` 的 max-age=60 策略，
              // 导致从根路径 / 或无扩展名业务页（/dashboard、/login 等）进入系统时每次都要回源。
              // 改为沿用 ASSETS 子请求已应用的缓存头（保持 _headers 单一事实源），仅在缺失/被降级时兜底。
              const h = new Headers(idx.headers);
              h.set('content-type', 'text/html; charset=utf-8');
              const cc = h.get('cache-control') || '';
              if (!cc || /no-cache|max-age=0/.test(cc)) h.set('cache-control', 'public, max-age=60, must-revalidate');
              return new Response(method === 'HEAD' ? null : idx.body, { status: 200, headers: h });
            }
          }
        } catch (e) { /* fallthrough */ }
      }
    }
    if (p === '/api/health') return json({ ok: true, ts: Date.now() });

    // ---- 免鉴权：富掌柜支付结果异步通知（富友服务器回调，无 JWT；验签由模块内部完成）----
    if (p === '/api/fpq/notify') {
      if (method === 'POST') return await handleFpqNotify(request, env);
      return fail('method_not_allowed', 405);
    }

    // ---- 免鉴权：收款账单公开页（2026-09-12 远程收款链接）----
    // 商户在网页端收款台生成主扫收款单后，把 /pay.html?o=<id> 发给客户；
    // 客户在微信/浏览器打开即可看到收款二维码并扫码/长按识别付款，状态由本接口轮询。
    // 仅返回 fpqShareView 收敛后的最小字段（无 transaction_id / party_id / payment_id 等敏感信息）。
    {
      const m = p.match(/^\/api\/fpq\/share\/(\d+)$/);
      if (m && method === 'GET') {
        const o = await getFpqOrderById(env.DB, +m[1]);
        if (!o) return json({ error: 'not_found' }, 404);
        return json({ ok: true, order: fpqShareView(o) }, 200, { 'cache-control': 'no-store' });
      }
    }

    // ---- 免鉴权：电子单据分享（按 token 取公开快照 / 在线签字）----
    {
      const m = p.match(/^\/share\/([a-f0-9]+)$/);
      if (m) {
        const token = m[1];
        if (method === 'GET') {
          const r = await getShareByToken(env.DB, token);
          if (r.error) return new Response(renderShareError(r.error), { status: r.error === 'not_found' ? 404 : 410, headers: { 'content-type': 'text/html; charset=utf-8' } });
          // 传当前完整 URL 供在线确认页渲染二维码（扫码直达同页电子单据）
          return new Response(renderShareHtml(r, new URL(request.url).href), { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
        }
        if (method === 'POST') {
          const b = await body(request);
          const ip = request.headers.get('cf-connecting-ip') || '';
          const r = await signShare(env.DB, token, { role: String(b.role || ''), signerName: b.name, imageData: b.image_data, ip });
          if (r.error) {
            // BUG-6 修复：重复签字 / 已签署完成 返回明确的业务错误码与中文提示
            if (r.error === 'already_signed') return json({ error: '该角色已签字，请勿重复提交' }, 409);
            if (r.error === 'already_completed') return json({ error: '该单据已完成三方签署，不可再签字' }, 410);
            if (r.error === 'bad_role') return json({ error: '签字角色无效' }, 400);
            if (r.error === 'name_required') return json({ error: '请填写姓名' }, 400);
            if (r.error === 'bad_signature') return json({ error: '签名图像无效或过大' }, 400);
            if (r.error === 'revoked') return json({ error: '该分享已被出库方撤销' }, 410);
            if (r.error === 'expired') return json({ error: '该分享链接已过期' }, 410);
            return json({ error: r.error }, 400);
          }
          return json({ ok: true });
        }
      }
    }

    // v3.72 账单确认：下游客户免鉴权确认收货/收款并留言，回写单据 customer_confirmed_at / supplier_confirmed_at
    {
      const m = p.match(/^\/share\/([a-f0-9]+)\/confirm$/);
      if (m && method === 'POST') {
        const b = await body(request);
        const ip = request.headers.get('cf-connecting-ip') || '';
        const r = await confirmShare(env.DB, m[1], { confirmType: String(b.confirm_type || ''), name: b.name, comment: b.comment, ip });
        if (r.error) {
          if (r.error === 'already_confirmed') return json({ error: '该确认类型已提交过' }, 409);
          if (r.error === 'revoked') return json({ error: '该分享已被撤销' }, 410);
          if (r.error === 'expired') return json({ error: '该分享链接已过期' }, 410);
          return json({ error: r.error }, 400);
        }
        return json({ ok: true });
      }
    }

    // ---- 免鉴权：往来对账单自助门户（/share/s/:token）----
    {
      const m = p.match(/^\/share\/s\/([a-f0-9]+)$/);
      if (m && method === 'GET') {
        const st = await getStatementByToken(env.DB, m[1]);
        if (st.error) return new Response(renderStatementError(st.error), { status: st.error === 'not_found' ? 404 : 410, headers: { 'content-type': 'text/html; charset=utf-8' } });
        // 传当前完整 URL 供打印版对账单渲染二维码（扫码直达电子对账单）
        return new Response(renderStatementHtml(st, new URL(request.url).href), { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
      }
    }

    // ---- 免鉴权：云打印分享页（/print/t/:token）----
    {
      const m = p.match(/^\/print\/t\/([a-z0-9]+)$/);
      if (m && method === 'GET') {
        const t = await getPrintTaskByToken(env.DB, m[1]);
        if (!t) return new Response('打印分享不存在或已失效', { status: 404, headers: { 'content-type': 'text/html; charset=utf-8' } });
        return new Response(renderPrintShareHtml(t, url.origin), { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
      }
    }

    // ---- 免鉴权：注册 / 登录 / 登出 / 校验邀请码 ----
    // 校验邀请码有效性（注册第一道门，不消费码）
    if (p === '/api/auth/peek-invite' && method === 'POST') {
      const b = await body(request);
      if (!b.code) return fail('请输入邀请码');
      const r = await peekInvite(env.DB, String(b.code).toUpperCase().trim());
      if (r.error) return fail(r.error === 'invalid_code' ? '邀请码不存在' : (r.error === 'expired' ? '邀请码已过期' : (r.error === 'revoked' ? '邀请码已被撤销' : '邀请码已使用完')), 400);
      return json({ ok: true, workspace_name: r.workspace_name, role: r.role });
    }
    // ---- 注册码管理（v3.11：管理员持 ERP_REGISTER_SECRET 生成/查询/撤销一次性注册码）----
    // 管理员生成注册码后经官方邮箱 info@mbbm.asia 回给申请客户，客户在注册页凭码自助开户。
    // /api/auth/reg-codes          POST 生成注册码 {note?,max_uses?,ttl_hours?}
    // /api/auth/reg-codes/list     GET  列出全部注册码
    // /api/auth/reg-codes/revoke   POST 撤销注册码 {code}
    const adminOk = () => {
      const s = env.ERP_REGISTER_SECRET;
      if (!s) return false;
      // 支持 header 或 body；这里在函数内读 body 已不可复用，故仅走 header
      const given = request.headers.get('x-register-secret') || request.headers.get('x-admin-secret') || '';
      return given === s;
    };
    if ((p === '/api/auth/reg-codes' || p === '/api/auth/reg-codes/list' || p === '/api/auth/reg-codes/revoke') && env.ERP_REGISTER_SECRET) {
      if (!adminOk()) return fail('未授权：缺少注册码管理密钥', 403);
      if (p === '/api/auth/reg-codes' && method === 'POST') {
        const b = await body(request);
        const r = await createRegisterCode(env.DB, { note: b.note || '', max_uses: Number(b.max_uses) > 0 ? Number(b.max_uses) : 1, ttl_hours: b.ttl_hours != null ? Number(b.ttl_hours) : 168 });
        return json({ ok: true, code: r.code, note: r.note, max_uses: r.max_uses, expires_at: r.expires_at });
      }
      if (p === '/api/auth/reg-codes/list' && method === 'GET') {
        const rows = await listRegisterCodes(env.DB);
        return json({ ok: true, rows });
      }
      if (p === '/api/auth/reg-codes/revoke' && method === 'POST') {
        const b = await body(request);
        if (!b.code) return fail('请输入要撤销的注册码');
        const r = await revokeRegisterCode(env.DB, b.code);
        if (r.error) return fail('注册码不存在', 404);
        return json({ ok: true });
      }
    }
    // 行业清单（v3.20：注册/向导下拉数据源；公开免鉴权）
    if (p === '/api/industries' && method === 'GET') {
      return json({ ok: true, industries: listIndustries(), detail: listIndustriesDetail(), modules: MODULES });
    }
    // 演示账号（v3.56）：一键进入演示 —— 登录页「一键体验演示」按钮的后端入口，公开免鉴权。
    //   可用 ERP_DEMO=0 关闭演示入口（生产若不想暴露演示库，置 0 即可）。
    //   GET  /api/demo        演示入口元信息（用户名 / 可选行业 / 默认行业）
    //   POST /api/demo/enter  确保演示账号 + 演示账套 + 完整演示数据，返回可登录凭据
    //   POST /api/demo/industry（需演示账号令牌）切换演示账套行业，演示数据随之重建 —— 见鉴权区
    const demoEnabled = String(env.ERP_DEMO ?? '1') !== '0';
    if (p === '/api/demo' && method === 'GET') {
      return json({
        ok: true, enabled: demoEnabled, username: DEMO_USERNAME,
        industries: DEMO_INDUSTRIES, default_industry: DEMO_DEFAULT_INDUSTRY,
        workspace_prefix: DEMO_WS_PREFIX,
      });
    }
    if (p === '/api/demo/enter' && method === 'POST') {
      if (!demoEnabled) return fail('演示入口已关闭（ERP_DEMO=0）', 403);
      const b = await body(request);
      const r = await enterDemo(env.DB, b.industry);
      return json({ ok: true, enabled: true, ...r });
    }
    // 开户注册（v3.11 / v3.57 口径对齐 MBBM-OS）：发邮件到 info@mbbm.asia 申请注册码，凭码自助开通。
    //   - 系统为空(首个 owner/演示库初始化) → 免码直通
    //   - 系统非空 → 必须携带有效注册码 b.code；或管理员携 ERP_REGISTER_SECRET 代为开户(向后兼容邮件自动开通通道)
    if (p === '/api/auth/register' && method === 'POST') {
      const b = await body(request);
      if (!b.email || !b.password || !b.name) return fail('邮箱/密码/姓名必填');
      if (String(b.password).length < 6) return fail('密码至少 6 位');
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(b.email))) return fail('邮箱格式不正确');
      if (await getUserByEmail(env.DB, b.email)) return fail('该邮箱已开通账号，可直接登录', 409);
      const hasWS = await systemHasWorkspaces(env.DB);
      const registerSecret = env.ERP_REGISTER_SECRET;
      let role = 'owner';
      if (hasWS) {
        // 方式A：一次性注册码（客户自助，首选）→ 校验并原子消费
        const givenCode = String(b.code || '').trim();
        if (givenCode) {
          const rd = await redeemRegisterCode(env.DB, givenCode);
          if (!rd.ok) {
            const msg = { invalid_code: '注册码不存在', revoked: '注册码已撤销', expired: '注册码已过期', exhausted: '注册码已使用完' }[rd.error] || '注册码无效';
            return fail(msg, 400);
          }
          role = 'owner'; // 注册码一律开独立 owner 账套
        } else {
          // 方式B：管理员携注册密钥代为开户（email worker 自动开通等既有通道保留）
          const given = String(b.secret || '').trim() || (request.headers.get('x-register-secret') || '');
          if (registerSecret && given === registerSecret) role = 'owner';
          else return fail('注册已关闭，请发邮件到 info@mbbm.asia 申请注册码后开通账号', 403);
        }
      }
      const id = await createUser(env.DB, {
        email: b.email, name: b.name, biz_name: b.biz_name || '',
        pass_hash: await hashPassword(b.password),
      });
      // 每位申请客户开独立企业账套为 owner（保留期初建账向导：首登开账）
      const cw = await createWorkspaceOfType(env.DB, id, { name: b.biz_name || (b.name + '的公司'), type: 'company', contact: b.contact || b.name, phone: b.phone || '', industry: b.industry || '' });
      if (cw.error) return fail(cw.error, 400);
      const wsid = cw.id;
      // v3.20：注册选行业 → 自动预置该行业账套初始化数据（分类/仓库；幂等）
      let seeded = null;
      try { seeded = await seedWorkspaceByIndustry(env.DB, wsid, b.industry); }
      catch (e) { seeded = null; }
      // v3.26：按行业特性自动匹配「功能模块」——行业黑名单之外的模块默认启用，
      // 用户后续可在「系统工具 → 功能模块」里手动调整（不锁死）。
      let feats = null;
      try { feats = await setWorkspaceFeatures(env.DB, wsid, featuresForIndustry(b.industry)); }
      catch (e) { feats = null; }
      const token = await createSession(env.DB, id, wsid);
      const u = await getUserById(env.DB, id);
      const wsRows = await listMyWorkspaces(env.DB, id);
      const active = wsRows.find(w => w.id === wsid);
      return json({
        token, user: u, active_workspace_id: wsid, role,
        seeded: seeded ? { industry: normIndustry(b.industry), seeded: seeded.seeded, categories: seeded.categories.length, warehouses: seeded.warehouses.length } : null,
        features: feats ? feats.enabled : null,
        features_disabled: feats ? feats.disabled : [],
        workspace: active || { id: wsid, name: '', status: 'initial', role },
        workspaces: wsRows,
        need_setup: !(active && active.status === 'opened'),
      });
    }
    if (p === '/api/auth/login' && method === 'POST') {
      const b = await body(request);
      const idt = (b.username || b.email || '').trim();
      if (!idt || !b.password) return fail('请输入用户名与密码');
      const u = await getUserByIdentifier(env.DB, idt);
      if (!u) return fail('账号不存在', 401);
      if (!(await verifyPassword(b.password, u.pass_hash))) return fail('密码错误', 401);
      const wsRows = await listMyWorkspaces(env.DB, u.id);
      let wsid, active;
      if (wsRows.length === 0) {
        // 老账号保底：补个人账套
        const bw = await bootstrapLegacyWorkspace(env.DB, u.id, u.name);
        wsid = bw.workspaceId;
      } else {
        active = wsRows[0]; // 默认进最近/第一个账套
        wsid = active.id;
      }
      const token = await createSession(env.DB, u.id, wsid);
      const refreshed = (await listMyWorkspaces(env.DB, u.id)).find(w => w.id === wsid) || active;
      return json({
        token, user: await getUserById(env.DB, u.id),
        active_workspace_id: wsid,
        role: refreshed ? refreshed.role : 'operator',
        workspace: refreshed,
        workspaces: await listMyWorkspaces(env.DB, u.id),
        need_setup: !(refreshed && refreshed.status === 'opened'),
      });
    }
    if (p === '/api/auth/logout' && method === 'POST') {
      const t = bearer(request);
      if (t) await deleteSession(env.DB, t);
      return json({ ok: true });
    }

    // ---- 鉴权 ----
    const auth = await requireAuth(request, env);
    if (auth.error) return auth.response;
    const uid = auth.user.id;
    const wsid = auth.activeWorkspaceId;
    const db = env.DB;
    // 账套开账状态（业务门禁用）：initial=未开账，业务操作应被拦截，引导期初建账
    const wsGate = await getWorkspaceStatus(db, wsid, uid);
    const wsOpened = !!(wsGate && wsGate.status === 'opened');
    const isOwner = !!(wsGate && wsGate.role === 'owner');
    // v3.18 动作级鉴权助手：may(module,action) 是否放行当前成员。用法：
    //   if(!(await may('products','create'))) return fail('no_permission',403);
    // module 未纳入 RBAC 域 → hasPerm 恒 true（宽松兜底）；viewer 在已纳域后端强制只读。
    const memberRole = (wsGate && wsGate.role) || 'viewer';
    const may = (module, action) => hasPerm(db, wsid, memberRole, module, action);

    // ---- v3.28 行业模块硬门禁 ----
    // v3.26 的模块开关只隐藏前端导航入口，接口仍可被直接调用 —— 行业隔离是「假隔离」。
    // 此处把开关下沉到 API 层：请求路径命中硬门禁模块且该账套未启用 → 403，
    // 让「前端看不到」与「后端拿不到」严格一致。复用 wsGate 已取回的 features，
    // 本检查不产生额外 D1 查询（系统路径 moduleOfPath 返回 null，直接跳过）。
    {
      const hit = moduleOfPath(p);
      if (hit.module) {
        const list = parseFeatures(wsGate && wsGate.features);
        const feats = { all: list === null, enabled: list === null ? [...MODULE_IDS] : list };
        const g = gateModule(feats, p);
        if (g) return json({ error: g.error, module: g.module, message: g.hint }, g.status);
      }
    }

    if (p === '/api/me' && method === 'GET') {
      const wsRows = await listMyWorkspaces(db, uid);
      const act = wsRows.find(w => w.id === wsid);
      const myRole = act ? act.role : (wsGate && wsGate.role);
      const perm = await currentUserPermSummary(db, wsid, uid);
      const ind = (act && act.industry) || (wsGate && wsGate.industry) || null;
      return json({
        user: auth.user, active_workspace_id: wsid, role: myRole, perms: perm.modules,
        workspace: act, need_setup: !(act && act.status === 'opened'),
        // v3.28：首屏一次性带回行业与模块清单，省掉前端「先进去再拉一次」的闪烁
        industry: ind,
        terms: industryTerms(ind),
        features_enabled: act && act.features_enabled !== undefined ? act.features_enabled : null,
        // v3.61：金额容差与「今天」口径一次性下发 —— 前端不再各自硬编码 0.005、也不再自行按本机时区算逾期基准日
        inv_eps: INV_EPS,
        money_eps: MONEY_EPS,
        tz_offset: tzOffsetOf(env),
        today: dayStr(Date.now(), tzOffsetOf(env)),
      });
    }
    // ---- 演示账号：切换演示账套的行业模板（v3.56）----
    // 仅演示账号可调用；切换 = 清空演示账套业务数据 → 按目标行业重建演示数据（演示数据随行业对应变化）。
    // 不复用 /api/workspaces/:id PUT（那条只重建分类/仓库，不会重建业务数据）。
    if (p === '/api/demo/industry' && method === 'POST') {
      if (!demoEnabled) return fail('演示入口已关闭（ERP_DEMO=0）', 403);
      const demoUser = await getUserByIdentifier(db, DEMO_USERNAME);
      if (!demoUser || demoUser.id !== uid) return fail('仅演示账号可切换演示行业模板', 403);
      const b = await body(request);
      const ind = normIndustry(b.industry);
      if (!ind) return fail('请选择行业模板');
      const r = await switchDemoIndustry(db, uid, ind);
      const rows = await listMyWorkspaces(db, uid);
      const act = rows.find(w => w.id === r.workspace_id) || null;
      return json({
        ok: true,
        workspace_id: r.workspace_id,
        workspace: act,
        industry: r.industry,
        industries: DEMO_INDUSTRIES,
        seeded: true,
        counts: r.counts || {},
        opening: r.opening || null,
        warnings: r.warnings || [],
        need_switch: r.workspace_id !== wsid,
      });
    }
    // ---- 用户偏好（外观主题等多端同步；用户级，不随账套变化）----
    if (p === '/api/me/prefs' && method === 'GET') {
      return json({ prefs: await getUserPrefs(db, uid) });
    }
    if (p === '/api/me/prefs' && method === 'PUT') {
      const b = await body(request);
      const prefs = await putUserPrefs(db, uid, { theme: b.theme });
      return json({ ok: true, prefs });
    }
    // ---- RBAC：角色与权限矩阵（017） ----
    if (p === '/api/rbac/meta' && method === 'GET') {
      return json({ actions: RBAC_ACTIONS, modules: RBAC_MODULES.map(m => ({ key: m[0], label: m[1] })) });
    }
    if (p === '/api/rbac/summary' && method === 'GET') {
      const perm = await currentUserPermSummary(db, wsid, uid);
      return json({ role: perm.role, modules: perm.modules });
    }
    if (p === '/api/rbac/roles' && method === 'GET') {
      const authRole = (wsGate && wsGate.role);
      if (authRole !== 'owner' && authRole !== 'admin') return fail('forbidden', 403);
      const roles = await listRbacRoles(db, wsid);
      const out = [];
      for (const r of roles) {
        if (r.role_key === 'owner') { out.push({ ...r, modules: 'super' }); continue; }
        out.push({ ...r, modules: await rolePermMap(db, wsid, r.role_key) });
      }
      return json({ roles: out });
    }
    if (p === '/api/rbac/perms' && method === 'POST') {
      const authRole = (wsGate && wsGate.role);
      if (authRole !== 'owner' && authRole !== 'admin') return fail('forbidden', 403);
      const b = await body(request);
      const r = await setRbacPerms(db, wsid, authRole, b.role_key, b.matrix || {});
      if (r.error) return fail(r.error, r.error === 'owner_locked' ? 403 : 400);
      return json({ ok: true });
    }
    if (p === '/api/rbac/assign' && method === 'POST') {
      // owner 给成员改角色（admin 不能改 owner/他人成 owner）
      const authRole = (wsGate && wsGate.role);
      if (authRole !== 'owner' && authRole !== 'admin') return fail('forbidden', 403);
      const b = await body(request);
      const r = await assignMemberRole(db, wsid, uid, Number(b.user_id), String(b.role || ''));
      if (r.error) return fail(r.error, r.error === 'forbidden' ? 403 : 400);
      return json({ ok: true });
    }
    if (p === '/api/sync' && method === 'GET') return json({ revision: await getRevision(db, wsid) });

    // ---- 多账套：list/create/invite/redeem/switch/members ----
    if (p === '/api/workspaces' && method === 'GET') return json({ rows: await listMyWorkspaces(db, uid) });
    if (p === '/api/workspaces' && method === 'POST') {
      const b = await body(request);
      const r = await createWorkspace(db, uid, { name: b.name, type: b.type || 'personal' });
      if (r.error) return fail(r.error, 400);
      notify(env, wsid, 'workspaces');
      return json({ id: r.id, active_workspace_id: r.id });
    }
    if (p === '/api/workspaces/switch' && method === 'POST') {
      const b = await body(request);
      if (!b.workspace_id) return fail('workspace_id required');
      const role = await getMemberRole(db, +b.workspace_id, uid);
      if (!role) return fail('not_member', 403);
      const t = bearer(request);
      await updateSessionWorkspace(db, t, +b.workspace_id);
      return json({ ok: true, active_workspace_id: +b.workspace_id, role });
    }
    if (p === '/api/workspaces/redeem' && method === 'POST') {
      const b = await body(request);
      if (!b.code) return fail('invite_code required');
      const r = await redeemInvite(db, uid, String(b.code).toUpperCase());
      if (r.error) return fail(r.error, 400);
      return json({ ok: true, workspace_id: r.workspace_id, role: r.role });
    }
    // /api/workspaces/:id/invite  生成邀请码
    {
      const m = p.match(/^\/api\/workspaces\/(\d+)\/invite$/);
      if (m && method === 'POST') {
        const wid = +m[1];
        const b = await body(request);
        const r = await createInvite(db, wid, uid, { role: b.role || 'operator', max_uses: b.max_uses || 1, ttl_days: b.ttl_days || 7, baseUrl: url.origin });
        if (r.error) return fail(r.error, 403);
        return json(r);
      }
    }
    // /api/workspaces/:id/invites  列出邀请码
    {
      const m = p.match(/^\/api\/workspaces\/(\d+)\/invites$/);
      if (m && method === 'GET') {
        const r = await listActiveInvites(db, +m[1], uid);
        if (r.error) return fail(r.error, 403);
        return json({ rows: r });
      }
    }
    // /api/workspaces/:id/invites/:iid DELETE  撤销邀请码
    {
      const m = p.match(/^\/api\/workspaces\/(\d+)\/invites\/(\d+)$/);
      if (m && method === 'DELETE') {
        const r = await revokeInvite(db, +m[1], uid, +m[2]);
        if (r.error) return fail(r.error, 403);
        return json({ ok: true });
      }
    }
    // /api/workspaces/:id/members  列出成员
    {
      const m = p.match(/^\/api\/workspaces\/(\d+)\/members$/);
      if (m && method === 'GET') {
        const r = await listWorkspaceMembers(db, +m[1], uid);
        if (r.error) return fail(r.error, 403);
        return json({ rows: r });
      }
    }
    // /api/workspaces/:id/leave  退出账套
    {
      const m = p.match(/^\/api\/workspaces\/(\d+)\/leave$/);
      if (m && method === 'POST') {
        const r = await leaveWorkspace(db, +m[1], uid);
        if (r.error) return fail(r.error, 400);
        return json({ ok: true });
      }
    }
    // /api/workspaces/:id  账套详情
    {
      const m = p.match(/^\/api\/workspaces\/(\d+)$/);
      if (m) {
        const wid = +m[1];
        if (method === 'GET') {
          const r = await getWorkspaceInfo(db, wid, uid);
          if (r.error) return fail(r.error, 403);
          return json(r);
        }
        if (method === 'PUT') {
          // owner/admin 更新账套资料（期初建账向导第 1 步）
          const r = await getWorkspaceStatus(db, wid, uid);
          if (!r) return fail('not_member', 403);
          if (r.role !== 'owner' && r.role !== 'admin') return fail('forbidden', 403);
          const b = await body(request);
          await updateWorkspaceProfile(db, wid, {
            name: b.name, contact: b.contact, phone: b.phone, address: b.address, industry: b.industry,
          });
          // v3.20：向导改行业时，若账套尚无业务数据 → 按行业补预置初始化数据（幂等）
          let newFeats = null;
          if (b.industry != null && b.industry !== '') {
            try { await seedWorkspaceByIndustry(db, wid, b.industry); } catch (e) {}
            // v3.26：改行业即按新行业特性重置功能模块清单（用户随后可手动微调）
            try { newFeats = await setWorkspaceFeatures(db, wid, featuresForIndustry(b.industry)); } catch (e) {}
          }
          notify(env, wsid, 'workspaces');
          return json({
            ok: true,
            features: newFeats ? newFeats.enabled : null,
            features_disabled: newFeats ? newFeats.disabled : [],
            industry: b.industry != null ? normIndustry(b.industry) : null,
          });
        }
      }
    }
    // /api/workspaces/:id/opening  期初开账（v3.30，owner）
    //   GET  → 期初科目余额 / 试算平衡 / 开账配额（每账套免费 10 次）
    //   POST → 提交期初库存与期初余额 → 试算平衡校验 → 开账（消耗 1 次免费额度）
    //   余额落 accounts.init_balance（报表口径已计入，不生成期初凭证，避免与凭证发生额重复计账）
    {
      const m = p.match(/^\/api\/workspaces\/(\d+)\/opening$/);
      if (m) {
        const wid = +m[1];
        const st = await getWorkspaceStatus(db, wid, uid);
        if (!st) return fail('not_member', 403);
        if (method === 'GET') {
          try { await seedAccounts(db, wid); } catch (e) {} // 首次进入幂等播种默认科目表
          const quota = await openingQuota(db, wid);
          const check = await openingCheck(db, wid);
          const snapshot = await getOpeningSnapshot(db, wid);
          return json({
            workspace_id: wid, status: st.status, role: st.role,
            quota, check, snapshot, core: OPENING_CORE, free_limit: FREE_OPENING_QUOTA,
          });
        }
        if (method === 'POST') {
          if (st.role !== 'owner') return fail('仅账套所有者可开账', 403);
          const quota = await openingQuota(db, wid);
          if (quota.remaining <= 0) {
            return json({ error: `免费开账次数已用完（每账套 ${quota.limit} 次），请联系服务商续购`, code: 'quota_exceeded', quota }, 403);
          }
          const b = await body(request).catch(() => ({}));
          const wh = await db.prepare(`SELECT COUNT(*) AS c FROM warehouses WHERE owner=?`).bind(wid).first();
          if (!wh || !wh.c) return json({ error: 'need_warehouse', msg: '请先至少创建一个仓库再开账' }, 400);
          await seedAccounts(db, wid);
          // 1) 期初库存数量（商品 × 仓库，覆盖语义，留痕 stock_logs）
          const stocks = Array.isArray(b.stocks) ? b.stocks : [];
          const stockRes = stocks.length ? await setOpeningStocks(db, wid, stocks) : { saved: 0, amount: 0, skipped: [] };
          // 2) 科目期初余额（含前端按成本价折算的 1405 库存商品金额）
          const balances = Array.isArray(b.balances) ? b.balances : [];
          const balRes = balances.length ? await saveOpeningBalances(db, wid, balances) : { saved: 0, skipped: [] };
          // 3) 试算平衡：不平则拒绝开账（除非显式要求差额计入实收资本）
          let check = await openingCheck(db, wid);
          if (!check.balanced) {
            if (b.auto_balance) check = await autoBalanceOpening(db, wid);
            else {
              return json({
                error: `期初借贷不平：差额 ${check.diff} 元，请调整后再开账（或勾选「差额计入实收资本」）`, code: 'unbalanced',
                check, quota,
              }, 400);
            }
          }
          // 4) 开账：status → opened（已开账则为重新开账，同样计次）
          const mode = st.status === 'opened' ? 'reopen' : 'opening';
          await db.prepare(`UPDATE workspaces SET status='opened', opened_at=COALESCE(opened_at, ?) WHERE id=?`)
            .bind(Date.now(), wid).run();
          // 5) 计次 + 期初快照（审计回显）
          const rec = await recordOpening(db, wid, {
            user_id: uid, user_name: (auth.user && (auth.user.name || auth.user.email)) || '', mode,
            total_debit: check.debit_total, total_credit: check.credit_total,
            stock_items: stockRes.saved, stock_amount: stockRes.amount,
          });
          await setOpeningSnapshot(db, wid, {
            at: Date.now(), mode, balances, stocks,
            check: { debit_total: check.debit_total, credit_total: check.credit_total, balanced: check.balanced },
            seq: rec.seq || null,
          });
          notify(env, wsid, 'workspaces');
          return json({
            ok: true, opened: true, mode,
            remaining: rec.remaining, limit: rec.limit, used: rec.used,
            balances: balRes, stocks: stockRes, check,
          });
        }
      }
    }
    // /api/workspaces/:id/open  开账（owner）：置 status=opened，锁定期初，业务放行
    {
      const m = p.match(/^\/api\/workspaces\/(\d+)\/open$/);
      if (m && method === 'POST') {
        const wid = +m[1];
        // v3.30：开账统一纳入「每账套免费 10 次」配额，避免绕过 /opening 无限开账
        const quota = await openingQuota(db, wid);
        if (quota.remaining <= 0) {
          return json({ error: `免费开账次数已用完（每账套 ${quota.limit} 次），请联系服务商续购`, code: 'quota_exceeded', quota }, 403);
        }
        const r = await openWorkspace(db, wid, uid);
        if (r.error) return fail(r.error === 'owner_only' ? '仅账套所有者可开账' : (r.error === 'need_warehouse' ? '请先至少创建一个仓库再开账' : (r.error === 'already_opened' ? '账套已开账' : '无权操作')), 400);
        const rec = await recordOpening(db, wid, { user_id: uid, user_name: (auth.user && (auth.user.name || auth.user.email)) || '', mode: 'plain' });
        notify(env, wsid, 'workspaces');
        return json({ ok: true, opened: true, remaining: rec.remaining, limit: rec.limit, used: rec.used });
      }
    }
    if (p === '/api/stream' && method === 'GET') return openStream(request, env, wsid);
    if (p === '/api/upload' && method === 'POST') return upload(request, env, wsid);
    // GET 图片走自鉴权（?<token>=，因 <img> 无法设 Authorization）；非 owner 前缀 key 一律 403
    if (p.startsWith('/api/image/') && method === 'GET') {
      const tok = bearer(request);
      if (!tok) return fail('unauthorized', 401);
      const sess = await getSession(env.DB, tok);
      if (!sess) return fail('unauthorized', 401);
      const key = p.slice('/api/image/'.length);
      if (!key.startsWith(`products/${sess.activeWorkspaceId}/`)) return fail('forbidden', 403);
      return serveImage(env, key);
    }

    // ---- 分类 ----
    if (p === '/api/categories' && method === 'GET') return json({ rows: await listCategories(db, wsid) });
    if (p === '/api/categories' && method === 'POST') {
      if (!(await may('products','create'))) return fail('no_permission', 403);
      const b = await body(request); if (!b.name) return fail('名称必填');
      const id = await createCategory(db, wsid, b.name, b.sort || 0); notify(env, wsid, 'categories'); return json({ id });
    }
    {
      const m = p.match(/^\/api\/categories\/(\d+)$/);
      if (m) {
        const id = +m[1];
        if (method === 'PUT') { if (!(await may('products','edit'))) return fail('no_permission', 403); const b = await body(request); await updateCategory(db, wsid, id, b.name, b.sort || 0); notify(env, wsid, 'categories'); return json({ ok: true }); }
        if (method === 'DELETE') { if (!(await may('products','delete'))) return fail('no_permission', 403); await deleteCategory(db, wsid, id); notify(env, wsid, 'categories'); return json({ ok: true }); }
      }
    }

    // ---- 仓库 ----
    if (p === '/api/warehouses' && method === 'GET') return json({ rows: await listWarehouses(db, wsid) });
    if (p === '/api/warehouses' && method === 'POST') {
      if (!(await may('warehouse','create'))) return fail('no_permission', 403);
      const b = await body(request); if (!b.name) return fail('名称必填');
      const r = await createWH(db, wsid, b.name, b.location || '', { kind: b.kind, code: b.code, parent_id: b.parent_id });
      if (r && r.error) return json({ ok: false, error: whErrMsg(r) }, 400);
      notify(env, wsid, 'warehouses'); return json({ id: r });
    }
    {
      const m = p.match(/^\/api\/warehouses\/(\d+)$/);
      if (m) {
        const id = +m[1];
        if (method === 'PUT') {
          if (!(await may('warehouse','edit'))) return fail('no_permission', 403);
          const b = await body(request);
          const r = await updateWarehouse(db, wsid, id, b.name, b.location, { kind: b.kind, code: b.code, parent_id: b.parent_id });
          if (r && r.error) return json({ ok: false, error: whErrMsg(r) }, 400);
          notify(env, wsid, 'warehouses'); return json({ ok: true });
        }
        if (method === 'DELETE') {
          if (!(await may('warehouse','delete'))) return fail('no_permission', 403);
          const r = await deleteWarehouse(db, wsid, id);
          if (r && r.error) return json({ ok: false, error: whErrMsg(r) }, 400);
          notify(env, wsid, 'warehouses'); return json({ ok: true });
        }
      }
    }

    // ---- 供应商 / 客户 ----
    for (const t of ['suppliers', 'customers']) {
      if (p === `/api/${t}` && method === 'GET') {
        let rows = await listParties(db, t, wsid);
        try {
          const defs = await listCustomFieldDefs(db, wsid, t === 'suppliers' ? 'supplier' : 'customer');
          const ids = rows.map(r => r.id);
          const extra = await getEntityAttrsBulk(db, wsid, t === 'suppliers' ? 'supplier' : 'customer', ids);
          rows = attachExtraFields(rows, defs, extra);
        } catch (_) { /* 自定义表未就绪时不影响主路径 */ }
        return json({ rows });
      }
      if (p === `/api/${t}` && method === 'POST') {
        if (!(await may('parties','create'))) return fail('no_permission', 403);
        const b = await body(request); if (!b.name) return fail('名称必填');
        // 同名客户/供应商拦截：重复建号会把同一笔业务拆到两个 id 上，污染 RFM 与应收口径
        if (await findPartyByName(db, t, wsid, b.name)) return fail('duplicate_customer', 409);
        const id = await createParty(db, t, wsid, b); notify(env, wsid, t); return json({ id });
      }
      const m = p.match(new RegExp(`^/api/${t}/(\\d+)$`));
      if (m) {
        const id = +m[1];
        if (method === 'GET') {
          const row = await getPartyProfile(db, t, wsid, id);
          if (!row) return fail('not found', 404);
          return json(row);
        }
        if (method === 'PUT') {
          if (!(await may('parties','edit'))) return fail('no_permission', 403);
          const ub = await body(request);
          // 改名同样拦截重名（排除自身），否则可绕过创建时的同名保护
          if (ub && ub.name && await findPartyByName(db, t, wsid, ub.name, id)) return fail('duplicate_customer', 409);
          await updateParty(db, t, wsid, id, ub); notify(env, wsid, t); return json({ ok: true });
        }
        if (method === 'DELETE') { if (!(await may('parties','delete'))) return fail('no_permission', 403); const dr = await softDeleteParty(db, t, wsid, id); if (dr && dr.error) return fail('删除失败', 400); notify(env, wsid, t); return json({ ok: true, soft: true }); }
      }
    }

    // 客户出库记忆（v3.52）：把「他上次买了什么」变成开单时可一键套用的数据。
    // 注意必须排在 `/api/customers/:id` 之前 —— 那条是 `^\d+$` 锚定的，虽然不会误吞本路径，
    // 但保持「具体子路径先于通配」的既有约定（v3.x 曾因 vouchers/auto 排在通配后踩坑）。
    {
      const m = p.match(/^\/api\/customers\/(\d+)\/reorder$/);
      if (m && method === 'GET') {
        const r = await getCustomerReorder(db, wsid, +m[1], {
          windowDays: Number(url.searchParams.get('window_days')) || undefined,
          limit: Number(url.searchParams.get('limit')) || undefined,
        });
        return json(r);
      }
    }

    // ---- 往来对账单（v1.9）：预览 / 生成对账短链 / 撤销 ----
    {
      const m = p.match(/^\/api\/parties\/(customer|supplier)\/(\d+)\/statement$/);
      if (m) {
        const kind = m[1], pid = +m[2];
        if (method === 'GET') { const st = await statementForParty(db, wsid, kind, pid); if (st.error) return fail('单位不存在', 404); return json(st); }
      }
    }
    // ---- 往来对账单（v3.75 区间版）：时间区间 + 期初/本期/期末三段式 ----
    {
      const m = p.match(/^\/api\/parties\/(customer|supplier)\/(\d+)\/statement-range$/);
      if (m) {
        if (method === 'GET') {
          const sp = new URL(request.url).searchParams;
          const st = await statementForPartyRange(db, wsid, m[1], +m[2], { from: Number(sp.get('from') || 0), to: Number(sp.get('to') || 0) });
          if (st.error) return fail('单位不存在', 404); return json(st);
        }
      }
    }
    {
      const m = p.match(/^\/api\/parties\/(customer|supplier)\/(\d+)\/statement-link$/);
      if (m) {
        if (wsGate.role !== 'owner' && wsGate.role !== 'admin') return fail('no_permission', 403);
        const kind = m[1], pid = +m[2];
        if (method === 'POST') {
          const b = await body(request);
          const r = await createStatementLink(db, { owner: wsid, partyKind: kind, partyId: pid, createdBy: uid, note: b.note || '' });
          if (r.error) return fail(r.error === 'not_found' ? '单位不存在' : r.error, 400);
          const linkUrl = r.token ? `${url.origin}/share/s/${r.token}` : null;
          notify(env, wsid, 'statement-links');
          return json({ id: r.id, url: linkUrl, reused: r.reused });
        }
      }
    }
    if (p === '/api/statement-links' && method === 'DELETE') {
      const b = await body(request);
      await revokeStatementLink(db, wsid, +b.id); notify(env, wsid, 'statement-links'); return json({ ok: true });
    }

    // ---- 客户关系管理（CRM v4.0）：概览 / 客户360 / 跟进 / 线索 / 商机 ----
    if (p === '/api/crm/overview' && method === 'GET') return json(await crmOverview(db, wsid));
    if (p === '/api/crm/customers' && method === 'GET') {
      const kw = url.searchParams.get('kw') || '';
      return json({ rows: await crmCustomerList(db, wsid, kw) });
    }
    {
      const m = p.match(/^\/api\/crm\/customers\/(\d+)$/);
      if (m) {
        const id = +m[1];
        if (method === 'GET') {
          const d = await crmCustomerDetail(db, wsid, id);
          if (!d) return fail('not found', 404);
          return json(d);
        }
        if (method === 'PUT') {
          if (!(await may('crm','edit'))) return fail('no_permission', 403);
          await crmUpdateCustomer(db, wsid, id, await body(request));
          notify(env, wsid, 'customers');
          return json({ ok: true });
        }
      }
    }
    {
      const m = p.match(/^\/api\/crm\/customers\/(\d+)\/activities$/);
      if (m) {
        const id = +m[1];
        if (method === 'GET') return json({ rows: await listCustomerActivities(db, wsid, id) });
        if (method === 'POST') {
          if (!(await may('crm','create'))) return fail('no_permission', 403);
          const b = await body(request);
          if (!b.content) return fail('跟进内容必填', 400);
          const r = await addCustomerActivity(db, wsid, id, b);
          notify(env, wsid, 'customers');
          return json({ id: r.id });
        }
      }
    }
    if (p === '/api/crm/activities' && method === 'DELETE') {
      if (!(await may('crm','delete'))) return fail('no_permission', 403);
      const b = await body(request);
      const aid = Number(b && b.id);
      if (!Number.isFinite(aid) || aid <= 0) return fail('id_required', 400);
      const r = await deleteCustomerActivity(db, wsid, aid);
      // P1-2：删除 0 行（记录不存在/已删除/不属于本账套）必须 404，禁止回 ok:true
      if (!r || !r.changes) return fail('target_not_found', 404);
      notify(env, wsid, 'customers');
      return json({ ok: true });
    }
    if (p === '/api/crm/leads' && method === 'GET') return json({ rows: await listLeads(db, wsid) });
    if (p === '/api/crm/leads' && method === 'POST') {
      if (!(await may('crm','create'))) return fail('no_permission', 403);
      const b = await body(request);
      if (!b.name) return fail('线索名称必填', 400);
      const r = await createLead(db, wsid, { ...b, created_by: uid });
      notify(env, wsid, 'customer_leads');
      return json({ id: r.id });
    }
    {
      const m = p.match(/^\/api\/crm\/leads\/(\d+)$/);
      if (m) {
        const id = +m[1];
        if (method === 'PUT') { if (!(await may('crm','edit'))) return fail('no_permission', 403); await updateLead(db, wsid, id, await body(request)); notify(env, wsid, 'customer_leads'); return json({ ok: true }); }
        if (method === 'DELETE') { if (!(await may('crm','delete'))) return fail('no_permission', 403); await deleteLead(db, wsid, id); notify(env, wsid, 'customer_leads'); return json({ ok: true }); }
      }
    }
    {
      const m = p.match(/^\/api\/crm\/leads\/(\d+)\/convert$/);
      if (m) {
        if (method === 'POST') {
          if (!(await may('crm','create'))) return fail('no_permission', 403);
          const b = await body(request);
          const r = await convertLeadToCustomer(db, wsid, +m[1], b);
          // P2-5：错误码与文案一一对应（duplicate_customer / lead_already_converted / target_not_found）
          if (r.error) return fail(r.error === 'not_found' ? 'target_not_found' : r.error, r.error === 'not_found' ? 404 : 400);
          notify(env, wsid, 'customers');
          return json({ id: r.id });
        }
      }
    }
    if (p === '/api/crm/opportunities' && method === 'GET') return json({ rows: await listOpportunities(db, wsid) });
    if (p === '/api/crm/opportunities' && method === 'POST') {
      if (!(await may('crm','create'))) return fail('no_permission', 403);
      const b = await body(request);
      if (!b.name) return fail('商机名称必填', 400);
      const r = await createOpportunity(db, wsid, { ...b, created_by: uid });
      if (r.error) return fail(r.error, 400);
      notify(env, wsid, 'customer_opportunities');
      return json({ id: r.id });
    }
    {
      const m = p.match(/^\/api\/crm\/opportunities\/(\d+)$/);
      if (m) {
        const id = +m[1];
        if (method === 'PUT') {
          if (!(await may('crm','edit'))) return fail('no_permission', 403);
          const r = await updateOpportunity(db, wsid, id, await body(request));
          if (r && r.error) return fail(r.error, r.error === 'target_not_found' ? 404 : 400);
          notify(env, wsid, 'customer_opportunities');
          return json({ ok: true });
        }
        if (method === 'DELETE') {
          if (!(await may('crm','delete'))) return fail('no_permission', 403);
          const r = await deleteOpportunity(db, wsid, id);
          if (!r || !r.changes) return fail('target_not_found', 404);
          notify(env, wsid, 'customer_opportunities');
          return json({ ok: true });
        }
      }
    }

    // ---- 财务管理（资金流水 / 费用 / 经营损益 / 应收应付） ----
    if (p === '/api/finance/overview' && method === 'GET') return json(await financeOverview(db, wsid));
    if (p === '/api/finance/transactions' && method === 'GET') {
      const q = url.searchParams;
      return json({ rows: await financeTransactions(db, wsid, {
        from: +(q.get('from') || 0), to: +(q.get('to') || Date.now()),
        kind: q.get('kind') || 'all', method: q.get('method') || '', q: q.get('q') || '',
      }) });
    }
    if (p === '/api/finance/pnl' && method === 'GET') {
      const q = url.searchParams;
      return json(await financePnl(db, wsid, +(q.get('days') || 30), +(q.get('from') || 0), +(q.get('to') || 0)));
    }
    if (p.startsWith('/api/finance/expenses/categories') && method === 'GET') {
      const q = url.searchParams;
      return json({ rows: await expensesByCategory(db, wsid, +(q.get('from') || 0), +(q.get('to') || Date.now())) });
    }
    if (p === '/api/finance/expenses' && method === 'GET') {
      const q = url.searchParams;
      return json(await listExpenses(db, wsid, {
        from: +(q.get('from') || 0), to: +(q.get('to') || Date.now()),
        category: q.get('category') || '', method: q.get('method') || '', q: q.get('q') || '',
      }));
    }
    if (p === '/api/finance/expenses' && method === 'POST') {
      if (!(await may('finance','create'))) return fail('no_permission', 403);
      const b = await body(request);
      const r = await addExpense(db, wsid, b, uid);
      if (r.error) return fail('金额必须大于 0', 400);
      notify(env, wsid, 'expenses');
      return json({ id: r.id });
    }
    {
      const m = p.match(/^\/api\/finance\/expenses\/(\d+)$/);
      if (m) {
        const id = +m[1];
        if (method === 'PUT') {
          if (!(await may('finance','edit'))) return fail('no_permission', 403);
          const b = await body(request);
          const r = await updateExpense(db, wsid, id, b);
          if (r.error) return fail('金额必须大于 0', 400);
          notify(env, wsid, 'expenses'); return json({ ok: true });
        }
      }
    }
    {
      const m = p.match(/^\/api\/finance\/expenses\/(\d+)\/void$/);
      if (m && method === 'POST') {
        if (!(await may('finance','delete'))) return fail('no_permission', 403);
        await voidExpense(db, wsid, +m[1]);
        notify(env, wsid, 'expenses'); return json({ ok: true });
      }
    }

    // ---- 销售价目表（价格带 v1.6）----
    if (p === '/api/price-tiers' && method === 'GET') return json({ rows: await listPriceTiers(db, wsid) });
    if (p === '/api/price-tiers' && method === 'POST') {
      if (!(await may('products','edit'))) return fail('no_permission', 403);
      const b = await body(request); if (!b.name) return fail('等级名必填');
      const r = await createPriceTier(db, wsid, b.name, b.sort || 0);
      if (r.error) return fail('同名等级已存在');
      notify(env, wsid, 'price-tiers'); return json({ id: r.id });
    }
    {
      const m = p.match(/^\/api\/price-tiers\/(\d+)$/);
      if (m) {
        const id = +m[1];
        if (method === 'PUT') { if (!(await may('products','edit'))) return fail('no_permission', 403); const b = await body(request); await updatePriceTier(db, wsid, id, b); notify(env, wsid, 'price-tiers'); return json({ ok: true }); }
        if (method === 'DELETE') { if (!(await may('products','edit'))) return fail('no_permission', 403); await deletePriceTier(db, wsid, id); notify(env, wsid, 'price-tiers'); return json({ ok: true }); }
      }
    }
    // 整档批量调价：POST {mode:'factor'|'set', factor, delta}
    {
      const m = p.match(/^\/api\/price-tiers\/(\d+)\/batch$/);
      if (m && method === 'POST') {
        if (!(await may('products','edit'))) return fail('no_permission', 403);
        const b = await body(request);
        const r = await batchPriceTier(db, wsid, +m[1], b);
        notify(env, wsid, 'products'); return json(r);
      }
    }
    // 设某商品的多档价格：POST /api/products/:id/prices {prices:[{tier_id,price}]}
    {
      const m = p.match(/^\/api\/products\/(\d+)\/prices$/);
      if (m && method === 'POST') {
        if (!(await may('products','edit'))) return fail('no_permission', 403);
        const b = await body(request);
        const r = await setProductTierPrices(db, wsid, +m[1], b.prices || []);
        notify(env, wsid, 'products'); return json(r);
      }
    }
    // 价目总表网格：?q= 含各档价
    if (p === '/api/price-grid' && method === 'GET') {
      const q = url.searchParams;
      return json(await priceGrid(db, wsid, { q: q.get('q') || '', page: +(q.get('page') || 1), pageSize: +(q.get('pageSize') || 200) }));
    }

    // ---- 商品 ----
    if (p === '/api/products' && method === 'GET') {
      const q = url.searchParams;
      const res = await listProducts(db, wsid, {
        categoryId: q.get('categoryId') ? +q.get('categoryId') : null,
        warehouseId: q.get('warehouseId') ? +q.get('warehouseId') : null,
        q: q.get('q') || '', lowStock: q.get('lowStock') === '1',
        enabled: q.get('enabled') || '',   // v3.82：v3.74 商品启停筛选此前从未传到 store
        page: +(q.get('page') || 1), pageSize: +(q.get('pageSize') || 50),
      });
      return json(res);
    }
    if (p === '/api/products' && method === 'POST') {
      if (!(await may('products','create'))) return fail('no_permission', 403);
      const b = await body(request); if (!b.name) return fail('名称必填');
      const id = await createProduct(db, wsid, b); notify(env, wsid, 'products'); return json({ id });
    }
    // 商品批量导入（CSV/Excel 粘贴，可带期初库存）
    if (p === '/api/products/bulk' && method === 'POST') {
      if (!(await may('products','create'))) return fail('no_permission', 403);
      const b = await body(request);
      const rows = b.rows || [];
      if (!rows.length) return fail('没有可导入的行');
      const cap = Math.min(rows.length, 2000);
      const res = await createBulkProducts(db, wsid, rows.slice(0, cap), b.catName2Id || null);
      await logAudit(db, wsid, { operator_id: uid, operator_name: auth.user.name || auth.user.biz_name || '', action: 'import', target_type: 'product', detail: `批量导入商品（成功 ${res.created_count ?? 0} 条）` });
      notify(env, wsid, 'products');
      return json({ ok: res.ok, created: res.created, created_count: res.created_count,
        skipped: res.skipped, skipped_count: res.skipped_count });
    }
    // 扫码精确查商品：?code= 按 barcode/sku 命中（owner 隔离）
    // v3.87：可选 ?warehouse_id= 回带该仓可用量，供三端在「提交前」提示库存不足，
    // 不再让用户填完整单、点了确认才看到 400（此时草稿单已经落到库里）。
    if (p === '/api/products/by-code' && method === 'GET') {
      const code = url.searchParams.get('code') || '';
      const whId = +(url.searchParams.get('warehouse_id') || 0);
      const pr = await findProductByCode(db, wsid, code);
      if (!pr) return json({ product: null });
      if (whId > 0) {
        const inv = await db.prepare(
          'SELECT COALESCE(SUM(qty),0) AS q FROM inventory WHERE owner=? AND product_id=? AND warehouse_id=?')
          .bind(wsid, pr.id, whId).first();
        pr.warehouse_qty = Number((inv && inv.q) || 0);
      }
      return json({ product: pr });
    }
    {
      const m = p.match(/^\/api\/products\/(\d+)\/stock$/);
      if (m && method === 'GET') return json({ rows: await productStockByWarehouse(db, +m[1]) });
    }
    {
      const m = p.match(/^\/api\/products\/(\d+)$/);
      if (m) {
        const id = +m[1];
        if (method === 'GET') { const prod = await getProduct(db, wsid, id); if (!prod) return fail('not found', 404); prod.stock = await productStockByWarehouse(db, id); return json(prod); }
        if (method === 'PUT') { if (!(await may('products','edit'))) return fail('no_permission', 403); await updateProduct(db, wsid, id, await body(request)); notify(env, wsid, 'products'); return json({ ok: true }); }
        if (method === 'DELETE') { if (!(await may('products','delete'))) return fail('no_permission', 403); const dr = await softDeleteProduct(db, wsid, id); if (dr && dr.error) return fail('删除失败', 400); notify(env, wsid, 'products'); return json({ ok: true, soft: true }); }
      }
    }

    // ---- 库存 ----
    if (p === '/api/inventory' && method === 'GET') {
      const q = url.searchParams;
      const res = await listInventory(db, wsid, {
        warehouseId: q.get('warehouseId') ? +q.get('warehouseId') : null,
        lowStock: q.get('lowStock') === '1', highStock: q.get('highStock') === '1',
        q: q.get('q') || '', page: +(q.get('page') || 1),
        pageSize: +(q.get('pageSize') || 50),
      });
      return json(res);
    }
    if (p === '/api/inventory/adjust' && method === 'POST') {
      if (!(await may('inventory','edit'))) return fail('no_permission', 403);
      const b = await body(request);
      if (!b.product_id || !b.warehouse_id || b.delta === undefined) return fail('参数缺失');
      const isOpening = b.initial === true || b.initial === 1; // 期初建账专用通道（未开账也可录期初库存）
      if (!wsOpened && !isOpening) return json({ error: 'workspace_not_opened', need_setup: true, msg: '账套尚未开账，请先完成期初建账并开账' }, 400);
      // v3.98：整机件联动。校验必须在改库存之前（改了再回滚回不干净），
      // 不合法直接 400，库存与件一分不动 —— 与销售/退货/盘点同纪律。
      const sp = await planAdjustSerials(db, wsid, {
        productId: +b.product_id, warehouseId: +b.warehouse_id, delta: Number(b.delta),
        serialNos: b.serial_nos, to: b.serial_to, from: b.serial_from,
      });
      if (sp.error) {
        const msg = {
          bad_args: '参数缺失',
          product_not_found: '商品不存在',
          bad_to_status: '调减的目标状态不合法（只能是 lost / scrap / returned）',
          bad_from_status: '调增的来源状态不合法（只能是 lost / returned）',
          serial_not_tracked: '该商品未启用序列号管理，无需指定整机件',
          serial_qty_mismatch: `选件数量与变动量不符（应选 ${sp.qty} 件，实际 ${sp.got} 件）`,
          serial_duplicate: '序列号重复',
          serial_not_found: `序列号未登记：${sp.sn || ''}`,
          serial_wrong_product: `序列号不属于该商品：${sp.sn || ''}`,
          serial_not_instock: `该件不在库，无法调减：${sp.sn || ''}`,
          serial_not_source: `该件当前不是「${SERIAL_STATUS[sp.from] || sp.from || '盘亏'}」，无法调增找回：${sp.sn || ''}`,
          serial_wrong_warehouse: `该件在别的仓库，请先归位：${sp.sn || ''}`,
        }[sp.error];
        return fail(msg || sp.error, 400);
      }
      const adj = await adjustInventory(db, wsid, +b.product_id, +b.warehouse_id, Number(b.delta), b.note || '');
      const warnings = [...(sp.warnings || [])];
      if (adj && adj.warning) warnings.push(adj.warning);
      let serials = null;
      if (sp.plan && sp.plan.length) {
        const ref = 'ADJ' + new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(2, 16).replace(/[-T:]/g, '');
        serials = await commitAdjustSerials(db, wsid, sp.plan, { warehouseId: +b.warehouse_id, ref, actor: '' });
        if (serials.failed && serials.failed.length) {
          warnings.push(`有 ${serials.failed.length} 件状态未回写：${serials.failed.map(f => f.sn).join('、')}`);
        }
      }
      notify(env, wsid, 'inventory');
      const out = { ok: true };
      if (serials) out.serials = serials;
      if (warnings.length) out.warnings = warnings;
      return json(out);
    }
    // ---- 组装拆卸（v3.70）----
    if (p === '/api/assemble-orders' && method === 'GET') {
      const q = url.searchParams;
      return json(await listAssembleOrders(db, wsid, {
        type: q.get('type') || '', status: q.get('status') || '', q: q.get('q') || '',
        page: q.get('page'), pageSize: q.get('pageSize'),
      }));
    }
    if (p === '/api/assemble-orders' && method === 'POST') {
      if (!(await may('inventory', 'edit'))) return fail('no_permission', 403);
      if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true, msg: '账套尚未开账' }, 400);
      const b = await body(request);
      if (!Array.isArray(b.items) || !b.items.length) return fail('组装/拆卸明细必填');
      const r = await createAssembleOrder(db, wsid, { ...b, created_by: uid });
      if (r.error) return fail(r.error, 400);
      notify(env, wsid, 'assemble-orders');
      return json(r);
    }
    {
      const m = p.match(/^\/api\/assemble-orders\/(\d+)$/);
      if (m && method === 'GET') {
        const r = await getAssembleOrder(db, wsid, +m[1]);
        if (!r) return fail('not_found', 404);
        return json(r);
      }
      if (m && method === 'DELETE') {
        if (!(await may('inventory', 'edit'))) return fail('no_permission', 403);
        const r = await deleteAssembleOrder(db, wsid, +m[1]);
        if (r.error) return fail(r.error, 400);
        notify(env, wsid, 'assemble-orders');
        return json({ ok: true });
      }
    }
    {
      const m = p.match(/^\/api\/assemble-orders\/(\d+)\/confirm$/);
      if (m && method === 'POST') {
        if (!(await may('inventory', 'edit'))) return fail('no_permission', 403);
        if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true, msg: '账套尚未开账' }, 400);
        const r = await confirmAssembleOrder(db, wsid, +m[1]);
        if (r.error) return fail(r.error, 400);
        notify(env, wsid, 'assemble-orders'); notify(env, wsid, 'inventory'); notify(env, wsid, 'products');
        // v3.100：原样透出 serials/warnings —— 写成 {ok:true} 白名单会把算好的告警整包丢掉
        return json(r);
      }
    }
    // ---- 日常收支（v3.70）：收入登记 / 转账登记 ----
    if (p === '/api/finance/incomes/categories' && method === 'GET') {
      const q = url.searchParams;
      return json(await incomesByCategory(db, wsid, +(q.get('from') || 0), +(q.get('to') || Date.now())));
    }
    if (p === '/api/finance/incomes' && method === 'GET') {
      const q = url.searchParams;
      return json(await listIncomes(db, wsid, {
        from: +(q.get('from') || 0), to: +(q.get('to') || Date.now()),
        category: q.get('category') || '', method: q.get('method') || '',
      }));
    }
    if (p === '/api/finance/incomes' && method === 'POST') {
      if (!(await may('finance', 'create'))) return fail('no_permission', 403);
      const b = await body(request);
      const r = await addIncome(db, wsid, b, uid);
      if (r.error) return fail('金额必须大于 0', 400);
      notify(env, wsid, 'incomes');
      return json({ id: r.id });
    }
    {
      const m = p.match(/^\/api\/finance\/incomes\/(\d+)$/);
      if (m && method === 'PUT') {
        if (!(await may('finance', 'edit'))) return fail('no_permission', 403);
        const b = await body(request);
        const r = await updateIncome(db, wsid, +m[1], b);
        if (r.error) return fail(r.error, 400);
        notify(env, wsid, 'incomes');
        return json({ ok: true });
      }
      if (m && method === 'DELETE') { // 作废（冲销），保留流水痕迹
        if (!(await may('finance', 'edit'))) return fail('no_permission', 403);
        await voidIncome(db, wsid, +m[1]);
        notify(env, wsid, 'incomes');
        return json({ ok: true });
      }
    }
    if (p === '/api/finance/transfers' && method === 'GET') {
      const q = url.searchParams;
      return json(await listFundTransfers(db, wsid, {
        from: +(q.get('from') || 0), to: +(q.get('to') || Date.now()),
      }));
    }
    if (p === '/api/finance/transfers' && method === 'POST') {
      if (!(await may('finance', 'create'))) return fail('no_permission', 403);
      const b = await body(request);
      const r = await addFundTransfer(db, wsid, b, uid);
      if (r.error) return fail(r.error, 400);
      notify(env, wsid, 'incomes');
      return json({ id: r.id });
    }
    {
      const m = p.match(/^\/api\/finance\/transfers\/(\d+)$/);
      if (m && method === 'DELETE') { // 作废转账
        if (!(await may('finance', 'edit'))) return fail('no_permission', 403);
        await voidFundTransfer(db, wsid, +m[1]);
        notify(env, wsid, 'incomes');
        return json({ ok: true });
      }
    }
    // 客户/供应商批量导入（v3.70）：POST /api/parties/bulk?table=customers|suppliers
    if (p === '/api/parties/bulk' && method === 'POST') {
      const b = await body(request);
      // v3.86：table 兼容 query 与 body，且兼容前端 UI 的单数 customer/supplier。
      // 历史实现只读 query 且默认 'customers' ⇒ 选「供应商」导入时返回 200/imported:1
      // 却全写进 customers 表，连权限校验与实时通知都走错模块（静默数据错表）。
      // 缺省仍按客户导入（兼容不带 table 的旧客户端），只有显式非法值才拒绝。
      const table = normalizePartyTable(url.searchParams.get('table') || (b && b.table) || 'customers');
      if (!table) return fail('导入类型不合法', 400);
      const perm = table === 'suppliers' ? 'purchase' : 'sales';
      if (!(await may(perm, 'create'))) return fail('no_permission', 403);
      const r = await bulkImportParties(db, wsid, table, (b && b.rows) || []);
      if (r.error) return fail(r.error, 400);
      notify(env, wsid, table === 'suppliers' ? 'suppliers' : 'customers');
      return json(r);
    }
    // ---- 3D货架 / 库位 ----
    if (p === '/api/rack' && method === 'GET') {
      const wh = url.searchParams.get('warehouseId');
      const rows = await listRacks(db, wsid, { warehouseId: wh ? +wh : null });
      return json({ rows });
    }
    if (p === '/api/rack/auto' && method === 'POST') {
      if (!(await may('inventory','edit'))) return fail('no_permission', 403);
      const b = await body(request).catch(() => ({}));
      const r = await autoRack(db, wsid, { warehouseId: b.warehouse_id ? +b.warehouse_id : null });
      notify(env, wsid, 'products');
      return json(r);
    }
    if (p === '/api/rack' && method === 'POST') { // 手动设/改货位 {warehouse_id,product_id,zone,row,col,level}
      if (!(await may('inventory','edit'))) return fail('no_permission', 403);
      const b = await body(request);
      if (!b.warehouse_id || !b.product_id) return fail('参数缺失');
      await setRack(db, wsid, +b.warehouse_id, +b.product_id, b);
      notify(env, wsid, 'products');
      return json({ ok: true });
    }
    if (p === '/api/rack' && method === 'DELETE') { // 清空某仓货位 ?warehouse_id=
      if (!(await may('inventory','edit'))) return fail('no_permission', 403);
      const wh = url.searchParams.get('warehouse_id');
      if (!wh) return fail('参数缺失');
      await clearRacks(db, wsid, +wh);
      notify(env, wsid, 'products');
      return json({ ok: true });
    }

    // ---- 货位管理（v3.26）：列表 / 概览 / 编辑 / 批量 / 导入 / 编码规则 ----
    if (p === '/api/racks/stats' && method === 'GET') {
      const wh = url.searchParams.get('warehouse_id');
      return json(await rackStats(db, wsid, { warehouseId: wh ? +wh : null }));
    }
    if (p === '/api/racks' && method === 'GET') {
      const wh = url.searchParams.get('warehouse_id');
      const r = await rackView(db, wsid, {
        warehouseId: wh ? +wh : null,
        q: url.searchParams.get('q') || '',
        status: url.searchParams.get('status') || '',
        only: url.searchParams.get('only') || '',
      });
      return json(r);
    }
    if (p === '/api/racks/import' && method === 'POST') { // 批量导入货位
      if (!(await may('inventory','edit'))) return fail('no_permission', 403);
      if (!wsOpened) return fail('workspace_not_opened', 403);
      const b = await body(request);
      const r = await importRacks(db, wsid, b.rows, { warehouseId: b.warehouse_id ? +b.warehouse_id : null });
      if (r.error) return fail(r.error, 400, r);
      notify(env, wsid, 'products');
      return json(r);
    }
    if (p === '/api/racks/batch' && method === 'POST') { // 批量编辑 {ids, patch}
      if (!(await may('inventory','edit'))) return fail('no_permission', 403);
      if (!wsOpened) return fail('workspace_not_opened', 403);
      const b = await body(request);
      const r = await batchUpdateRacks(db, wsid, b.ids, b.patch || {});
      if (r.error) return fail(r.error, 400, r);
      notify(env, wsid, 'products');
      return json(r);
    }
    if (p === '/api/racks/delete' && method === 'POST') { // 批量删除 {ids}
      if (!(await may('inventory','edit'))) return fail('no_permission', 403);
      if (!wsOpened) return fail('workspace_not_opened', 403);
      const b = await body(request);
      const r = await batchDeleteRacks(db, wsid, b.ids);
      if (r.error) return fail(r.error, 400, r);
      notify(env, wsid, 'products');
      return json(r);
    }
    {
      const m = p.match(/^\/api\/racks\/(\d+)$/);
      if (m) {
        if (method === 'PUT') {
          if (!(await may('inventory','edit'))) return fail('no_permission', 403);
          if (!wsOpened) return fail('workspace_not_opened', 403);
          const r = await updateRack(db, wsid, +m[1], await body(request));
          if (r.error) return fail(r.error, r.error === 'not_found' ? 404 : 400, r);
          notify(env, wsid, 'products');
          return json(r);
        }
        if (method === 'DELETE') {
          if (!(await may('inventory','edit'))) return fail('no_permission', 403);
          if (!wsOpened) return fail('workspace_not_opened', 403);
          const r = await deleteRack(db, wsid, +m[1]);
          if (r.error) return fail(r.error, r.error === 'not_found' ? 404 : 400, r);
          notify(env, wsid, 'products');
          return json(r);
        }
      }
    }
    if (p === '/api/racks/parse' && method === 'POST') { // 货位码解析预览（导入前校验）
      const b = await body(request);
      const rule = b.rule || await getRackRule(db, wsid);
      return json({ slot: parseRackCode(rule, b.code), rule });
    }

    // ---- 账套设置：功能模块开关 / 货位编码规则（v3.26） ----
    if (p === '/api/settings/modules' && method === 'GET') {
      const f = await getWorkspaceFeatures(db, wsid);
      // v3.84：D1 的 first() 返回 Promise，但本地 node:sqlite 兼容层是同步值；
      // 直接 .first().catch() 会在后者抛 TypeError。用 try/catch 兼容两种客户端。
      let row = null;
      try { row = await db.prepare(`SELECT industry FROM workspaces WHERE id=?`).bind(wsid).first(); }
      catch (_) { /* 账套行业取不到时按 null 处理 */ }
      const ind = (row && row.industry) || null;
      const modulesCustom = await getModuleCustomization(db, wsid);
      const schemaHealth = await moduleCustomHealth(db);
      return json({
        modules: applyModuleCustomization(MODULES, modulesCustom),  // v3.29：叠加账套定制（重命名/排序/分组）
        hard_gate: true,                                     // v3.28：标注门禁已下沉到 API 层
        ...f,
        industry: ind,
        industry_terms: industryTerms(ind),                  // 行业术语：商品/仓库/客户的行业叫法
        industry_note: industryNote(ind),
        industry_default_disabled: disabledForIndustry(ind),
        modules_custom: modulesCustom,                       // v3.29：定制原文，供前端编辑器
        // v3.51：库结构降级哨兵。正常恒为 true；为 false 说明模块定制表缺失、功能已降级
        // （v3.51 线上事故即此）—— 让「静默降级」在接口层面即可观测。
        schema_ok: schemaHealth.ok,
        schema_err: schemaHealth.err || undefined,
      });
    }
    // v3.29：账套模块定制（rename / order / group_rename）
    if (p === '/api/settings/module-custom' && method === 'GET') {
      return json({ modules_custom: await getModuleCustomization(db, wsid) });
    }
    if (p === '/api/settings/module-custom' && method === 'PUT') {
      if (wsGate.role !== 'owner' && wsGate.role !== 'admin') return fail('no_permission', 403);
      const b = await body(request);
      const r = await setModuleCustomization(db, wsid, b);
      notify(env, wsid, 'rbac');
      return json(r);
    }
    // v3.29：自定义字段定义（按 entity_type 列表/增删）
    if (p === '/api/custom-fields' && method === 'GET') {
      const q = url.searchParams.get('type');
      if (q) return json({ defs: await listCustomFieldDefs(db, wsid, q) });
      return json({ by_type: await listAllCustomFieldDefs(db, wsid) });
    }
    if (p === '/api/custom-fields' && method === 'POST') {
      if (wsGate.role !== 'owner' && wsGate.role !== 'admin' && wsGate.role !== 'editor') return fail('no_permission', 403);
      const b = await body(request);
      const r = await upsertCustomFieldDef(db, wsid, b.entity_type, b);
      if (r && r.error) return json({ ok: false, error: r.error }, 400);
      notify(env, wsid, b.entity_type);
      return json({ ok: true });
    }
    if (p === '/api/custom-fields' && method === 'DELETE') {
      if (wsGate.role !== 'owner' && wsGate.role !== 'admin') return fail('no_permission', 403);
      const entityType = url.searchParams.get('type');
      const key = url.searchParams.get('key');
      if (!entityType || !key) return fail('params_required', 400);
      const r = await deleteCustomFieldDef(db, wsid, entityType, key);
      notify(env, wsid, entityType);
      return json(r);
    }
    // v3.29：实体级属性 GET/PUT（接口形式：/api/entities/:type/:id/attrs）
    const attrMatch = p.match(/^\/api\/entities\/(product|customer|supplier)\/(\d+)\/attrs$/);
    if (attrMatch && method === 'GET') {
      const [, et, eidStr] = attrMatch;
      const eid = +eidStr;
      const defs = await listCustomFieldDefs(db, wsid, et);
      const bulk = await getEntityAttrsBulk(db, wsid, et, [eid]);
      return json({ defs, attrs: bulk[eid] || {} });
    }
    if (attrMatch && method === 'PUT') {
      if (wsGate.role !== 'owner' && wsGate.role !== 'admin' && wsGate.role !== 'editor') return fail('no_permission', 403);
      const [, et, eidStr] = attrMatch;
      const eid = +eidStr;
      const b = await body(request);
      const defs = await listCustomFieldDefs(db, wsid, et);
      const r = await setEntityAttrs(db, wsid, et, eid, b.attrs || {}, defs);
      if (r && r.error) return json({ ok: false, error: r.error }, 400);
      notify(env, wsid, et);
      return json({ ok: true });
    }
    if (p === '/api/settings/features' && method === 'PUT') {
      if (wsGate.role !== 'owner' && wsGate.role !== 'admin') return fail('no_permission', 403);
      const b = await body(request);
      const r = await setWorkspaceFeatures(db, wsid, b.features);
      notify(env, wsid, 'rbac');
      return json(r);
    }
    if (p === '/api/settings/features/reset' && method === 'POST') { // 按当前行业重置
      if (wsGate.role !== 'owner' && wsGate.role !== 'admin') return fail('no_permission', 403);
      const row = await db.prepare(`SELECT industry FROM workspaces WHERE id=?`).bind(wsid).first();
      const r = await setWorkspaceFeatures(db, wsid, featuresForIndustry(row && row.industry));
      notify(env, wsid, 'rbac');
      return json({ ...r, industry: (row && row.industry) || null });
    }
    // v3.50 库存策略（账套级）：当前只有「允许负库存」一项；读开放给全体成员
    // （前端要按策略决定确认弹窗文案），写需库存编辑权限。
    if (p === '/api/settings/stock-policy' && method === 'GET') {
      const policy = await getStockPolicy(db, wsid);
      return json({ policy });
    }
    if (p === '/api/settings/stock-policy' && method === 'PUT') {
      if (!(await may('inventory','edit'))) return fail('no_permission', 403);
      const b = await body(request);
      const policy = await setStockPolicy(db, wsid, b && b.policy ? b.policy : b);
      notify(env, wsid, 'inventory');
      return json({ policy });
    }
    // v3.52 工作台布局（账套级）：区块可拖动排序、可隐藏；含经营概况指标卡的第二层排序。
    // 读开放（每个成员都要按账套布局渲染工作台），写需库存编辑权限（与其它视图偏好一致）。
    if (p === '/api/settings/dash-layout' && method === 'GET') {
      const layout = await getDashLayout(db, wsid);
      return json({ layout, meta: dashLayoutMeta() });
    }
    if (p === '/api/settings/dash-layout' && method === 'PUT') {
      if (!(await may('inventory','edit'))) return fail('no_permission', 403);
      const b = await body(request);
      const layout = await setDashLayout(db, wsid, b && b.layout ? b.layout : b);
      return json({ layout });
    }
    if (p === '/api/settings/rack-rule' && method === 'GET') {
      const rule = await getRackRule(db, wsid);
      return json({ rule, sample: formatRackCode(rule, 'A', 1, 2, 3) });
    }
    if (p === '/api/settings/rack-rule' && method === 'PUT') {
      if (!(await may('inventory','edit'))) return fail('no_permission', 403);
      const rule = await setRackRule(db, wsid, await body(request));
      notify(env, wsid, 'products');
      return json({ rule, sample: formatRackCode(rule, 'A', 1, 2, 3) });
    }
    // v3.77（038）系统参数设置：货币符号/小数位/默认仓库/成本算法/审批通知开关/打印份数（workspace_settings key='sys_params'）
    if (p === '/api/settings/system' && method === 'GET') {
      return json(await getSysParams(db, wsid));
    }
    if (p === '/api/settings/system' && method === 'POST') {
      if (!(await may('inventory','edit'))) return fail('no_permission', 403);
      const p = await saveSysParams(db, wsid, await body(request));
      notify(env, wsid, 'settings');
      return json(p);
    }
    // v3.77（038）单据编号规则：读规则列表 / 保存单条 / 各类型下一号预览
    if (p === '/api/settings/doc-rules' && method === 'GET') {
      const [rules, preview] = await Promise.all([getDocNumberRules(db, wsid), previewNextNumbers(db, wsid)]);
      return json({ rules, preview });
    }
    if (p === '/api/settings/doc-rules' && method === 'POST') {
      if (!(await may('inventory','edit'))) return fail('no_permission', 403);
      const b = await body(request);
      const r = await saveDocNumberRule(db, wsid, b);
      if (r.error) return fail(r.error, 400);
      notify(env, wsid, 'settings');
      return json({ ok: true });
    }
    // v3.77（038）快捷操作中心：收藏配置存用户偏好（workspace_settings key='quick_favs'，含排序）
    if (p === '/api/settings/quick-favs' && method === 'GET') {
      const v = await getWorkspaceSetting(db, wsid, 'quick_favs', []);
      let favs = Array.isArray(v) ? v : [];
      // v3.81：兼容旧版写入的双层 JSON（曾把已序列化的字符串再交给 KV 层）。
      if (typeof v === 'string') { try { const x = JSON.parse(v); if (Array.isArray(x)) favs = x; } catch (e) { /* 保留空 */ } }
      return json({ favs });
    }
    if (p === '/api/settings/quick-favs' && method === 'POST') {
      const b = await body(request);
      if (!Array.isArray(b.favs)) return fail('favs 必填数组', 400);
      await setWorkspaceSetting(db, wsid, 'quick_favs', b.favs.slice(0, 30));
      notify(env, wsid, 'settings');
      return json({ ok: true });
    }
    // ---- 输出设置（v3.37 标签与打印）：企业标识 / 常用尺寸 / 蓝牙热敏打印机参数 ----
    // 存 workspace_settings 通用 KV（key='print_output'），账套级、多端共享，无需迁移。
    if (p === '/api/settings/print' && method === 'GET') {
      const value = await getWorkspaceSetting(db, wsid, 'print_output', null);
      return json({ value });
    }
    if (p === '/api/settings/print' && method === 'PUT') {
      // 打印设置属「日常使用偏好」而非权限管理动作，普通成员可改（与 rack-rule 的 edit 权限不同）
      const b = await body(request);
      const v = (b && typeof b.value === 'object' && b.value) ? b.value : null;
      if (!v) return fail('invalid_value', 400);
      // 体积守卫：只允许扁平小对象，防止被塞大字段把 KV 撑爆
      const j = JSON.stringify(v);
      if (j.length > 8192) return fail('too_large', 400);
      await setWorkspaceSetting(db, wsid, 'print_output', v);
      return json({ ok: true, value: v });
    }
    // ---- 打印模板自定义（039）：按单据类型配置公司名/LOGO/页眉页脚/字段显隐/纸张方向 ----
    // 存 workspace_settings 通用 KV（key='print_templates'），未配置前端回退默认模板，无需迁移。
    if (p === '/api/print-templates' && method === 'GET') {
      const value = await getWorkspaceSetting(db, wsid, 'print_templates', {});
      return json({ config: value || {} });
    }
    if (p === '/api/print-templates' && method === 'POST') {
      const b = await body(request);
      const cfg = (b && typeof b.config === 'object' && b.config) ? b.config : {};
      const j = JSON.stringify(cfg);
      if (j.length > 64 * 1024) return fail('too_large', 400);
      await setWorkspaceSetting(db, wsid, 'print_templates', cfg);
      return json({ ok: true });
    }
    // 全量移动加权平均成本重算（修复历史毛利漂移）。仅 owner/admin。
    if (p === '/api/costs/recompute' && method === 'POST') {
      if (wsGate.role !== 'owner' && wsGate.role !== 'admin') return fail('no_permission', 403);
      const r = await recomputeAllCosts(db, wsid);
      notify(env, wsid, 'products');
      return json(r);
    }

    // ---- 采购单 ----
    if (p === '/api/purchases' && method === 'GET') {
      const q = url.searchParams;
      return json(await listPurchases(db, wsid, { status: q.get('status') || '', page: +(q.get('page') || 1), pageSize: +(q.get('pageSize') || 30) }));
    }
    if (p === '/api/purchases' && method === 'POST') {
      if (!(await may('purchase','create'))) return fail('no_permission', 403);
      if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400);
      const b = await body(request);
      if (!b.warehouse_id || !Array.isArray(b.items) || !b.items.length) return fail('仓库与明细必填');
      const id = await createPurchase(db, wsid, b, b.items); notify(env, wsid, 'purchases'); return json({ id });
    }
    // 智能补货 → 采购单草稿（v3.22 增强）：按仓库/供应商自动拆分多张草稿，确认前不触库存
    if (p === '/api/purchases/from-reorder' && method === 'POST') {
      if (!(await may('purchase','create'))) return fail('no_permission', 403);
      if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400);
      const b = await body(request);
      if (!Array.isArray(b.items) || !b.items.length) return fail('明细必填');
      const r = await createReorderPurchaseOrders(db, wsid, b.items);
      if (r.error) return fail(r.error, 400);
      notify(env, wsid, 'purchases'); return json({ created: r.created });
    }
    // 商品最近采购供应商映射（智能补货自动带出供应商）
    if (p === '/api/products/last-suppliers' && method === 'GET') {
      const ids = (url.searchParams.get('ids') || '').split(',').map(s => Number(s)).filter(Boolean);
      const map = await productLastSuppliers(db, wsid, ids);
      return json({ map });
    }
    // 供应商历史采购价映射（v3.31 采购开单进阶）：采购开单选品自动带出最近价/均价提示
    if (p === '/api/purchase-price-map' && method === 'GET') {
      const sid = Number(url.searchParams.get('supplier_id')) || 0;
      const map = sid ? await supplierPriceMap(db, wsid, sid) : {};
      return json({ map });
    }
    // 039 供应商报价与比价：列表（?supplier_id / ?product_id；mode=compare 返回含过期标记+最低价高亮）
    if (p === '/api/supplier-quotes' && method === 'GET') {
      const sid = Number(url.searchParams.get('supplier_id')) || 0;
      const pid = Number(url.searchParams.get('product_id')) || 0;
      if (url.searchParams.get('mode') === 'compare') {
        if (!pid) return fail('请指定商品');
        return json({ rows: await quoteCompareForProduct(db, wsid, pid) });
      }
      return json({ rows: await listSupplierQuotes(db, wsid, { supplier_id: sid, product_id: pid }) });
    }
    if (p === '/api/supplier-quotes' && method === 'POST') {
      if (!(await may('parties', 'edit'))) return fail('no_permission', 403);
      const b = await body(request);
      const r = await saveSupplierQuote(db, wsid, b || {});
      if (r.error) return fail(r.error, 400);
      return json(r);
    }
    if (p === '/api/supplier-quotes' && method === 'DELETE') {
      if (!(await may('parties', 'delete'))) return fail('no_permission', 403);
      const id = Number(url.searchParams.get('id')) || 0;
      if (!id) return fail('缺少报价ID');
      await deleteSupplierQuote(db, wsid, id);
      return json({ ok: true });
    }
    // 039 有效期内最低报价映射（采购开单选品参考：?ids=1,2,3）
    if (p === '/api/supplier-quotes/best-map' && method === 'GET') {
      const ids = (url.searchParams.get('ids') || '').split(',').map(s => Number(s)).filter(Boolean);
      return json({ map: await bestQuoteMap(db, wsid, ids) });
    }
    {
      const m = p.match(/^\/api\/purchases\/(\d+)\/confirm$/);
      if (m && method === 'POST') { if (!(await may('purchase','audit'))) return fail('no_permission', 403); if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400); const b = await body(request); const r = await confirmPurchase(db, wsid, +m[1], { force: !!(b && b.force) }); if (r.error) return fail(r.error, 400); await logAudit(db, wsid, { operator_id: uid, operator_name: auth.user.name || auth.user.biz_name || '', action: 'confirm', target_type: 'purchase', target_id: +m[1], detail: '采购单确认入库' }); notify(env, wsid, 'purchases'); return json({ ok: true, forced: !!r.forced, batches: r.batches || 0, serials: r.serials || null }); }
    }
    {
      const m = p.match(/^\/api\/purchases\/(\d+)\/cancel$/);
      if (m && method === 'POST') { if (!(await may('purchase','delete'))) return fail('no_permission', 403); if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400); const r = await cancelPurchase(db, wsid, +m[1]); if (r.error) return fail(r.error, 400); await logAudit(db, wsid, { operator_id: uid, operator_name: auth.user.name || auth.user.biz_name || '', action: 'cancel', target_type: 'purchase', target_id: +m[1], detail: '采购单作废回滚库存' }); notify(env, wsid, 'purchases'); return json({ ok: true, reverted: r.reverted }); }
    }
    {
      const m = p.match(/^\/api\/purchases\/(\d+)$/);
      if (m) {
        const id = +m[1];
        if (method === 'GET') { const o = await getPurchase(db, id, wsid); if (!o) return fail('not found', 404); o.items = await getPurchaseItems(db, id); return json(o); }
        // v3.33 草稿再编辑：POST 更新采购草稿（仅 draft，保留原 id/单号）
        if (method === 'POST') {
          if (!(await may('purchase','create'))) return fail('no_permission', 403);
          if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400);
          const b = await body(request);
          if (!b.warehouse_id || !Array.isArray(b.items) || !b.items.length) return fail('仓库与明细必填');
          const r = await updatePurchase(db, wsid, id, b, b.items);
          if (r.error) return fail(r.error, 400);
          notify(env, wsid, 'purchases'); return json({ ok: true, id: r.id, code: r.code });
        }
      }
    }
    // 采购入库单打印数据
    {
      const m = p.match(/^\/api\/purchases\/(\d+)\/print$/);
      if (m && method === 'GET') { const d = await purchasePrintData(db, wsid, +m[1]); if (!d) return fail('not found', 404); return json(d); }
    }
    // 采购入库单打印次数自增（打印版式回显「第 N 次」）；同落打印审计流水（v3.32）
    {
      const m = p.match(/^\/api\/purchases\/(\d+)\/print-count$/);
      if (m && method === 'POST') { const c = await bumpPurchasePrintCount(db, wsid, +m[1], String(auth.user.id||''), auth.user.name||''); if (c === null) return fail('not found', 404); return json({ ok: true, print_count: c }); }
    }
    // 采购入库单打印审计流水（v3.32）：详情抽屉「打印记录」
    {
      const m = p.match(/^\/api\/purchases\/(\d+)\/print-logs$/);
      if (m && method === 'GET') { const logs = await listPrintLogs(db, wsid, 'purchase', +m[1]); return json({ ok: true, logs }); }
    }

    // ---- 销售单（开单）----
    if (p === '/api/sales' && method === 'GET') {
      const q = url.searchParams;
      return json(await listSales(db, wsid, { status: q.get('status') || '', page: +(q.get('page') || 1), pageSize: +(q.get('pageSize') || 30) }));
    }
    if (p === '/api/sales' && method === 'POST') {
      if (!(await may('sale','create'))) return fail('no_permission', 403);
      if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400);
      const b = await body(request);
      if (!b.warehouse_id || !Array.isArray(b.items) || !b.items.length) return fail('仓库与明细必填');
      const id = await createSale(db, wsid, b, b.items); notify(env, wsid, 'sales'); return json({ id });
    }
    {
      const m = p.match(/^\/api\/sales\/(\d+)\/confirm$/);
      if (m && method === 'POST') { if (!(await may('sale','audit'))) return fail('no_permission', 403); if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400); const b = await body(request); const r = await confirmSale(db, wsid, +m[1], { force: !!(b && b.force) }); if (r.error) return fail(r.error, 400); await logAudit(db, wsid, { operator_id: uid, operator_name: auth.user.name || auth.user.biz_name || '', action: 'confirm', target_type: 'sale', target_id: +m[1], detail: '销售单确认出库' + (r.forced ? '（信用超限强制通过）' : '') }); notify(env, wsid, 'sales'); return json({ ok: true, forced: r.forced, batches: r.batches, neg: !!r.neg, neg_items: r.negItems || [], serials: r.serials || null }); }
    }
    {
      const m = p.match(/^\/api\/sales\/(\d+)\/cancel$/);
      if (m && method === 'POST') { if (!(await may('sale','delete'))) return fail('no_permission', 403); if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400); const r = await cancelSale(db, wsid, +m[1]); if (r.error) return fail(r.error, 400); await logAudit(db, wsid, { operator_id: uid, operator_name: auth.user.name || auth.user.biz_name || '', action: 'cancel', target_type: 'sale', target_id: +m[1], detail: '销售单作废回滚库存' }); notify(env, wsid, 'sales'); return json({ ok: true, reverted: r.reverted }); }
    }
    {
      const m = p.match(/^\/api\/sales\/(\d+)$/);
      if (m) {
        const id = +m[1];
        if (method === 'GET') { const o = await getSale(db, id, wsid); if (!o) return fail('not found', 404); o.items = await getSaleItems(db, id); return json(o); }
        // v3.33 草稿再编辑：POST 更新销售草稿（仅 draft，保留原 id/单号）
        if (method === 'POST') {
          if (!(await may('sale','create'))) return fail('no_permission', 403);
          if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400);
          const b = await body(request);
          if (!b.warehouse_id || !Array.isArray(b.items) || !b.items.length) return fail('仓库与明细必填');
          const r = await updateSale(db, wsid, id, b, b.items);
          if (r.error) return fail(r.error, 400);
          notify(env, wsid, 'sales'); return json({ ok: true, id: r.id, code: r.code });
        }
      }
    }
    // 已确认销售单的可退明细（限量退货：统计已退数量，返回仍可退量）
    {
      const m = p.match(/^\/api\/sales\/(\d+)\/returnable$/);
      if (m && method === 'GET') {
        const r = await returnableOfSale(db, wsid, +m[1]);
        if (r.error) return fail(r.error, 400);
        return json(r);
      }
    }
    // ---- v3.113 销售报价单：列表 / 创建 / 详情 / 改 / 删 / 状态 / 转销售单 ----
    if (p === '/api/sales-quotes' && method === 'GET') {
      const q = url.searchParams;
      return json(await listSalesQuotes(db, wsid, {
        status: q.get('status') || '', customer_id: +(q.get('customer_id') || 0),
        q: q.get('q') || '', page: +(q.get('page') || 1), pageSize: +(q.get('pageSize') || 30),
      }));
    }
    if (p === '/api/sales-quotes' && method === 'POST') {
      if (!(await may('sale','create'))) return fail('no_permission', 403);
      if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400);
      const b = await body(request);
      if (!b.warehouse_id || !Array.isArray(b.items) || !b.items.length) return fail('仓库与明细必填');
      const id = await createSalesQuote(db, wsid, b, b.items);
      if (id && id.error) return fail(id.error, 400);
      notify(env, wsid, 'sales'); return json({ id });
    }
    {
      const m = p.match(/^\/api\/sales-quotes\/(\d+)$/);
      if (m) {
        const id = +m[1];
        if (method === 'GET') {
          const o = await getSalesQuote(db, wsid, id);
          if (!o) return fail('not_found', 404);
          return json(o);
        }
        if (method === 'POST') {
          if (!(await may('sale','create'))) return fail('no_permission', 403);
          if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400);
          const b = await body(request);
          if (!b.warehouse_id || !Array.isArray(b.items) || !b.items.length) return fail('仓库与明细必填');
          const r = await updateSalesQuote(db, wsid, id, b, b.items);
          if (r.error) return fail(r.error, 400);
          notify(env, wsid, 'sales'); return json({ ok: true, id: r.id, code: r.code });
        }
        if (method === 'DELETE') {
          if (!(await may('sale','delete'))) return fail('no_permission', 403);
          const r = await deleteSalesQuote(db, wsid, id);
          if (r.error) return fail(r.error, 400);
          notify(env, wsid, 'sales'); return json({ ok: true });
        }
      }
    }
    {
      const m = p.match(/^\/api\/sales-quotes\/(\d+)\/status$/);
      if (m && method === 'POST') {
        if (!(await may('sale','create'))) return fail('no_permission', 403);
        if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400);
        const b = await body(request);
        const r = await setSalesQuoteStatus(db, wsid, +m[1], b && b.status);
        if (r.error) return fail(r.error, 400);
        notify(env, wsid, 'sales'); return json(r);
      }
    }
    {
      const m = p.match(/^\/api\/sales-quotes\/(\d+)\/convert$/);
      if (m && method === 'POST') {
        if (!(await may('sale','create'))) return fail('no_permission', 403);
        if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400);
        const b = await body(request);
        const r = await convertSalesQuoteToSale(db, wsid, +m[1], { created_by: uid, note: b && b.note });
        if (r.error) return fail(r.error, 400);
        notify(env, wsid, 'sales'); return json(r);
      }
    }
    // ---- v3.115 采购申请单：列表 / 创建 / 详情 / 改 / 删 / 状态 / 转采购单 ----
    if (p === '/api/purchase-requisitions' && method === 'GET') {
      const q = url.searchParams;
      return json(await listPurchaseRequisitions(db, wsid, {
        status: q.get('status') || '', warehouse_id: +(q.get('warehouse_id') || 0),
        q: q.get('q') || '', page: +(q.get('page') || 1), pageSize: +(q.get('pageSize') || 30),
      }));
    }
    if (p === '/api/purchase-requisitions' && method === 'POST') {
      if (!(await may('purchase', 'create'))) return fail('no_permission', 403);
      if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400);
      const b = await body(request);
      if (!b.warehouse_id || !Array.isArray(b.items) || !b.items.length) return fail('仓库与明细必填');
      const id = await createPurchaseRequisition(db, wsid, b, b.items);
      if (id && id.error) return fail(id.error, 400);
      notify(env, wsid, 'purchases'); return json({ id });
    }
    {
      const m = p.match(/^\/api\/purchase-requisitions\/(\d+)$/);
      if (m) {
        const id = +m[1];
        if (method === 'GET') {
          const o = await getPurchaseRequisition(db, wsid, id);
          if (!o) return fail('not_found', 404);
          return json(o);
        }
        if (method === 'POST') {
          if (!(await may('purchase', 'create'))) return fail('no_permission', 403);
          if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400);
          const b = await body(request);
          if (!b.warehouse_id || !Array.isArray(b.items) || !b.items.length) return fail('仓库与明细必填');
          const r = await updatePurchaseRequisition(db, wsid, id, b, b.items);
          if (r.error) return fail(r.error, 400);
          notify(env, wsid, 'purchases'); return json({ ok: true, id: r.id, code: r.code });
        }
        if (method === 'DELETE') {
          if (!(await may('purchase', 'delete'))) return fail('no_permission', 403);
          const r = await deletePurchaseRequisition(db, wsid, id);
          if (r.error) return fail(r.error, 400);
          notify(env, wsid, 'purchases'); return json({ ok: true });
        }
      }
    }
    {
      const m = p.match(/^\/api\/purchase-requisitions\/(\d+)\/status$/);
      if (m && method === 'POST') {
        if (!(await may('purchase', 'create'))) return fail('no_permission', 403);
        if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400);
        const b = await body(request);
        const r = await setPurchaseRequisitionStatus(db, wsid, +m[1], b && b.status);
        if (r.error) return fail(r.error, 400);
        notify(env, wsid, 'purchases'); return json(r);
      }
    }
    {
      const m = p.match(/^\/api\/purchase-requisitions\/(\d+)\/convert$/);
      if (m && method === 'POST') {
        if (!(await may('purchase', 'create'))) return fail('no_permission', 403);
        if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400);
        const b = await body(request);
        const r = await convertPurchaseRequisitionToPurchase(db, wsid, +m[1], {
          created_by: uid,
          supplier_id: b && b.supplier_id ? +b.supplier_id : null,
          warehouse_id: b && b.warehouse_id ? +b.warehouse_id : null,
          maker_emp_id: b && b.maker_emp_id ? +b.maker_emp_id : null,
        });
        if (r.error) return fail(r.error, 400);
        notify(env, wsid, 'purchases'); return json(r);
      }
    }
    // ---- 销售退货单：列表 / 创建 ----
    if (p === '/api/returns' && method === 'GET') {
      const q = url.searchParams;
      return json(await listSaleReturns(db, wsid, { status: q.get('status') || '', page: +(q.get('page') || 1), pageSize: +(q.get('pageSize') || 30) }));
    }
    if (p === '/api/returns' && method === 'POST') {
      if (!(await may('sale','create'))) return fail('no_permission', 403);
      if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400);
      const b = await body(request);
      if (!Array.isArray(b.items) || !b.items.length) return fail('退货明细必填');
      try {
        const r = await createSaleReturn(db, wsid, {
          source_sale_id: b.source_sale_id ? +b.source_sale_id : null,
          warehouse_id: +b.warehouse_id, customer_id: b.customer_id ? +b.customer_id : null,
          reason: b.reason || '', note: b.note || '', created_by: uid,
        }, b.items);
        if (r.error) return fail(r.error, 400);
        notify(env, wsid, 'returns');
        return json(r);
      } catch (e) {
        if (/over_return/.test(String(e.message || ''))) return fail('退货数量超过可退数量', 400);
        throw e;
      }
    }
    // 退货单详情 / 确认 / 撤销
    {
      const m = p.match(/^\/api\/returns\/(\d+)\/confirm$/);
      if (m && method === 'POST') {
        if (!(await may('sale','audit'))) return fail('no_permission', 403);
        if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400);
        const r = await confirmSaleReturn(db, wsid, +m[1]);
        if (r.error) return fail(r.error, 400);
        notify(env, wsid, 'returns'); notify(env, wsid, 'inventory');
        return json({ ok: true, serials: r.serials || null });
      }
    }
    {
      const m = p.match(/^\/api\/returns\/(\d+)\/cancel$/);
      if (m && method === 'POST') {
        if (!(await may('sale','delete'))) return fail('no_permission', 403);
        if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400);
        const r = await cancelSaleReturn(db, wsid, +m[1]);
        if (r.error) return fail(r.error, 400);
        notify(env, wsid, 'returns');
        return json({ ok: true });
      }
    }
    {
      const m = p.match(/^\/api\/returns\/(\d+)$/);
      if (m) {
        const id = +m[1];
        if (method === 'GET') { const o = await getSaleReturnDetail(db, id, wsid); if (!o) return fail('not found', 404); o.items = await getSaleReturnItems(db, id); return json(o); }
      }
    }
    // ---- 采购退货 / 进货退货（v1.7）----
    {
      const m = p.match(/^\/api\/purchases\/(\d+)\/returnable$/);
      if (m && method === 'GET') {
        const r = await returnableOfPurchase(db, wsid, +m[1]);
        if (r.error) return fail(r.error, 400);
        return json(r);
      }
    }
    if (p === '/api/purchase-returns' && method === 'GET') {
      const q = url.searchParams;
      return json(await listPurchaseReturns(db, wsid, { status: q.get('status') || '', page: +(q.get('page') || 1), pageSize: +(q.get('pageSize') || 30) }));
    }
    if (p === '/api/purchase-returns' && method === 'POST') {
      if (!(await may('purchase','create'))) return fail('no_permission', 403);
      if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400);
      const b = await body(request);
      if (!Array.isArray(b.items) || !b.items.length) return fail('退货明细必填');
      try {
        const r = await createPurchaseReturn(db, wsid, {
          source_purchase_id: b.source_purchase_id ? +b.source_purchase_id : null,
          warehouse_id: +b.warehouse_id, supplier_id: b.supplier_id ? +b.supplier_id : null,
          reason: b.reason || '', note: b.note || '', created_by: uid,
        }, b.items);
        if (r.error) return fail(r.error, 400);
        notify(env, wsid, 'purchase-returns');
        return json(r);
      } catch (e) {
        if (/over_return/.test(String(e.message || ''))) return fail('退货数量超过可退数量', 400);
        throw e;
      }
    }
    {
      const m = p.match(/^\/api\/purchase-returns\/(\d+)\/confirm$/);
      if (m && method === 'POST') {
        if (!(await may('purchase','audit'))) return fail('no_permission', 403);
        if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400);
        const r = await confirmPurchaseReturn(db, wsid, +m[1]);
        if (r.error) return fail(r.error, 400);
        notify(env, wsid, 'purchase-returns'); notify(env, wsid, 'inventory');
        return json({ ok: true, serials: r.serials || null });
      }
    }
    {
      const m = p.match(/^\/api\/purchase-returns\/(\d+)\/cancel$/);
      if (m && method === 'POST') {
        if (!(await may('purchase','delete'))) return fail('no_permission', 403);
        if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400);
        const r = await cancelPurchaseReturn(db, wsid, +m[1]);
        if (r.error) return fail(r.error, 400);
        notify(env, wsid, 'purchase-returns');
        return json({ ok: true });
      }
    }
    {
      const m = p.match(/^\/api\/purchase-returns\/(\d+)$/);
      if (m) {
        const id = +m[1];
        if (method === 'GET') { const o = await getPurchaseReturnDetail(db, id, wsid); if (!o) return fail('not found', 404); o.items = await getPurchaseReturnItems(db, id); return json(o); }
      }
    }
    // v3.72 商品套餐/组合销售
    if (p === '/api/combos' && method === 'GET') return json(await listCombos(db, wsid, url.searchParams.get('kw') || ''));
    if (p === '/api/combos' && method === 'POST') {
      if (!(await may('inventory', 'write'))) return fail('no_permission', 403);
      if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400);
      const b = await body(request);
      const r = await createCombo(db, wsid, { name: b.name, price: b.price, note: b.note, items: b.items });
      if (r.error) return fail(r.error, 400);
      return json({ id: r.id });
    }
    {
      const m = p.match(/^\/api\/combos\/(\d+)$/);
      if (m) {
        const id = +m[1];
        if (method === 'GET') { const c = await getCombo(db, wsid, id); if (!c) return fail('not found', 404); return json(c); }
        if (method === 'PUT') { const b = await body(request); const r = await updateCombo(db, wsid, id, { name: b.name, price: b.price, note: b.note, status: b.status, items: b.items }); if (r.error) return fail(r.error, 400); return json({ ok: true }); }
        if (method === 'DELETE') { const r = await deleteCombo(db, wsid, id); if (r.error) return fail(r.error, 400); return json({ ok: true }); }
      }
    }
    // v3.72 智能开单：客户常购商品推荐（频次 + 最近成交价）
    if (p === '/api/sales/recommend' && method === 'GET') {
      const cid = +(url.searchParams.get('customer_id') || 0);
      if (!cid) return json({ rows: [] });
      return json({ rows: await recommendForCustomer(db, wsid, cid, +(url.searchParams.get('limit') || 12)) });
    }
    // v3.72 待出入库：销售单标记出库 / 采购单标记入库
    {
      const m = p.match(/^\/api\/sales\/(\d+)\/ship$/);
      if (m && method === 'POST') { const r = await markOrderShipped(db, wsid, +m[1]); if (r.error) return fail(r.error, 400); await logAudit(db, wsid, { operator_id: uid, operator_name: auth.user.name || auth.user.biz_name || '', action: 'out', target_type: 'sale', target_id: +m[1], detail: '销售单标记出库' }); return json({ ok: true }); }
    }
    {
      const m = p.match(/^\/api\/purchases\/(\d+)\/receive$/);
      if (m && method === 'POST') { const r = await markOrderReceived(db, wsid, +m[1]); if (r.error) return fail(r.error, 400); await logAudit(db, wsid, { operator_id: uid, operator_name: auth.user.name || auth.user.biz_name || '', action: 'in', target_type: 'purchase', target_id: +m[1], detail: '采购单标记入库' }); return json({ ok: true }); }
    }
    // v3.72 云打印队列
    if (p === '/api/print-tasks' && method === 'GET') return json(await listPrintTasks(db, wsid, url.searchParams.get('status') || ''));
    if (p === '/api/print-tasks' && method === 'POST') {
      const b = await body(request);
      const r = await createPrintTask(db, wsid, { ref_type: b.ref_type, ref_id: b.ref_id, doc_code: b.doc_code, created_by: auth.user.id });
      if (r.error) return fail(r.error, 400);
      return json(r);
    }
    {
      const m = p.match(/^\/api\/print-tasks\/(\d+)\/reprint$/);
      if (m && method === 'POST') { const r = await reprintPrintTask(db, wsid, +m[1]); if (r.error) return fail(r.error, 400); return json({ ok: true }); }
    }
    {
      const m = p.match(/^\/api\/print-tasks\/(\d+)\/finish$/);
      if (m && method === 'POST') { const b = await body(request); const r = await finishPrintTask(db, wsid, +m[1], b.ok !== false); if (r.error) return fail(r.error, 400); return json({ ok: true }); }
    }
    // 退货单打印数据：销售退货 /api/returns/:id/print（kind=sale）、采购退货 /api/purchase-returns/:id/print（kind=purchase）
    {
      const m = p.match(/^\/api\/returns\/(\d+)\/print$/);
      if (m && method === 'GET') { const d = await returnPrintData(db, wsid, +m[1], 'sale'); if (!d) return fail('not found', 404); return json(d); }
    }
    {
      const m = p.match(/^\/api\/purchase-returns\/(\d+)\/print$/);
      if (m && method === 'GET') { const d = await returnPrintData(db, wsid, +m[1], 'purchase'); if (!d) return fail('not found', 404); return json(d); }
    }
    // 销售出库单打印数据（含客户/仓库快照 + 明细条码）。confirmed/草稿均可预览打印。
    {
      const m = p.match(/^\/api\/sales\/(\d+)\/print$/);
      if (m && method === 'GET') { const d = await salePrintData(db, wsid, +m[1]); if (!d) return fail('not found', 404); return json(d); }
    }
    // 销售出库单打印次数自增（打印版式回显「第 N 次」）；同落打印审计流水（v3.32）
    {
      const m = p.match(/^\/api\/sales\/(\d+)\/print-count$/);
      if (m && method === 'POST') { const c = await bumpSalePrintCount(db, wsid, +m[1], String(auth.user.id||''), auth.user.name||''); if (c === null) return fail('not found', 404); return json({ ok: true, print_count: c }); }
    }
    // 销售出库单打印审计流水（v3.32）：详情抽屉「打印记录」
    {
      const m = p.match(/^\/api\/sales\/(\d+)\/print-logs$/);
      if (m && method === 'GET') { const logs = await listPrintLogs(db, wsid, 'sale', +m[1]); return json({ ok: true, logs }); }
    }
    // 销售单分享与签字状态：生成短链、查状态、撤销（仅 owner/admin 可操作）
    {
      const m = p.match(/^\/api\/sales\/(\d+)\/share$/);
      if (m) {
        if (wsGate.role !== 'owner' && wsGate.role !== 'admin') return fail('no_permission', 403);
        const id = +m[1];
        if (method === 'POST') {
          const b = await body(request).catch(()=>({}));
          const o = await getSale(db, id, wsid); if (!o) return fail('not found', 404);
          // BUG-FIX(v3.16)：force=true 时撤销该订单全部 active 分享再创建新链，
          // 用于「打开弹窗时旧 share 仍 active 但 token 不可恢复」的兜底——
          // 前端再打开弹窗就能拿到 url + 二维码。force=false（默认）保留原有 reuse 语义。
          let force = !!(b && b.force);
          if (force) await revokeAllActiveShares(db, wsid, 'sales', id);
          const r = await createOrReuseShare(db, { owner: wsid, orderKind: 'sales', orderId: id, createdBy: uid, note: b.note || '', ip: request.headers.get('cf-connecting-ip') || '' });
          const shareUrl = r.token ? `${url.origin}/share/${r.token}` : null;
          return json({ share_id: r.share.id, url: shareUrl, token: r.token, reused: r.reused, force, expires_at: r.share.expires_at, revoked: r.share.revoked });
        }
        if (method === 'GET') return json(await listShareForOrder(db, wsid, 'sales', id));
      }
    }
    {
      const m = p.match(/^\/api\/sales\/\d+\/share\/(\d+)\/revoke$/);
      if (m && method === 'POST') {
        if (wsGate.role !== 'owner' && wsGate.role !== 'admin') return fail('no_permission', 403);
        const u0 = await getUserById(db, uid);
        await revokeShare(db, wsid, +m[1], u0 ? u0.name : ''); return json({ ok: true });
      }
    }
    // 采购单分享（对称支持）
    {
      const m = p.match(/^\/api\/purchases\/(\d+)\/share$/);
      if (m) {
        if (wsGate.role !== 'owner' && wsGate.role !== 'admin') return fail('no_permission', 403);
        const id = +m[1];
        if (method === 'POST') {
          const b = await body(request).catch(()=>({}));
          const o = await getPurchase(db, id, wsid); if (!o) return fail('not found', 404);
          // BUG-FIX(v3.16)：force=true 时撤销该订单全部 active 分享再创建新链，
          // 用于「打开弹窗时旧 share 仍 active 但 token 不可恢复」的兜底。
          let force = !!(b && b.force);
          if (force) await revokeAllActiveShares(db, wsid, 'purchases', id);
          const r = await createOrReuseShare(db, { owner: wsid, orderKind: 'purchases', orderId: id, createdBy: uid, note: b.note || '', ip: request.headers.get('cf-connecting-ip') || '' });
          const shareUrl = r.token ? `${url.origin}/share/${r.token}` : null;
          return json({ share_id: r.share.id, url: shareUrl, token: r.token, reused: r.reused, force, expires_at: r.share.expires_at, revoked: r.share.revoked });
        }
        if (method === 'GET') return json(await listShareForOrder(db, wsid, 'purchases', id));
      }
    }
    {
      const m = p.match(/^\/api\/purchases\/\d+\/share\/(\d+)\/revoke$/);
      if (m && method === 'POST') {
        if (wsGate.role !== 'owner' && wsGate.role !== 'admin') return fail('no_permission', 403);
        const u = await getUserById(db, uid);
        await revokeShare(db, wsid, +m[1], u ? u.name : ''); return json({ ok: true });
      }
    }
    // 电子签字角色开关（v3.16b）：GET 读启用角色，POST {roles:[...]} 设置（每账套）
    if (p === '/api/share-roles') {
      if (wsGate.role !== 'owner' && wsGate.role !== 'admin') return fail('no_permission', 403);
      if (method === 'GET') return json({ roles: await getShareRoles(db, wsid) });
      if (method === 'POST') {
        const b = await body(request).catch(() => ({}));
        const r = await setShareRoles(db, wsid, b.roles);
        if (r.error) return fail(r.error, 400);
        return json({ roles: r.roles });
      }
    }

    // ---- 调拨单 ----
    // v3.44：调拨列表支持 状态/关键字/分页（total 供前端翻页）
    if (p === '/api/transfers' && method === 'GET') {
      const q = url.searchParams;
      return json(await listTransfers(db, wsid, {
        page: +(q.get('page') || 1),
        pageSize: +(q.get('pageSize') || 30),
        status: q.get('status') || '',
        q: q.get('q') || '',
      }));
    }
    if (p === '/api/transfers' && method === 'POST') {
      if (!(await may('inventory','create'))) return fail('no_permission', 403);
      if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400);
      const b = await body(request);
      if (!b.from_wh || !b.to_wh || !Array.isArray(b.items) || !b.items.length) return fail('调出/调入仓与明细必填');
      const id = await createTransfer(db, wsid, b, b.items); notify(env, wsid, 'transfers'); return json({ id });
    }
    {
      const m = p.match(/^\/api\/transfers\/(\d+)\/confirm$/);
      if (m && method === 'POST') { if (!(await may('inventory','audit'))) return fail('no_permission', 403); if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400); const r = await confirmTransfer(db, wsid, +m[1]); if (r.error) return fail(r.error, 400); notify(env, wsid, 'transfers'); return json({ ok: true, warnings: r.warnings || null, serials: r.serials || null }); }
    }
    {
      const m = p.match(/^\/api\/transfers\/(\d+)\/cancel$/);
      if (m && method === 'POST') { if (!(await may('inventory','delete'))) return fail('no_permission', 403); if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400); const r = await cancelTransfer(db, wsid, +m[1]); if (r.error) return fail(r.error, 400); notify(env, wsid, 'transfers'); return json({ ok: true, reverted: r.reverted }); }
    }
    {
      const m = p.match(/^\/api\/transfers\/(\d+)$/);
      if (m) {
        const id = +m[1];
        if (method === 'GET') { const o = await getTransfer(db, id, wsid); if (!o) return fail('not found', 404); o.items = await getTransferItems(db, id); return json(o); }
      }
    }

    // ---- 手动备份（Free 计划可用，导出本人数据到 R2）----
    if (p === '/api/backup' && method === 'POST') {
      if (!(await may('backup','create'))) return fail('no_permission', 403);
      // 明细表(purchase_items/sales_items/transfer_items)无 owner 列：由外层单据按 owner 隔离，故对其全量导出；
      // 其余主表带 owner 列，按本人 wsid 过滤。owner 是否存在的探测用 pragma_table_info 一次完成。
      const tables = ['categories', 'warehouses', 'products', 'inventory', 'suppliers', 'customers',
        'purchase_orders', 'purchase_items', 'sales_orders', 'sales_items', 'transfers', 'transfer_items', 'stock_logs'];
      const noOwner = new Set(['purchase_items', 'sales_items', 'transfer_items']);
      const dump = {};
      for (const t of tables) {
        const sql = noOwner.has(t) ? `SELECT * FROM ${t}` : `SELECT * FROM ${t} WHERE owner=?`;
        const args = noOwner.has(t) ? [] : [wsid];
        dump[t] = (await db.prepare(sql).bind(...args).all()).results;
      }
      const date = dayStr(Date.now(), tzOffsetOf(env));
      const key = `backups/u${wsid}-${date}.json`;
      const payload = JSON.stringify(dump);
      await env.FILES.put(key, payload, { httpMetadata: { contentType: 'application/json' } });
      return json({ ok: true, key, bytes: payload.length });
    }
    // 备份历史列表：R2 按 backups/u{wsid}- 前缀枚举，按备份时间倒序（同一天多次备份只留最近一份，key 带日期天然覆盖）
    if (p === '/api/backups' && method === 'GET') {
      if (!(await may('backup', 'view'))) return fail('no_permission', 403);
      let objects = [];
      try { const lst = await env.FILES.list({ prefix: `backups/u${wsid}-` }); objects = (lst.objects || []).map(o => ({ key: o.key, bytes: o.size, uploaded: o.uploaded })); }
      catch (e) { return json({ ok: true, rows: [] }); }
      objects.sort((a, b) => (Number(b.uploaded) || 0) - (Number(a.uploaded) || 0));
      const rows = objects.map(o => ({ key: o.key, bytes: o.bytes, uploaded: o.uploaded, time_label: fmtDateTime(o.uploaded, tzOffsetOf(env)) }));
      return json({ ok: true, rows, keep: 20 });
    }

    // ---- v2.5 全模块数据导出（UTF-8 BOM CSV，Excel 兼容；owner 隔离 + Bearer 鉴权同上）----
    {
      const m = p.match(/^\/api\/export\/([a-z]+)$/);
      if (m && method === 'GET') {
        const r = await exportModuleCsv(db, wsid, m[1]);
        if (r.error) return fail(r.error === 'bad_export_type' ? '不支持的导出类型' : r.error, 400);
        const fn = encodeURIComponent(r.filename);
        return new Response('\ufeff' + r.content, {
          status: 200,
          headers: {
            'content-type': 'text/csv; charset=utf-8',
            'content-disposition': `attachment; filename*=UTF-8''${fn}`,
            'cache-control': 'no-store',
            'access-control-allow-origin': '*',
          },
        });
      }
    }

    // ---- 报表 ----
    if (p === '/api/reports/overview' && method === 'GET') return json(await reportOverview(db, wsid));
    if (p === '/api/reports/sales' && method === 'GET') return json(await reportSalesByDay(db, wsid, +(url.searchParams.get('days') || 14)));
    if (p === '/api/reports/top' && method === 'GET') return json(await reportTopProducts(db, wsid, +(url.searchParams.get('limit') || 10)));
    if (p === '/api/reports/top-customers' && method === 'GET') return json(await reportTopCustomers(db, wsid, +(url.searchParams.get('limit') || 10)));
    if (p === '/api/reports/inventory-distribution' && method === 'GET') return json(await reportInventoryDistribution(db, wsid));
    // v3.77（038）业绩排行看板增强：员工业绩榜 / 时段热力（时间范围切换）
    if (p === '/api/reports/staff-ranking' && method === 'GET') return json(await reportStaffRanking(db, wsid, { days: +(url.searchParams.get('days') || 30), limit: +(url.searchParams.get('limit') || 10) }));
    if (p === '/api/reports/sales-hourly' && method === 'GET') return json(await reportSalesHourly(db, wsid, { days: +(url.searchParams.get('days') || 30) }));
    // v3.77（038）成本核算增强：移动加权口径汇总（仓库/分类）+ 近30天成本变动明细
    if (p === '/api/costing/summary' && method === 'GET') return json(await reportCostSummary(db, wsid));
    if (p === '/api/costing/changes' && method === 'GET') return json(await reportCostChanges(db, wsid, { days: +(url.searchParams.get('days') || 30), limit: +(url.searchParams.get('limit') || 200) }));
    if (p === '/api/reports/wait-io' && method === 'GET') return json(await getWaitIOOrders(db, wsid, +(url.searchParams.get('limit') || 10)));
    if (p === '/api/reports/low' && method === 'GET') return json(await reportLowStock(db, wsid, +(url.searchParams.get('limit') || 50)));
    if (p === '/api/reports/profit' && method === 'GET') {
      const now = Date.now();
      const from = +(url.searchParams.get('from') || 0);
      const days = +(url.searchParams.get('days') || 0);
      const fromTs = from || (days > 0 ? now - days * 86400000 : 0);
      const summary = await reportProfit(db, wsid, fromTs, now);
      const byDay = fromTs ? await reportProfitByDay(db, wsid, fromTs, now) : [];
      return json({ ...summary, byDay });
    }
    // 经营同环比（滑动窗口对比，口径公平）：本期 vs 上一期 vs 去年同期 —— 收入/毛利/毛利率
    if (p === '/api/reports/compare' && method === 'GET') {
      const DAY = 86400000;
      const days = Math.max(1, +(url.searchParams.get('days') || 30));
      const now = Date.now();
      const cur = { start: now - days * DAY, end: now };
      const prev = { start: now - 2 * days * DAY, end: now - days * DAY };
      const yoy = { start: now - 365 * DAY - days * DAY, end: now - 365 * DAY };
      const [c, p30, y30] = await Promise.all([
        reportProfit(db, wsid, cur.start, cur.end),
        reportProfit(db, wsid, prev.start, prev.end),
        reportProfit(db, wsid, yoy.start, yoy.end),
      ]);
      const pct = (a, b) => (b > 0 ? Math.round(((a - b) / b) * 1000) / 10 : (a > 0 ? null : 0));
      return json({
        days,
        current: { revenue: c.revenue, gross: c.gross, orders: c.orders, margin: c.margin, purchased: c.purchased },
        prev: { revenue: p30.revenue, gross: p30.gross, orders: p30.orders, margin: p30.margin },
        yoy: { revenue: y30.revenue, gross: y30.gross, orders: y30.orders, margin: y30.margin },
        mom: { revenue_pct: pct(c.revenue, p30.revenue), gross_pct: pct(c.gross, p30.gross) },
        yoyP: { revenue_pct: pct(c.revenue, y30.revenue), gross_pct: pct(c.gross, y30.gross) },
      });
    }


    // ---- v3.48 序列号（一物一码）全生命周期追溯 ----
    // 配件级追溯：登记 → 入库/出库 → 装机 → 售后 → 报废，每件全程留痕。
    // 注意：固定路径（stats/warranty/trace/transit）必须排在任何 :id 通配之前。
    // 入参口径：下划线与驼峰都收（既有接口查询参数多为下划线，前端 JS 习惯驼峰），
    // 避免调用方因命名风格不同而「静默传空」——E2E 时就踩过 machineId 被忽略的坑。
    const pick = (o, snake, camel) => (o[snake] !== undefined ? o[snake] : o[camel]);
    if (p === '/api/serials' && method === 'GET') {
      if (!(await may('inventory','view'))) return fail('no_permission', 403);
      return json(await listSerials(db, wsid, {
        productId: url.searchParams.get('product_id') || '',
        warehouseId: url.searchParams.get('warehouse_id') || '',
        batchId: url.searchParams.get('batch_id') || '',
        status: url.searchParams.get('status') || '',
        q: url.searchParams.get('q') || '',
        partyId: url.searchParams.get('party_id') || '',
        machineId: url.searchParams.get('machine_id') || '',
        warrantyDueDays: url.searchParams.get('warranty_due_days') || '',
        page: Number(url.searchParams.get('page') || 1),
        pageSize: Math.min(Number(url.searchParams.get('page_size') || 50), 200),
      }));
    }
    // v3.49 开单选件：某商品在某仓的在库件（须排在所有 :sn 通配之前）
    if (p === '/api/serials/available' && method === 'GET') {
      if (!(await may('inventory','view'))) return fail('no_permission', 403);
      return json(await listAvailableSerials(db, wsid, {
        productId: url.searchParams.get('product_id'),
        warehouseId: url.searchParams.get('warehouse_id'),
        q: url.searchParams.get('q') || '',
        limit: Number(url.searchParams.get('limit') || 200),
        status: url.searchParams.get('status') || 'instock',
      }));
    }
    if (p === '/api/serials/stats' && method === 'GET') {
      if (!(await may('inventory','view'))) return fail('no_permission', 403);
      return json(await serialStats(db, wsid, { dueDays: Number(url.searchParams.get('due_days') || 30) }));
    }
    if (p === '/api/serials/warranty' && method === 'GET') {
      if (!(await may('inventory','view'))) return fail('no_permission', 403);
      return json(await serialWarranty(db, wsid, {
        days: Number(url.searchParams.get('days') || 30),
        onlyExpired: url.searchParams.get('expired') === '1',
      }));
    }
    // 追溯：优先 ?sn=，兼容 /api/serials/trace/<sn> 路径式
    if ((p === '/api/serials/trace' && method === 'GET') || /^\/api\/serials\/trace\/.+/.test(p) && method === 'GET') {
      if (!(await may('inventory','view'))) return fail('no_permission', 403);
      const sn = url.searchParams.get('sn') || decodeURIComponent(p.replace(/^\/api\/serials\/trace\/?/, ''));
      const r = await traceSerial(db, wsid, sn);
      if (r.error) return fail(r.error, 404);
      return json(r);
    }
    if (p === '/api/serials' && method === 'POST') {
      if (!(await may('inventory','create'))) return fail('no_permission', 403);
      const b = await body(request);
      const r = await registerSerials(db, wsid, {
        productId: pick(b, 'product_id', 'productId'),
        warehouseId: pick(b, 'warehouse_id', 'warehouseId'),
        batchId: pick(b, 'batch_id', 'batchId'),
        warrantyMonths: pick(b, 'warranty_months', 'warrantyMonths'),
        inRef: pick(b, 'in_ref', 'inRef'),
        cost: b.cost, note: b.note, items: b.items, range: b.range,
        snList: b.snList || b.sn_list,
      }, (auth.user && (auth.user.name || auth.user.email)) || '');
      if (r.error) return fail(r.error, 400);
      notify(env, wsid, 'serials');
      return json(r);
    }
    // 状态跃迁：instock→sold/installed/service/scrap、sold→returned/installed/… 等
    if (p === '/api/serials/transit' && method === 'POST') {
      if (!(await may('inventory','update'))) return fail('no_permission', 403);
      const b = await body(request);
      const r = await serialTransit(db, wsid, {
        sn: b.sn, to: b.to, etype: b.etype, ref: b.ref || '',
        partyId: pick(b, 'party_id', 'partyId'), partyKind: pick(b, 'party_kind', 'partyKind'),
        machineId: pick(b, 'machine_id', 'machineId'),
        warehouseId: pick(b, 'warehouse_id', 'warehouseId'), note: b.note || '',
        actor: (auth.user && (auth.user.name || auth.user.email)) || '',
      });
      if (r.error) return fail(r.error, 400);
      notify(env, wsid, 'serials');
      return json(r);
    }
    // 状态字典（前端下拉框与标签渲染共用一份真相，避免两处各写一份漂移）
    if (p === '/api/serials/meta' && method === 'GET') {
      return json({ status: SERIAL_STATUS });
    }

    // ---- 应收应付资金闭环 ----
    // 账龄报表：/api/aging/receive(应收) 或 /api/aging/pay(应付)
    if (p.startsWith('/api/aging/') && method === 'GET') {
      const dir = p.slice('/api/aging/'.length);
      if (dir !== 'receive' && dir !== 'pay') return fail('bad_dir', 400);
      return json(await agingReport(db, wsid, dir));
    }
    // 往来单位余额：/api/party/customer/:id/balance 或 /api/party/supplier/:id/balance
    {
      const m = p.match(/^\/api\/party\/(customer|supplier)\/(\d+)\/balance$/);
      if (m && method === 'GET') {
        const r = await partyBalance(db, wsid, m[1] === 'customer' ? 'customer' : 'supplier', +m[2]);
        if (r.error) return fail(r.error === 'not_found' ? 'not_found' : r.error, 404);
        return json(r);
      }
    }
    // 记收款/付款单
    if (p === '/api/payments' && method === 'POST') {
      if (!(await may('finance','create'))) return fail('no_permission', 403);
      const b = await body(request);
      if (!b.order_id || b.amount === undefined) return fail('order_id 与 amount 必填');
      const r = await createPayment(db, wsid, {
        dir: b.dir, order_kind: b.order_kind, order_id: +b.order_id,
        party_id: b.party_id ? +b.party_id : null, amount: Number(b.amount),
        method: b.method || '', note: b.note || '',
      });
      if (r.error) return json({ error: r.error, due: r.due, msg: r.error === 'over_payment' ? '收款金额超过未结金额' : r.error === 'amount_required' ? '金额必须大于 0' : r.error === 'party_not_found' ? '往来单位不存在' : '单据不存在' }, 400);
      notify(env, wsid, 'payments');
      return json(r);
    }
    // 资金流水列表
    if (p === '/api/payments' && method === 'GET') {
      const dir = url.searchParams.get('dir') || '';
      const pid = url.searchParams.get('party_id') ? +url.searchParams.get('party_id') : 0;
      const oid = url.searchParams.get('order_id') ? +url.searchParams.get('order_id') : 0;
      return json({ rows: await listPayments(db, wsid, { dir, party_id: pid || 0, order_id: oid || 0, limit: +(url.searchParams.get('limit') || 200) }) });
    }
    // 撤销一笔收款/付款单
    {
      const m = p.match(/^\/api\/payments\/(\d+)\/void$/);
      if (m && method === 'POST') {
        if (!(await may('finance','delete'))) return fail('no_permission', 403);
        const r = await voidPayment(db, wsid, +m[1]);
        if (r.error) return fail(r.error === 'already_voided' ? '已作废' : 'not found', 400);
        notify(env, wsid, 'payments');
        return json({ ok: true });
      }
    }

    // ---- 富掌柜在线收款（v3.29）：主扫下单 / 被扫条码 / 查询 / 关单 / 退款 / 撤销 ----
    // 独立子模块，未配置 FPQ_* 环境变量时接口返回 503（前端据 /api/fpq/config 自动隐藏入口）
    {
      const rsp = await handleFpqRoutes({ request, env, db, url, p, method, wsid, uid, may });
      if (rsp) return rsp;
    }

    // ---- 库存盘点（账实核对 / 盘盈盘亏 / 抽盘 / 审批流 / 差异报表）----
    if (p === '/api/stocktakes/report' && method === 'GET') {
      const q = url.searchParams;
      return json(await stockTakeDiffReport(db, wsid, {
        group: q.get('group') || 'warehouse', status: q.get('status') || 'completed',
        from: q.get('from') || undefined, to: q.get('to') || undefined,
      }));
    }
    // 盘点差异报告固化（v3.16b）：过账自动生成的报告历史，可查/可打印
    if (p === '/api/stocktake-reports' && method === 'GET') {
      const q = url.searchParams;
      return json(await listStockTakeReports(db, wsid, {
        page: +(q.get('page') || 1), pageSize: +(q.get('pageSize') || 30),
        takeId: q.get('take_id') || undefined,
      }));
    }
    if (p === '/api/stocktakes' && method === 'GET') {
      const q = url.searchParams;
      return json(await listStockTakes(db, wsid, {
        status: q.get('status') || '', kind: q.get('kind') || '',
        warehouse_id: q.get('warehouse_id') || '', batch_no: q.get('batch_no') || '',
        page: +(q.get('page') || 1), pageSize: +(q.get('pageSize') || 30),
      }));
    }
    if (p === '/api/stocktakes' && method === 'POST') {
      if (!(await may('inventory','create'))) return fail('no_permission', 403);
      if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400);
      const b = await body(request);
      const r = await createStockTake(db, wsid, {
        warehouse_ids: b.warehouse_ids || (b.warehouse_id ? [b.warehouse_id] : []),
        warehouse_id: b.warehouse_id, kind: b.kind || 'full', section: b.section || '',
        scope: b.scope, operator_name: b.operator_name || '', note: b.note || '',
      });
      if (r.error) return fail(r.error === 'warehouse_required' ? '请选择盘点仓库' : (r.error === 'warehouse_not_found' ? '仓库不存在' : (r.error === 'scope_required' ? '抽盘需选择盘点范围' : r.error)), 400);
      notify(env, wsid, 'stocktakes');
      return json({ ids: r.ids, codes: r.codes, itemCount: r.itemCount });
    }
    {
      const m = p.match(/^\/api\/stocktakes\/(\d+)$/);
      if (m && method === 'GET') {
        const t = await getStockTake(db, +m[1], wsid);
        if (!t) return fail('not found', 404);
        t.items = await getStockTakeItems(db, +m[1], wsid);
        // 同组单（多仓盘点）附带其它仓单据便于切换
        if (t.batch_no) t.batch_mates = await listStockTakes(db, wsid, { batch_no: t.batch_no, pageSize: 50 }).then(x => x.rows);
        if (t.status === 'completed') t.report = await getStockTakeReport(db, wsid, +m[1]);
        return json(t);
      }
    }
    {
      const m = p.match(/^\/api\/stocktakes\/(\d+)\/items\/(\d+)$/);
      if (m && method === 'PUT') {
        if (!(await may('inventory','edit'))) return fail('no_permission', 403);
        const b = await body(request);
        const r = await setStockTakeItemCount(db, wsid, +m[2], { counted: b.counted, loss_reason: b.loss_reason, serial_nos: b.serial_nos });
        if (r.error) return fail(r.error === 'locked' ? '盘点单已锁定' : (r.error === 'bad_value' ? '实盘数无效' : (r.error === 'serial_duplicate' ? '序列号重复' : 'not found')), 400);
        notify(env, wsid, 'stocktakes');
        return json({ ok: true });
      }
    }
    {
      // 提交复核（counting → reviewing）
      const m = p.match(/^\/api\/stocktakes\/(\d+)\/submit$/);
      if (m && method === 'POST') {
        if (!(await may('inventory','audit'))) return fail('no_permission', 403);
        const r = await submitStockTakeForReview(db, wsid, +m[1]);
        if (r.error) return fail(r.error === 'already' ? '盘点单已完成' : (r.error === 'cancelled' ? '盘点单已撤销' : (r.error === 'not_counting' ? '当前状态不可提交' : 'not found')), 400);
        notify(env, wsid, 'stocktakes');
        return json(r);
      }
    }
    {
      // 复核驳回（reviewing → counting）
      const m = p.match(/^\/api\/stocktakes\/(\d+)\/reject$/);
      if (m && method === 'POST') {
        if (!(await may('inventory','audit'))) return fail('no_permission', 403);
        const b = await body(request);
        const r = await rejectStockTake(db, wsid, +m[1], b.reason || '');
        if (r.error) return fail(r.error === 'not_reviewing' ? '当前状态不可驳回' : 'not found', 400);
        notify(env, wsid, 'stocktakes');
        return json({ ok: true });
      }
    }
    {
      const m = p.match(/^\/api\/stocktakes\/(\d+)\/complete$/);
      if (m && method === 'POST') {
        if (!(await may('inventory','audit'))) return fail('no_permission', 403);
        if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400);
        const b = await body(request);
        const r = await completeStockTake(db, wsid, +m[1], { reviewer: b.reviewer, loss_note: b.loss_note });
        if (r.error) {
          const stkMsg = {
            serial_qty_mismatch: `选件数量与差额不符（应选 ${r.qty} 件，实际 ${r.got} 件）`,
            serial_duplicate: '序列号重复',
            serial_not_found: `序列号未登记：${r.sn || ''}`,
            serial_wrong_product: `序列号不属于该商品：${r.sn || ''}`,
            serial_not_instock: `该件不在库，无法置盘亏：${r.sn || ''}`,
            serial_not_lost: `该件不是盘亏状态，无法找回：${r.sn || ''}`,
            serial_wrong_warehouse: `该件在别的仓库，请先归位：${r.sn || ''}`,
          }[r.error];
          if (stkMsg) return fail(stkMsg, 400);
          return fail(r.error === 'already' ? '盘点单已完成' : (r.error === 'cancelled' ? '盘点单已撤销' : (r.error === 'not_reviewed' ? '请先提交复核' : 'not found')), 400);
        }
        notify(env, wsid, 'stocktakes');
        return json(r);
      }
    }
    {
      const m = p.match(/^\/api\/stocktakes\/(\d+)\/cancel$/);
      if (m && method === 'POST') {
        if (!(await may('inventory','delete'))) return fail('no_permission', 403);
        const r = await cancelStockTake(db, wsid, +m[1]);
        if (r.error) return fail(r.error === 'completed_cannot_cancel' ? '已完成盘点不可撤销' : (r.error === 'already' ? '已撤销' : 'not found'), 400);
        notify(env, wsid, 'stocktakes');
        return json({ ok: true });
      }
    }

    // ---- HR 员工/部门/岗位（017） ----
    if (p === '/api/hr/summary' && method === 'GET') {
      if (!(await hasPerm(db, wsid, wsGate.role, 'employees', 'view'))) return fail('forbidden', 403);
      return json(await hrSummary(db, wsid));
    }
    if (p === '/api/hr/departments' && method === 'GET') {
      if (!(await hasPerm(db, wsid, wsGate.role, 'employees', 'view'))) return fail('forbidden', 403);
      const tree = url.searchParams.get('tree') === '1';
      return json({ rows: tree ? await listDepartmentsTree(db, wsid) : await listDepartments(db, wsid) });
    }
    if (p === '/api/hr/departments' && method === 'POST') {
      if (!(await hasPerm(db, wsid, wsGate.role, 'employees', 'create'))) return fail('forbidden', 403);
      const b = await body(request);
      const r = await createDepartment(db, wsid, b); if (r.error) return fail(r.error === 'name_required' ? '部门名必填' : r.error === 'bad_parent' ? '上级部门不存在' : 'error', 400);
      return json(r);
    }
    {
      const m = p.match(/^\/api\/hr\/departments\/(\d+)$/);
      if (m) {
        const id = +m[1];
        if (method === 'PUT') { if (!(await hasPerm(db, wsid, wsGate.role, 'employees', 'edit'))) return fail('forbidden', 403); const b = await body(request); const r = await updateDepartment(db, wsid, id, b); if (r.error) return fail('error', 400); return json({ ok: true }); }
        if (method === 'DELETE') { if (!(await hasPerm(db, wsid, wsGate.role, 'employees', 'delete'))) return fail('forbidden', 403); const r = await deleteDepartment(db, wsid, id); if (r.error) return fail(r.error === 'has_children' ? '请先删除下级部门' : r.error === 'has_employees' ? '该部门下仍有员工，请先调整' : 'error', 400); return json({ ok: true }); }
      }
    }
    if (p === '/api/hr/positions' && method === 'GET') {
      if (!(await hasPerm(db, wsid, wsGate.role, 'employees', 'view'))) return fail('forbidden', 403);
      return json({ rows: await listPositions(db, wsid) });
    }
    if (p === '/api/hr/positions' && method === 'POST') {
      if (!(await hasPerm(db, wsid, wsGate.role, 'employees', 'create'))) return fail('forbidden', 403);
      const b = await body(request); const r = await createPosition(db, wsid, b); if (r.error) return fail(r.error === 'name_required' ? '岗位名必填' : 'error', 400); return json(r);
    }
    {
      const m = p.match(/^\/api\/hr\/positions\/(\d+)$/);
      if (m && method === 'DELETE') {
        if (!(await hasPerm(db, wsid, wsGate.role, 'employees', 'delete'))) return fail('forbidden', 403);
        const r = await deletePosition(db, wsid, +m[1]); if (r.error) return fail(r.error === 'has_employees' ? '该岗位仍有员工引用' : 'error', 400); return json({ ok: true });
      }
    }
    if (p === '/api/hr/employees' && method === 'GET') {
      if (!(await hasPerm(db, wsid, wsGate.role, 'employees', 'view'))) return fail('forbidden', 403);
      const q = url.searchParams;
      return json(await listEmployees(db, wsid, {
        dept: q.get('dept') || undefined, pos: q.get('pos') || undefined,
        status: q.get('status') || undefined, keyword: q.get('keyword') || undefined,
        page: +q.get('page') || 1, pageSize: +q.get('pageSize') || 30,
      }));
    }
    if (p === '/api/hr/employees' && method === 'POST') {
      if (!(await hasPerm(db, wsid, wsGate.role, 'employees', 'create'))) return fail('forbidden', 403);
      const b = await body(request);
      const r = await createEmployee(db, wsid, b);
      if (r.error) return fail(r.error === 'name_required' ? '姓名必填' : r.error === 'user_bound' ? '该账号已绑定其它员工档案' : r.error === 'bad_user' ? '关联账号不存在' : 'error', 400);
      return json(r);
    }
    {
      const m = p.match(/^\/api\/hr\/employees\/(\d+)$/);
      if (m) {
        const id = +m[1];
        if (method === 'GET') { if (!(await hasPerm(db, wsid, wsGate.role, 'employees', 'view'))) return fail('forbidden', 403); return json({ row: await getEmployee(db, wsid, id) }); }
        if (method === 'PUT') { if (!(await hasPerm(db, wsid, wsGate.role, 'employees', 'edit'))) return fail('forbidden', 403); const b = await body(request); const r = await updateEmployee(db, wsid, id, b); if (r.error) return fail('error', 400); return json({ ok: true }); }
        if (method === 'DELETE') { if (!(await hasPerm(db, wsid, wsGate.role, 'employees', 'delete'))) return fail('forbidden', 403); const r = await deleteEmployee(db, wsid, id); return json({ ok: true }); }
      }
    }
    if (p === '/api/hr/available-users' && method === 'GET') {
      if (!(await hasPerm(db, wsid, wsGate.role, 'employees', 'view'))) return fail('forbidden', 403);
      return json({ rows: await availableMemberUsers(db, wsid, { keyword: url.searchParams.get('keyword') || '' }) });
    }

    // ---- 039 经营目标拆解 / 驾驶舱 / 销售预测 ----
    if (p === '/api/goals/split' && method === 'GET') {
      const ym = url.searchParams.get('ym') || '';
      if (!ym) return fail('缺少目标月份');
      return json(await getGoalSplit(db, wsid, ym));
    }
    if (p === '/api/goals/split/suggest' && method === 'GET') {
      const ym = url.searchParams.get('ym') || '';
      if (!ym) return fail('缺少目标月份');
      const weeks = await suggestGoalWeeks(db, wsid, ym);
      const goal = await db.prepare(`SELECT sale_goal FROM monthly_goals WHERE owner=? AND ym=?`).bind(wsid, ym).first();
      const goalAmount = goal ? Number(goal.sale_goal || 0) : 0;
      return json({ weeks: weeks.map((w, i) => ({ ...w, week_no: i + 1, amount: goalAmount > 0 ? +(goalAmount * w.weight / 100).toFixed(2) : 0 })) });
    }
    if (p === '/api/goals/split/weeks' && method === 'POST') {
      if (!(await may('goals', 'edit'))) return fail('no_permission', 403);
      const b = await body(request);
      if (!b || !b.ym) return fail('缺少目标月份');
      const r = await saveGoalWeeks(db, wsid, b.ym, b.rows || []);
      if (r.error) return fail(r.error, 400);
      return json(r);
    }
    if (p === '/api/goals/split/assign' && method === 'POST') {
      if (!(await may('goals', 'edit'))) return fail('no_permission', 403);
      const b = await body(request);
      if (!b || !b.ym) return fail('缺少目标月份');
      const r = await saveGoalAssignments(db, wsid, b.ym, b.rows || []);
      if (r.error) return fail(r.error, 400);
      return json(r);
    }
    if (p === '/api/goals/staff-progress' && method === 'GET') {
      const ym = url.searchParams.get('ym') || '';
      return json({ rows: await goalStaffProgress(db, wsid, ym) });
    }
    if (p === '/api/reports/warehouse-value' && method === 'GET') {
      return json({ rows: await reportWarehouseValue(db, wsid) });
    }
    if (p === '/api/ai/sales-forecast' && method === 'GET') {
      const months = Math.max(12, Number(url.searchParams.get('months') || 12));
      const data = await forecastRule(db, wsid, months);
      const insight = await genForecastInsight(data, env.AI, env.AI_MODEL, env.AI_FALLBACK, env);
      return json({ ...data, insight });
    }

    // ---- AI ----
    if (p === '/api/ai/ask' && method === 'POST') {
      const b = await body(request); if (!b.question) return fail('问题必填');
      const r = await aiAnswer(db, wsid, b.question, env.AI, env.AI_MODEL, env.AI_FALLBACK, env);
      return json(r);
    }
    if (p === '/api/ai/forecast' && method === 'GET') {
      const r = await aiForecast(db, wsid, env.AI, env.AI_MODEL, env.AI_FALLBACK, env);
      return json(r);
    }
    // 智能补货建议（按仓库）：只读建议清单，供前端勾选后一键生成采购单草稿
    if (p === '/api/ai/reorder' && method === 'GET') {
      const whId = +(url.searchParams.get('warehouse_id') || 0);
      if (!whId) return fail('请选择仓库');
      const rows = await reportReorderSuggestions(db, wsid, whId);
      return json({ rows, ts: Date.now() });
    }
    // 智能补货建议（全部仓库汇总）：按仓库分组返回，供前端跨仓一键生成多张草稿
    if (p === '/api/ai/reorder/all' && method === 'GET') {
      const rows = await reportReorderSuggestionsAll(db, wsid);
      return json({ rows, ts: Date.now() });
    }
    // v3.42 一句话开单：自然语言 → 草稿预览（只解析匹配，不落库）
    if (p === '/api/ai/order-draft' && method === 'POST') {
      const b = await body(request);
      const text = String(b.text || '').trim();
      if (!text) return fail('请输入开单内容');
      if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400);
      const r = await draftFromText(db, wsid, text, b.type || '', env.AI, env.AI_MODEL, env.AI_FALLBACK);
      if (r.error) return fail(r.error, 400);
      return json(r);
    }
    // v3.42 一句话开单：确认草稿 → 落库（复用 createSale / createPurchase，生成 draft 单）
    if (p === '/api/ai/order-draft/commit' && method === 'POST') {
      const b = await body(request);
      const kind = b.type === 'purchase' ? 'purchase' : 'sale';
      if (!(await may(kind, 'create'))) return fail('no_permission', 403);
      if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400);
      const r = await commitAiOrder(db, wsid, { ...b, type: kind, created_by: uid });
      if (r.error) return fail(r.error, 400);
      notify(env, wsid, kind === 'purchase' ? 'purchases' : 'sales');
      return json(r);
    }
    // v3.43 一句话开单：就地建档（识别不到不必跳去商品页），顺手把口述原名记成别名
    if (p === '/api/ai/order-draft/quick-create' && method === 'POST') {
      const b = await body(request);
      const isParty = b.scope === 'customer' || b.scope === 'supplier';
      if (!(await may(isParty ? 'parties' : 'products', 'create'))) return fail('no_permission', 403);
      if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400);
      const r = await quickCreateEntity(db, wsid, b);
      if (r.error) return fail(r.error, 400);
      notify(env, wsid, isParty ? (b.scope === 'customer' ? 'customers' : 'suppliers') : 'products');
      return json(r);
    }
    // v3.43 别名自学习：把口述名绑到已有档案（手动挑完候选后顺手记住，下次直接命中）
    if (p === '/api/ai/aliases' && method === 'POST') {
      const b = await body(request);
      const isParty = b.scope === 'customer' || b.scope === 'supplier';
      if (!(await may(isParty ? 'parties' : 'products', 'create'))) return fail('no_permission', 403);
      if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400);
      const r = await learnAlias(db, wsid, b.scope, b.ref_id, b.alias, b.raw || '');
      return wr(r);
    }
    // v3.43 别名台账：列出（可按 scope 过滤）/ 忘记
    if (p === '/api/ai/aliases' && method === 'GET') {
      const rows = await loadAliases(db, wsid, url.searchParams.get('scope') || '');
      return json({ items: rows });
    }
    if (p === '/api/ai/aliases/forget' && method === 'POST') {
      const b = await body(request);
      const isParty = b.scope === 'customer' || b.scope === 'supplier';
      if (!(await may(isParty ? 'parties' : 'products', 'create'))) return fail('no_permission', 403);
      if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400);
      return wr(await clearAlias(db, wsid, b.scope, b.ref_id, b.alias || ''));
    }
    if (p === '/api/logs/stock' && method === 'GET') {
      const r = await listStockLogs(db, wsid, {
        product_id: url.searchParams.get('product_id') || 0,
        warehouse_id: url.searchParams.get('warehouse_id') || 0,
        type: url.searchParams.get('type') || '',
        days: url.searchParams.get('days') || 90,
        page: url.searchParams.get('page') || 1,
        pageSize: url.searchParams.get('pageSize') || 100
      });
      return json(r);
    }
    if (p === '/api/reports/cash' && method === 'GET') {
      const r = await reportCashFlow(db, wsid, url.searchParams.get('days') || 30);
      return json(r);
    }

    // ---- 批次与保质期（v3.0）----
    if (p === '/api/batches' && method === 'GET') {
      return json(await listBatches(db, wsid, {
        productId: url.searchParams.get('product_id') || null,
        warehouseId: url.searchParams.get('warehouse_id') || null,
        q: url.searchParams.get('q') || '',
        status: url.searchParams.get('status') || '',
        onlyPositive: url.searchParams.get('only_positive') === '1',
        page: +(url.searchParams.get('page') || 1),
        pageSize: Math.min(+(url.searchParams.get('page_size') || 50), 500),
      }));
    }
    if (p === '/api/batches/expiring' && method === 'GET') {
      return json(await batchExpiring(db, wsid, {
        days: Math.min(Math.max(+(url.searchParams.get('days') || 30), 1), 3650),
        limit: Math.min(+(url.searchParams.get('limit') || 200), 500),
      }));
    }
    if (p === '/api/batches/init' && method === 'POST') {
      const b = await body(request);
      const r = await initBatchesFromStock(db, wsid, { productId: b.product_id ? Number(b.product_id) : null });
      return json(r);
    }
    if (p === '/api/batches/trace' && method === 'GET') {
      const rt = String(url.searchParams.get('ref_type') || '');
      const rid = Number(url.searchParams.get('ref_id') || 0);
      if (!rt || !rid) return fail('ref_type and ref_id required');
      return json({ rows: await traceBatches(db, wsid, rt, rid) });
    }
    // 库存健康度：库龄分桶 / 呆滞资金 / 周转天数
    if (p === '/api/reports/inventory-health' && method === 'GET') {
      return json(await reportInventoryHealth(db, wsid, {
        slowDays: url.searchParams.get('slow_days') || 90,
        windowDays: url.searchParams.get('window_days') || 90,
        top: url.searchParams.get('top') || 10,
      }));
    }
    // 经营驾驶舱聚合（v3.23）：一次返回全部决策数据
    if (p === '/api/reports/cockpit' && method === 'GET') return json(await reportCockpit(db, wsid));
    // 待办中心（v3.27）：网页端工作台 + 安卓端「待办」页共用同一口径
    if (p === '/api/reports/todos' && method === 'GET') return json(await reportTodos(db, wsid));

    // ================= 单据审批流（v3.76 / 037）=================
    if (p === '/api/approvals' && method === 'GET') {
      return json(await listApprovalFlows(db, wsid, {
        status: String(url.searchParams.get('status') || ''),
        page: Number(url.searchParams.get('page') || 1),
        pageSize: Number(url.searchParams.get('pageSize') || 30),
      }));
    }
    if (p === '/api/approvals/submit' && method === 'POST') {
      if (!(await may('sale', 'create'))) return fail('no_permission', 403);
      // v3.77（038）审批总开关：系统参数关闭时直接拒绝
      const sp = await getSysParams(db, wsid);
      if (!sp.approval_enabled) return fail('approval_disabled', 403, '审批总开关已关闭');
      const b = await body(request);
      return wr(await submitApproval(db, wsid, { ...b, operator_id: wsid, operator_name: (url.searchParams.get('op') || '') }));
    }
    if (p === '/api/approvals/review' && method === 'POST') {
      // v3.76 审批权限：管理员/店长（owner / admin / editor）可审，普通成员不可审
      if (wsGate.role !== 'owner' && wsGate.role !== 'admin' && wsGate.role !== 'editor') return fail('no_permission', 403);
      const b = await body(request);
      return wr(await reviewApproval(db, wsid, Number(b.id || 0), { approve: !!b.approve, note: b.note || '', operator_id: wsid, operator_name: b.operator_name || '' }));
    }
    if (p === '/api/approvals/logs' && method === 'GET') {
      return json({ rows: await listApprovalLogs(db, wsid, { ref_type: String(url.searchParams.get('ref_type') || ''), ref_id: Number(url.searchParams.get('ref_id') || 0) }) });
    }
    if (p === '/api/approvals/flow' && method === 'GET') {
      const f = await getApprovalFlow(db, wsid, String(url.searchParams.get('ref_type') || ''), Number(url.searchParams.get('ref_id') || 0));
      return json(f || null);
    }
    if (p === '/api/approvals/count' && method === 'GET') return json({ n: await countPendingApprovals(db, wsid) });

    // ================= 消息中心（v3.76 / 037）=================
    if (p === '/api/messages' && method === 'GET') {
      return json(await listMessages(db, wsid, {
        page: Number(url.searchParams.get('page') || 1),
        pageSize: Number(url.searchParams.get('pageSize') || 30),
        unread_only: url.searchParams.get('unread_only') === '1',
      }));
    }
    if (p === '/api/messages/read-all' && method === 'POST') return json(await markAllMessagesRead(db, wsid));
    if (p === '/api/messages/read' && method === 'POST') {
      const b = await body(request);
      return json(await markMessageRead(db, wsid, Number(b.id || 0)));
    }
    if (p === '/api/messages/unread' && method === 'GET') return json({ n: await unreadMessageCount(db, wsid) });

    // ================= 常用单据模板（v3.76 / 037）=================
    if (p === '/api/doc-templates' && method === 'GET') return json({ rows: await listDocTemplates(db, wsid, { ref_type: String(url.searchParams.get('ref_type') || '') }) });
    if (p === '/api/doc-templates' && method === 'POST') {
      const b = await body(request);
      return wr(await saveDocTemplate(db, wsid, b));
    }
    if (p === '/api/doc-templates/delete' && method === 'POST') {
      const b = await body(request);
      const r = await deleteDocTemplate(db, wsid, Number(b.id || 0));
      if (r && r.error) return fail(r.error, 400);
      return json(r);
    }

    // ================= 草稿箱（v3.76 / 037）=================
    if (p === '/api/drafts' && method === 'GET') return json({ rows: await listDrafts(db, wsid) });
    if (p === '/api/drafts/delete' && method === 'POST') {
      const b = await body(request);
      const r = await deleteDraft(db, wsid, { ref_type: b.ref_type || '', ref_id: Number(b.ref_id || 0) });
      if (r && r.error) return fail(r.error, 400);   // v3.82：失败回 200 会让前端「假绿」
      return json(r);
    }

    // ================= 客户关怀计划（v3.76 / 037）=================
    if (p === '/api/care/todos' && method === 'GET') {
      return json(await careTodoList(db, wsid, { sleep_days: Number(url.searchParams.get('sleep_days') || 60), upcoming_days: Number(url.searchParams.get('upcoming_days') || 7) }));
    }
    if (p === '/api/care/records' && method === 'GET') {
      const cid = Number(url.searchParams.get('customer_id') || 0);
      if (!cid) return fail('customer_id required');
      return json({ rows: await listCareRecords(db, wsid, cid) });
    }
    if (p === '/api/care/records' && method === 'POST') {
      const b = await body(request);
      return wr(await saveCareRecord(db, wsid, { ...b, operator_id: wsid }));
    }

    // ================= 数据回收站（v3.76 / 037）=================
    if (p === '/api/recycle' && method === 'GET') {
      return json({ rows: await recycleList(db, wsid, { type: String(url.searchParams.get('type') || '') }) });
    }
    if (p === '/api/recycle/restore' && method === 'POST') {
      const b = await body(request);
      const r = await restoreDeleted(db, wsid, { type: b.type || '', id: Number(b.id || 0) });
      if (r && r.error) return fail(r.error, 400);
      return json(r);
    }
    if (p === '/api/recycle/purge' && method === 'POST') {
      const b = await body(request);
      const r = await purgeDeleted(db, wsid, { type: b.type || '', id: Number(b.id || 0) });
      if (r && r.error) return fail(r.error, 400);
      return json(r);
    }

    // 网点聚合报表（v3.5）：全部网点汇总卡片
    if (p === '/api/reports/warehouses' && method === 'GET') {
      return json(await warehouseReportList(db, wsid));
    }
    // 网点聚合报表：单网点下钻（趋势/低库存/调拨/近销）
    if (p === '/api/reports/warehouse' && method === 'GET') {
      const wh = Number(url.searchParams.get('wh') || 0);
      if (!wh) return fail('wh required');
      const d = await warehouseReportDetail(db, wsid, wh);
      if (!d) return fail('warehouse_not_found', 404);
      return json(d);
    }

    // ================= 会计凭证与总账（v3.25）=================
    // 科目表
    if (p === '/api/accounts' && method === 'GET') {
      await seedAccounts(db, wsid); // 幂等：确保默认科目已初始化
      const rows = await listAccounts(db, wsid, {
        category: url.searchParams.get('category') || null,
        includeDisabled: url.searchParams.get('all') === '1',
      });
      return json({ rows });
    }
    if (p === '/api/accounts' && method === 'POST') {
      if (!(await may('products', 'create'))) return fail('no_permission', 403);
      if (!wsOpened) return fail('workspace_not_opened', 403);
      const r = await createAccount(db, wsid, await body(request));
      if (r.error) return fail(r.error, r.error === 'code_exists' ? 409 : 400);
      notify(env, wsid, 'accounts');
      return json(r);
    }
    if (p.startsWith('/api/accounts/') && method === 'PUT') {
      if (!(await may('products', 'edit'))) return fail('no_permission', 403);
      if (!wsOpened) return fail('workspace_not_opened', 403);
      const id = Number(p.slice('/api/accounts/'.length));
      const r = await updateAccount(db, wsid, id, await body(request));
      if (r.error) return fail(r.error, r.error === 'not_found' ? 404 : 400);
      notify(env, wsid, 'accounts');
      return json(r);
    }
    // 凭证列表 / 新建
    if (p === '/api/vouchers' && method === 'GET') {
      const r = await listVouchers(db, wsid, {
        period: url.searchParams.get('period') || null,
        status: url.searchParams.get('status') || null,
        from: url.searchParams.get('from') || null,
        to: url.searchParams.get('to') || null,
        q: url.searchParams.get('q') || null,
        limit: url.searchParams.get('limit') || 100,
      });
      return json(r);
    }
    if (p === '/api/vouchers' && method === 'POST') {
      if (!(await may('purchase', 'create'))) return fail('no_permission', 403);
      if (!wsOpened) return fail('workspace_not_opened', 403);
      const me = auth.user;
      const r = await createVoucher(db, wsid, await body(request), me);
      if (r.error) return fail(r.error, 400, r);
      notify(env, wsid, 'vouchers');
      return json(r);
    }
    // 单据自动生凭证（必须在 /api/vouchers/:id 通配之前，否则 'auto' 会被当成 id）
    if (p === '/api/vouchers/auto' && method === 'POST') {
      if (!(await may('purchase', 'create'))) return fail('no_permission', 403);
      if (!wsOpened) return fail('workspace_not_opened', 403);
      const b = await body(request);
      const me = auth.user;
      const r = await autoVoucherFromOrder(db, wsid, b.type, b.ref_id, me);
      if (r.error) return fail(r.error, 400, r);
      notify(env, wsid, 'vouchers');
      return json(r);
    }
    // 期末结转损益 → 本年利润（生成草稿凭证，同期幂等）
    if (p === '/api/vouchers/closing' && method === 'POST') {
      if (!(await may('purchase', 'create'))) return fail('no_permission', 403);
      if (!wsOpened) return fail('workspace_not_opened', 403);
      const b = await body(request);
      const me = auth.user;
      const r = await closingVoucher(db, wsid, b.period, me);
      if (r.error) return fail(r.error, 400, r);
      notify(env, wsid, 'vouchers');
      return json(r);
    }
    // 凭证详情 / 修改 / 删除
    if (p.startsWith('/api/vouchers/') && p.endsWith('/post') && method === 'POST') {
      if (!(await may('purchase', 'audit'))) return fail('no_permission', 403);
      if (!wsOpened) return fail('workspace_not_opened', 403);
      const id = Number(p.slice('/api/vouchers/'.length, -'/post'.length));
      const me = auth.user;
      const r = await postVoucher(db, wsid, id, me);
      if (r.error) return fail(r.error, 400, r);
      notify(env, wsid, 'vouchers');
      return json(r);
    }
    if (p.startsWith('/api/vouchers/') && p.endsWith('/void') && method === 'POST') {
      if (!(await may('purchase', 'audit'))) return fail('no_permission', 403);
      if (!wsOpened) return fail('workspace_not_opened', 403);
      const id = Number(p.slice('/api/vouchers/'.length, -'/void'.length));
      const b = await body(request);
      const me = auth.user;
      const r = await voidVoucher(db, wsid, id, b.reason || '', me);
      if (r.error) return fail(r.error, 400, r);
      notify(env, wsid, 'vouchers');
      return json(r);
    }
    if (p.startsWith('/api/vouchers/') && method === 'GET') {
      const id = Number(p.slice('/api/vouchers/'.length));
      const v = await getVoucher(db, wsid, id);
      if (!v) return fail('not_found', 404);
      return json(v);
    }
    if (p.startsWith('/api/vouchers/') && method === 'PUT') {
      if (!(await may('purchase', 'edit'))) return fail('no_permission', 403);
      if (!wsOpened) return fail('workspace_not_opened', 403);
      const id = Number(p.slice('/api/vouchers/'.length));
      const me = auth.user;
      const r = await updateVoucher(db, wsid, id, await body(request), me);
      if (r.error) return fail(r.error, 400, r);
      notify(env, wsid, 'vouchers');
      return json(r);
    }
    if (p.startsWith('/api/vouchers/') && method === 'DELETE') {
      if (!(await may('purchase', 'delete'))) return fail('no_permission', 403);
      if (!wsOpened) return fail('workspace_not_opened', 403);
      const id = Number(p.slice('/api/vouchers/'.length));
      const r = await deleteVoucher(db, wsid, id);
      if (r.error) return fail(r.error, 400, r);
      notify(env, wsid, 'vouchers');
      return json(r);
    }
    // 会计报表
    if (p === '/api/reports/trial-balance' && method === 'GET') {
      return json(await reportTrialBalance(db, wsid, { period: url.searchParams.get('period') || null }));
    }
    if (p === '/api/reports/account-balance' && method === 'GET') {
      return json(await reportAccountBalance(db, wsid, { period: url.searchParams.get('period') || null }));
    }
    if (p === '/api/reports/ledger' && method === 'GET') {
      const accId = Number(url.searchParams.get('account_id') || 0);
      if (!accId) return fail('account_id required');
      const r = await reportLedger(db, wsid, accId, {
        from: url.searchParams.get('from') || null,
        to: url.searchParams.get('to') || null,
      });
      if (r.error) return fail(r.error, 404);
      return json(r);
    }
    if (p === '/api/reports/balance-sheet' && method === 'GET') {
      return json(await reportBalanceSheet(db, wsid, { period: url.searchParams.get('period') || null }));
    }

    // ---- 工程机械行业（v3.0）：机型 / 配件适配 / 整机 / 售后工单 ----
    // 机型字典
    if (p === '/api/machine-models' && method === 'GET') return json({ rows: await listMachineModels(db, wsid, { q: url.searchParams.get('q') || '' }) });
    if (p === '/api/machine-models' && method === 'POST') {
      if (!(await may('models','create'))) return fail('no_permission', 403);
      const b = await body(request);
      const r = await createMachineModel(db, wsid, b);
      if (r.error) return fail(r.error === 'dup' ? '机型已存在' : r.error, 400);
      notify(env, wsid, 'machine_models'); return json(r);
    }
    {
      const m = p.match(/^\/api\/machine-models\/(\d+)$/);
      if (m) {
        if (method === 'PUT') {
          if (!(await may('models','edit'))) return fail('no_permission', 403);
          const b = await body(request);
          const r = await updateMachineModel(db, wsid, +m[1], b);
          if (r.error) return fail(r.error === 'dup' ? '机型已存在' : r.error, 400);
          notify(env, wsid, 'machine_models'); return json({ ok: true });
        }
        if (method === 'DELETE') {
          if (!(await may('models','delete'))) return fail('no_permission', 403);
          const r = await deleteMachineModel(db, wsid, +m[1]);
          if (r.error) return fail(r.error === 'has_machine' ? '该机型下已有整机档案，无法删除' : (r.error === 'has_fit' ? '该机型已挂配件适配，请先解除' : r.error), 400);
          notify(env, wsid, 'machine_models'); return json({ ok: true });
        }
      }
    }
    // 配件-机型 适配
    if (p === '/api/products/fits' && method === 'GET') {
      const pid = Number(url.searchParams.get('product_id') || 0);
      if (!pid) return fail('product_id required');
      return json({ rows: await getProductModelFits(db, wsid, pid) });
    }
    if (p === '/api/products/fits' && method === 'POST') {
      if (!(await may('products','edit'))) return fail('no_permission', 403);
      const b = await body(request);
      const r = await setProductModelFits(db, wsid, Number(b.product_id), b.fits || []);
      if (r.error) return fail(r.error, 400);
      notify(env, wsid, 'products'); return json({ ok: true });
    }
    // 某机型可用配件（维修开单选件 / 选型）
    if (p === '/api/parts/fit-model' && method === 'GET') {
      const mid = Number(url.searchParams.get('model_id') || 0);
      if (!mid) return fail('model_id required');
      return json({ rows: await partsFitModel(db, wsid, mid) });
    }
    // 按机型批量覆盖适配配件集 POST {model_id, fits:[{product_id,std_qty}]}
    if (p === '/api/models/fits' && method === 'POST') {
      if (!(await may('models','edit'))) return fail('no_permission', 403);
      const b = await body(request);
      const r = await setModelFits(db, wsid, Number(b.model_id), b.fits || []);
      if (r.error) return fail(r.error, 400);
      notify(env, wsid, 'products'); return json({ ok: true });
    }
    // ---- OE 互换件（v3.4）：配件可互换替代 ----
    // 查某商品的互换件列表 GET /api/products/interchangeables?product_id=X
    if (p === '/api/products/interchangeables' && method === 'GET') {
      const pid = Number(url.searchParams.get('product_id') || 0);
      if (!pid) return fail('product_id required');
      const d = await listInterchangeables(db, wsid, pid);
      if (!d) return fail('product_not_found', 404);
      return json(d);
    }
    // 建立互换 POST {product_id, alt_product_id, note}
    if (p === '/api/products/interchangeables' && method === 'POST') {
      if (!(await may('products','edit'))) return fail('no_permission', 403);
      const b = await body(request);
      const r = await addInterchangeable(db, wsid, Number(b.product_id), Number(b.alt_product_id), b.note || '');
      if (r.error) return fail({ self: '不能与自身建立互换', dup: '二者已是互换件', product_not_found: '商品不存在', bad_id: '参数错误' }[r.error] || r.error, 400);
      notify(env, wsid, 'products'); return json({ ok: true });
    }
    // 解除互换 DELETE /api/products/interchangeables?product_id=X&alt_product_id=Y
    if (p === '/api/products/interchangeables' && method === 'DELETE') {
      if (!(await may('products','edit'))) return fail('no_permission', 403);
      const a = Number(url.searchParams.get('product_id') || 0);
      const b = Number(url.searchParams.get('alt_product_id') || 0);
      if (!a || !b) return fail('product_id & alt_product_id required');
      await removeInterchangeable(db, wsid, a, b);
      notify(env, wsid, 'products'); return json({ ok: true });
    }
    // 完整互换组（含自身） GET /api/products/interchange-group?product_id=X
    if (p === '/api/products/interchange-group' && method === 'GET') {
      const pid = Number(url.searchParams.get('product_id') || 0);
      if (!pid) return fail('product_id required');
      return json({ rows: await listInterchangeableGroup(db, wsid, pid) });
    }
    // 候选替代件推荐 GET /api/products/interchange-candidates?product_id=X&q=
    if (p === '/api/products/interchange-candidates' && method === 'GET') {
      const pid = Number(url.searchParams.get('product_id') || 0);
      if (!pid) return fail('product_id required');
      return json({ rows: await interchangeCandidates(db, wsid, pid, { q: url.searchParams.get('q') || '', limit: Number(url.searchParams.get('limit') || 30) }) });
    }
    // 整机档案
    if (p === '/api/machines' && method === 'GET') return json(await listMachines(db, wsid, {
      q: url.searchParams.get('q') || '', status: url.searchParams.get('status') || '',
      modelId: url.searchParams.get('model_id') || '', warehouseId: url.searchParams.get('warehouse_id') || '',
      page: Number(url.searchParams.get('page') || 1),
    }));
    if (p === '/api/machines' && method === 'POST') {
      if (!(await may('machines','create'))) return fail('no_permission', 403);
      const b = await body(request);
      const r = await createMachine(db, wsid, b);
      if (r.error) return fail(r.error === 'dup' ? '该机号已存在' : svcErrMsg(r), 400);
      notify(env, wsid, 'machines'); return json(r);
    }
    {
      const m = p.match(/^\/api\/machines\/(\d+)$/);
      if (m) {
        if (method === 'PUT') {
          if (!(await may('machines','edit'))) return fail('no_permission', 403);
          const b = await body(request);
          const r = await updateMachine(db, wsid, +m[1], b);
          if (r.error) return fail(r.error === 'dup' ? '该机号已存在' : svcErrMsg(r), 400);
          notify(env, wsid, 'machines'); return json({ ok: true });
        }
        if (method === 'DELETE') {
          if (!(await may('machines','delete'))) return fail('no_permission', 403);
          const r = await deleteMachine(db, wsid, +m[1]);
          if (r.error) return fail(r.error === 'has_service' ? '该整机已有维修工单，无法删除' : r.error, 400);
          notify(env, wsid, 'machines'); return json({ ok: true });
        }
      }
    }
    // 整机服务历史
    if (p === '/api/machines/history' && method === 'GET') {
      const mid = Number(url.searchParams.get('machine_id') || 0);
      if (!mid) return fail('machine_id required');
      return json({ rows: await machineServiceHistory(db, wsid, mid) });
    }
    // 售后工单
    if (p === '/api/service-orders' && method === 'GET') return json(await listServiceOrders(db, wsid, {
      status: url.searchParams.get('status') || '', q: url.searchParams.get('q') || '', page: Number(url.searchParams.get('page') || 1),
    }));
    if (p === '/api/service-orders' && method === 'POST') {
      if (!(await may('service','create'))) return fail('no_permission', 403);
      const b = await body(request);
      const r = await createServiceOrder(db, wsid, b, b.items || []);
      if (r.error) return fail(r.error, 400);
      notify(env, wsid, 'service_orders'); return json(r);
    }
    {
      // 工单主记录 GET/PUT
      const m = p.match(/^\/api\/service-orders\/(\d+)$/);
      if (m) {
        const oid = +m[1];
        if (method === 'GET') {
          const so = await getServiceOrder(db, oid, wsid);
          if (!so) return fail('not_found', 404);
          return json(so);
        }
        if (method === 'PUT') {
          if (!(await may('service','edit'))) return fail('no_permission', 403);
          const b = await body(request);
          const r = await updateServiceOrder(db, wsid, oid, b, b.items);
          if (r.error) return fail(r.error === 'locked_items' ? '已领料出库，明细不可再改' : r.error, 400);
          notify(env, wsid, 'service_orders'); return json({ ok: true });
        }
      }
    }
    // 工单状态流转 / 领料后续动作 / 退库 / 转销 / 提成 / 完工
    { const m = p.match(/^\/api\/service-orders\/(\d+)\/confirm$/);
      if (m && method === 'POST') { if (!(await may('service','audit'))) return fail('no_permission', 403);
        const r = await confirmServiceOrder(db, wsid, +m[1]); if (r.error) return fail(svcErrMsg(r), 400);
        notify(env, wsid, 'service_orders'); notify(env, wsid, 'inventory'); return json({ ok: true }); } }
    { const m = p.match(/^\/api\/service-orders\/(\d+)\/cancel$/);
      if (m && method === 'POST') { if (!(await may('service','delete'))) return fail('no_permission', 403);
        const r = await cancelServiceOrder(db, wsid, +m[1]); if (r.error) return fail(svcErrMsg(r), 400);
        notify(env, wsid, 'service_orders'); notify(env, wsid, 'inventory'); return json({ ok: true }); } }
    { const m = p.match(/^\/api\/service-orders\/(\d+)\/items\/return$/);
      if (m && method === 'POST') { if (!(await may('service','audit'))) return fail('no_permission', 403);
        const b = await body(request);
        const r = await serviceReturnItem(db, wsid, +m[1], +b.item_id, Number(b.qty), (b.operator||'').trim());
        if (r.error) return fail(svcErrMsg(r), 400);
        notify(env, wsid, 'service_orders'); notify(env, wsid, 'inventory'); return json(r); } }
    { const m = p.match(/^\/api\/service-orders\/(\d+)\/transfer-sale$/);
      if (m && method === 'POST') { if (!(await may('service','audit'))) return fail('no_permission', 403);
        const b = await body(request);
        const r = await serviceTransferToSale(db, wsid, +m[1], b.lines || [], b.sale || {}, (b.operator||'').trim());
        if (r.error) return fail(svcErrMsg(r), 400);
        notify(env, wsid, 'service_orders'); notify(env, wsid, 'inventory'); notify(env, wsid, 'sales_orders'); return json(r); } }
    { const m = p.match(/^\/api\/service-orders\/(\d+)\/commission$/);
      if (m && method === 'POST') { if (!(await may('service','audit'))) return fail('no_permission', 403);
        const b = await body(request);
        const rate = b && (b.labor_rate !== undefined || b.parts_rate !== undefined)
          ? { labor_rate: b.labor_rate, parts_rate: b.parts_rate } : undefined;
        const r = await calcServiceCommission(db, wsid, +m[1], { commit: true, rate });
        if (r.error) return fail(svcErrMsg(r), 400);
        notify(env, wsid, 'service_orders'); return json(r); } }
    { const m = p.match(/^\/api\/service-orders\/(\d+)\/finish$/);
      if (m && method === 'POST') { if (!(await may('service','audit'))) return fail('no_permission', 403);
        const r = await finishServiceOrder(db, wsid, +m[1]); if (r.error) return fail(svcErrMsg(r), 400);
        notify(env, wsid, 'service_orders'); return json({ ok: true }); } }

    // ---- v3.21 发票台账 / v3.46 发票核销（票面信息 + 勾稽收付款 + 反核销）----
    if (p === '/api/invoices' && method === 'GET') {
      return json(await listInvoices(db, wsid, {
        order_kind: url.searchParams.get('order_kind') || '', order_id: Number(url.searchParams.get('order_id') || 0),
        status: url.searchParams.get('status') || '',
        direction: url.searchParams.get('direction') || '',
        settle: url.searchParams.get('settle') || '',
        party_id: Number(url.searchParams.get('party_id') || 0),
        q: url.searchParams.get('q') || '',
        from: Number(url.searchParams.get('from') || 0), to: Number(url.searchParams.get('to') || 0),
        limit: Number(url.searchParams.get('limit') || 500),
        offset: Number(url.searchParams.get('offset') || 0),
        overdue: url.searchParams.get('overdue') || '',
        // v3.61：客户端可传本地日期 today=YYYY-MM-DD 覆盖服务端站点日期（跨时区逾期口径一致）；
        // tz 为站点时区偏移兜底（env.TZ_OFFSET，默认 UTC+8），非法值在 day.js 内回落
        today: url.searchParams.get('today') || '',
        tz: tzOffsetOf(env),
      }));
    }
    // 核销看板（须排在 /api/invoices/:id 之前，避免 'summary' 被当作 id）
    if (p === '/api/invoices/summary' && method === 'GET') {
      return json(await invoiceSummary(db, wsid, {
        from: Number(url.searchParams.get('from') || 0), to: Number(url.searchParams.get('to') || 0),
        today: url.searchParams.get('today') || '', tz: tzOffsetOf(env),
      }));
    }
    if (p === '/api/invoices' && method === 'POST') {
      if (!(await may('finance','create'))) return fail('no_permission', 403);
      const b = await body(request);
      const r = await createInvoice(db, wsid, {
        order_kind: b.order_kind, order_id: +b.order_id || 0, party_id: b.party_id ? +b.party_id : null,
        customer_name: b.customer_name || '', invoice_type: b.invoice_type || '普通发票',
        amount: b.amount, parts_amt: b.parts_amt, labor_amt: b.labor_amt, note: b.note || '',
        direction: b.direction || 'out', party_kind: b.party_kind || '',
        invoice_no: b.invoice_no || '', invoice_date: b.invoice_date || null, due_date: b.due_date || null,
        tax_rate: b.tax_rate || 0, tax_amt: (b.tax_amt === undefined ? null : b.tax_amt),
        source: b.source || '', user_id: auth.user ? auth.user.id : null, user_name: auth.user ? (auth.user.name || '') : '',
      });
      if (r.error) return fail(svcErrMsg(r), 400);
      notify(env, wsid, 'service_orders'); return json(r);
    }
    // 反核销流水（须排在 /api/invoices/:id 之前，否则 'settlements' 会被 :id 吞掉）
    {
      const stM = p.match(/^\/api\/invoices\/settlements\/(\d+)\/void$/);
      if (stM && method === 'POST') {
        if (!(await may('finance','create'))) return fail('no_permission', 403);
        const b = await body(request);
        const r = await voidInvoiceSettlement(db, wsid, +stM[1], (b && b.reason) || '');
        if (r.error) return fail(svcErrMsg(r), 400);
        notify(env, wsid, 'service_orders'); return json(r);
      }
    }
    {
      const invM = p.match(/^\/api\/invoices\/(\d+)\/void$/);
      if (invM) {
        if (method === 'POST') {
          if (!(await may('finance','create'))) return fail('no_permission', 403);
          const b = await body(request).catch(() => ({}));
          const r = await voidInvoice(db, wsid, +invM[1], (b && b.reason) || '');
          if (r.error) return fail(svcErrMsg(r), 400);
          notify(env, wsid, 'service_orders'); return json({ ok: true });
        }
      }
    }
    // 核销发票：POST /api/invoices/:id/settle
    {
      const sM = p.match(/^\/api\/invoices\/(\d+)\/settle$/);
      if (sM && method === 'POST') {
        if (!(await may('finance','create'))) return fail('no_permission', 403);
        const b = await body(request);
        const r = await settleInvoice(db, wsid, +sM[1], {
          amount: b.amount, method: b.method || '银行转账', kind: b.kind || '',
          ref_kind: b.ref_kind || '', ref_id: b.ref_id || null, ref_code: b.ref_code || '',
          payment_id: b.payment_id || null, note: b.note || '',
          user_id: auth.user ? auth.user.id : null, user_name: auth.user ? (auth.user.name || '') : '',
        });
        if (r.error) return fail(svcErrMsg(r), 400);
        notify(env, wsid, 'service_orders'); return json(r);
      }
    }
    // 可核销的收款/付款单池
    {
      const cM = p.match(/^\/api\/invoices\/(\d+)\/candidates$/);
      if (cM && method === 'GET') {
        const r = await invoiceSettleCandidates(db, wsid, +cM[1], { today: url.searchParams.get('today') || '', tz: tzOffsetOf(env) });
        if (r.error) return fail(svcErrMsg(r), 400);
        return json(r);
      }
    }
    // 发票详情（含核销流水）
    {
      const gM = p.match(/^\/api\/invoices\/(\d+)$/);
      if (gM && method === 'GET') {
        const r = await getInvoice(db, wsid, +gM[1], { today: url.searchParams.get('today') || '', tz: tzOffsetOf(env) });
        if (r.error) return fail(svcErrMsg(r), 404);
        return json(r);
      }
    }
    if (p === '/api/service-commissions' && method === 'GET') {
      return json(await listServiceCommissions(db, wsid, {
        order_id: Number(url.searchParams.get('order_id') || 0), tech_emp_id: Number(url.searchParams.get('tech_emp_id') || 0),
      }));
    }
    {
      const cM = p.match(/^\/api\/service-commissions\/(\d+)\/pay$/);
      if (cM) {
        if (method === 'POST') {
          if (!(await may('finance','create'))) return fail('no_permission', 403);
          const r = await payServiceCommission(db, wsid, +cM[1]);
          if (r.error) return fail(svcErrMsg(r), 400);
          notify(env, wsid, 'service_orders'); return json({ ok: true });
        }
      }
    }
    if (p === '/api/settings/commission-rate' && method === 'GET') {
      return json(await serviceCommissionSetting(db, wsid));
    }
    if (p === '/api/settings/commission-rate' && method === 'POST') {
      if (!(await may('finance','edit'))) return fail('no_permission', 403);
      const b = await body(request);
      const r = await setServiceCommissionSetting(db, wsid, { labor_rate: b.labor_rate, parts_rate: b.parts_rate });
      if (r.error) return fail(svcErrMsg(r), 400);
      return json(r);
    }

    // ============ v3.71 会员营销 / 零售收银 / 借入借出 / 业绩提成 ============
    if (p === '/api/members' && method === 'GET') {
      const q = url.searchParams;
      return json(await listMembers(db, wsid, { keyword: q.get('keyword') || '', limit: +(q.get('limit') || 200) }));
    }
    if (p === '/api/members' && method === 'POST') {
      if (!(await may('sale','create'))) return fail('no_permission', 403);
      if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400);
      const r = await createMember(db, wsid, await body(request));
      if (r.error) return fail(r.error, 400);
      notify(env, wsid, 'members'); return json(r);
    }
    if (p === '/api/members/points-log' && method === 'GET') {
      const q = url.searchParams; const mid = +(q.get('member_id') || 0);
      return json({ rows: mid ? await listMemberPointsLog(db, wsid, mid, +(q.get('limit') || 100)) : [] });
    }
    if (p === '/api/members/recharges' && method === 'GET') {
      const q = url.searchParams; const mid = +(q.get('member_id') || 0);
      return json({ rows: mid ? await listMemberRecharges(db, wsid, mid, +(q.get('limit') || 100)) : [] });
    }
    if (p === '/api/members/consumes' && method === 'GET') {
      const q = url.searchParams; const mid = +(q.get('member_id') || 0);
      return json({ rows: mid ? await listMemberConsumes(db, wsid, mid, +(q.get('limit') || 50)) : [] });
    }
    {
      const m = p.match(/^\/api\/members\/(\d+)$/);
      if (m) {
        const mid = +m[1];
        if (method === 'GET') { const o = await getMember(db, wsid, mid); if (!o) return fail('not found', 404); return json(o); }
        if (method === 'PUT') {
          if (!(await may('sale','edit'))) return fail('no_permission', 403);
          const r = await updateMember(db, wsid, mid, await body(request));
          if (r.error) return fail(r.error, 400); notify(env, wsid, 'members'); return json(r);
        }
        if (method === 'DELETE') {
          if (!(await may('sale','delete'))) return fail('no_permission', 403);
          const r = await deleteMember(db, wsid, mid);
          if (r.error) return fail(r.error, 400); notify(env, wsid, 'members'); return json(r);
        }
      }
    }
    if (p === '/api/members/recharge' && method === 'POST') {
      if (!(await may('sale','create'))) return fail('no_permission', 403);
      if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400);
      const b = await body(request);
      const r = await rechargeMember(db, wsid, +b.member_id, b);
      if (r.error) return fail(r.error, 400); notify(env, wsid, 'members'); return json(r);
    }
    if (p === '/api/members/adjust-points' && method === 'POST') {
      if (!(await may('sale','edit'))) return fail('no_permission', 403);
      const b = await body(request);
      const r = await adjustMemberPoints(db, wsid, +b.member_id, b);
      if (r.error) return fail(r.error, 400); notify(env, wsid, 'members'); return json(r);
    }
    if (p === '/api/coupons' && method === 'GET') {
      const q = url.searchParams;
      return json({ rows: await listCoupons(db, wsid, { status: q.get('status') || '', member_id: +(q.get('member_id') || 0), limit: +(q.get('limit') || 200) }) });
    }
    if (p === '/api/coupons' && method === 'POST') {
      if (!(await may('sale','create'))) return fail('no_permission', 403);
      if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400);
      const r = await issueCoupon(db, wsid, await body(request));
      if (r.error) return fail(r.error, 400); notify(env, wsid, 'coupons'); return json(r);
    }
    {
      const m = p.match(/^\/api\/coupons\/(\d+)\/void$/);
      if (m && method === 'POST') {
        if (!(await may('sale','edit'))) return fail('no_permission', 403);
        const r = await voidCoupon(db, wsid, +m[1]);
        if (r.error) return fail(r.error, 400); notify(env, wsid, 'coupons'); return json(r);
      }
    }
    if (p === '/api/pos/sale' && method === 'POST') {
      if (!(await may('sale','create'))) return fail('no_permission', 403);
      if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400);
      const r = await createPosSale(db, wsid, await body(request));
      if (r.error) return fail(r.error, 400);
      notify(env, wsid, 'sales'); notify(env, wsid, 'members');
      return json(r);
    }
    {
      const m = p.match(/^\/api\/pos\/sale\/(\d+)\/print$/);
      if (m && method === 'GET') {
        const d = await salePrintData(db, wsid, +m[1]);
        if (!d) return fail('not found', 404); return json(d);
      }
    }
    if (p === '/api/borrows' && method === 'GET') {
      const q = url.searchParams;
      return json(await listBorrowOrders(db, wsid, { status: q.get('status') || '', kind: q.get('kind') || '', page: +(q.get('page') || 1), pageSize: +(q.get('pageSize') || 30) }));
    }
    if (p === '/api/borrows' && method === 'POST') {
      if (!(await may('inventory','create'))) return fail('no_permission', 403);
      if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400);
      const b = await body(request);
      const r = await createBorrowOrder(db, wsid, b, b.items || []);
      if (r.error) return fail(r.error, 400); notify(env, wsid, 'inventory'); return json(r);
    }
    {
      const m = p.match(/^\/api\/borrows\/(\d+)\/return$/);
      if (m && method === 'POST') {
        if (!(await may('inventory','audit'))) return fail('no_permission', 403);
        const b = await body(request);   // 不传 items 时保持「整单归还」旧行为
        const r = await returnBorrowOrder(db, wsid, +m[1], Array.isArray(b.items) ? b.items : null);
        if (r.error) return fail(r.error, 400); notify(env, wsid, 'inventory'); return json(r);
      }
    }
    {
      const m = p.match(/^\/api\/borrows\/(\d+)$/);
      if (m) {
        if (method === 'GET') { const o = await getBorrowOrder(db, wsid, +m[1]); if (!o) return fail('not found', 404); o.items = await getBorrowItems(db, +m[1]); return json(o); }
        if (method === 'DELETE') {
          if (!(await may('inventory','delete'))) return fail('no_permission', 403);
          const r = await deleteBorrowOrder(db, wsid, +m[1]);
          if (r.error) return fail(r.error, 400); notify(env, wsid, 'inventory'); return json(r);
        }
      }
    }
    if (p === '/api/commission/stats' && method === 'GET') {
      const q = url.searchParams;
      return json(await commissionStats(db, wsid, { from: q.get('from') || '', to: q.get('to') || '', emp_id: +(q.get('emp_id') || 0) }));
    }
    if (p === '/api/commission/detail' && method === 'GET') {
      const q = url.searchParams;
      return json({ rows: await commissionDetail(db, wsid, { emp_id: +(q.get('emp_id') || 0), from: q.get('from') || '', to: q.get('to') || '', limit: +(q.get('limit') || 100) }) });
    }
    // ================= v3.73 精细运营能力6项（迁移034） =================
    // ---- 5) 操作日志/审计 ----
    if (p === '/api/audit-logs' && method === 'GET') {
      const q = url.searchParams;
      return json(await listAuditLogs(db, wsid, { action: q.get('action') || '', target_type: q.get('target_type') || '', from: +(q.get('from') || 0), to: +(q.get('to') || 0), page: +(q.get('page') || 1), pageSize: +(q.get('pageSize') || 50) }));
    }
    if (p === '/api/audit-logs/clear' && method === 'POST') {
      if (!isOwner) return fail('no_permission', 403);
      const r = await clearAuditLogs(db, wsid);
      notify(env, wsid, 'audit'); return json(r);
    }

    // ---- 1) 客户专属价目表 ----
    if (p === '/api/customer-prices' && method === 'GET') {
      const q = url.searchParams;
      return json(await listCustomerPrices(db, wsid, { customer_id: +(q.get('customer_id') || 0), product_id: +(q.get('product_id') || 0), q: q.get('q') || '', page: +(q.get('page') || 1), pageSize: +(q.get('pageSize') || 50) }));
    }
    if (p === '/api/customer-prices' && method === 'POST') {
      if (!(await may('crm','create'))) return fail('no_permission', 403);
      const b = await body(request);
      const r = await saveCustomerPrices(db, wsid, b.customer_id, b.rows || []);
      if (r.error) return fail(r.error, 400);
      await logAudit(db, wsid, { operator_id: uid, operator_name: auth.user.name || auth.user.biz_name || '', action: 'update', target_type: 'customer_price', target_id: Number(b.customer_id), detail: `维护客户专属价目表（${r.count} 条）` });
      notify(env, wsid, 'crm'); return json(r);
    }
    {
      const m = p.match(/^\/api\/customer-prices\/(\d+)$/);
      if (m && method === 'DELETE') {
        if (!(await may('crm','delete'))) return fail('no_permission', 403);
        const r = await deleteCustomerPrice(db, wsid, +m[1]);
        notify(env, wsid, 'crm'); return json(r);
      }
    }
    if (p === '/api/customer-prices/by-customer' && method === 'GET') {
      const q = url.searchParams;
      return json(await getCustomerPriceMap(db, wsid, +(q.get('customer_id') || 0)));
    }

    // ---- 2) RFM 客户分层 ----
    if (p === '/api/customers/rfm/refresh' && method === 'POST') {
      if (!(await may('crm','create'))) return fail('no_permission', 403);
      const r = await refreshRfm(db, wsid);
      notify(env, wsid, 'crm'); return json(r);
    }
    if (p === '/api/customers/rfm/stats' && method === 'GET') {
      return json(await listRfmStats(db, wsid));
    }

    // ---- 3) 促销活动管理 ----
    if (p === '/api/promotions' && method === 'GET') {
      const q = url.searchParams;
      return json(await listPromotions(db, wsid, { status: q.get('status') || '', q: q.get('q') || '', page: +(q.get('page') || 1), pageSize: +(q.get('pageSize') || 50) }));
    }
    if (p === '/api/promotions' && method === 'POST') {
      if (!(await may('crm','create'))) return fail('no_permission', 403);
      const r = await savePromotion(db, wsid, await body(request));
      if (r.error) return fail(r.error, 400); notify(env, wsid, 'crm'); return json(r);
    }
    if (p === '/api/promotions/match' && method === 'GET') {
      const q = url.searchParams;
      return json(await matchPromotions(db, wsid, +(q.get('customer_id') || 0), +(q.get('total') || 0)));
    }
    {
      const m = p.match(/^\/api\/promotions\/(\d+)$/);
      if (m && method === 'DELETE') {
        if (!(await may('crm','delete'))) return fail('no_permission', 403);
        const r = await deletePromotion(db, wsid, +m[1]);
        if (r.error) return fail(r.error, 400); notify(env, wsid, 'crm'); return json(r);
      }
      if (m && method === 'POST') {
        if (!(await may('crm','update'))) return fail('no_permission', 403);
        const b = await body(request);
        const r = await savePromotion(db, wsid, { ...b, id: +m[1] });
        if (r.error) return fail(r.error, 400); notify(env, wsid, 'crm'); return json(r);
      }
    }

    // ---- 4) 智能配货 ----
    if (p === '/api/picking/candidates' && method === 'GET') {
      return json(await pickingCandidates(db, wsid));
    }
    if (p === '/api/pickings' && method === 'GET') {
      const q = url.searchParams;
      return json(await listPickings(db, wsid, { status: q.get('status') || '', page: +(q.get('page') || 1), pageSize: +(q.get('pageSize') || 50) }));
    }
    if (p === '/api/pickings' && method === 'POST') {
      if (!(await may('inventory','create'))) return fail('no_permission', 403);
      if (!wsOpened) return json({ error: 'workspace_not_opened', need_setup: true }, 400);
      const b = await body(request);
      const r = await createPicking(db, wsid, { warehouse_id: b.warehouse_id, sale_ids: b.sale_ids || [], note: b.note || '' });
      if (r.error) return fail(r.error, 400); notify(env, wsid, 'inventory'); return json(r);
    }
    {
      const m = p.match(/^\/api\/pickings\/(\d+)\/confirm$/);
      if (m && method === 'POST') {
        if (!(await may('inventory','audit'))) return fail('no_permission', 403);
        const r = await confirmPicking(db, wsid, +m[1], { id: uid, name: auth.user.name || auth.user.biz_name || '' });
        if (r.error) return fail(r.error, 400);
        // v3.83：审计统一由 confirmPicking 内部写一条（带 target_code），此处不再重复落库
        notify(env, wsid, 'sales'); notify(env, wsid, 'inventory'); return json(r);
      }
    }
    {
      const m = p.match(/^\/api\/pickings\/(\d+)\/cancel$/);
      if (m && method === 'POST') {
        if (!(await may('inventory','delete'))) return fail('no_permission', 403);
        const r = await cancelPicking(db, wsid, +m[1], { id: uid, name: auth.user.name || auth.user.biz_name || '' });
        if (r.error) return fail(r.error, 400); notify(env, wsid, 'inventory'); return json(r);
      }
    }

    // ---- 6) 应收应付账期 ----
    if (p === '/api/finance/aging' && method === 'GET') {
      return json(await agingBuckets(db, wsid));
    }
    {
      const m = p.match(/^\/api\/(customers|suppliers)\/(\d+)\/credit-days$/);
      if (m && method === 'POST') {
        if (!(await may('crm','update'))) return fail('no_permission', 403);
        const b = await body(request);
        const r = await saveCreditDays(db, m[1], wsid, +m[2], b.days);
        notify(env, wsid, 'crm'); return json(r);
      }
    }

    // ---- v3.74 信用额度 ----
    {
      const m = p.match(/^\/api\/(customers|suppliers)\/(\d+)\/credit-limit$/);
      if (m && method === 'POST') {
        if (!(await may('crm','update'))) return fail('no_permission', 403);
        const b = await body(request);
        // v3.82：store 判的是单数 customer|supplier，路由原先直接传复数 m[1]，
        // 导致「设置供应商额度」写进 customers 表覆盖同 id 客户额度。
        const r = await setPartyCreditLimit(db, wsid, m[1] === 'suppliers' ? 'supplier' : 'customer', +m[2], b.limit);
        if (!r.ok) return wr(r);
        notify(env, wsid, 'crm'); return json(r);
      }
    }
    if (p === '/api/credits/overview' && method === 'GET') {
      const kind = (new URL(request.url)).searchParams.get('kind') === 'supplier' ? 'supplier' : 'customer';
      return json(await creditOverview(db, wsid, kind));
    }

    // ---- v3.74 经营目标（月度：销售/毛利/回款）----
    if (p === '/api/goals' && method === 'GET') {
      const sp = new URL(request.url).searchParams;
      const year = Number(sp.get('year') || 0);
      return json(await listMonthlyGoals(db, wsid, { year }));
    }
    if (p === '/api/goals/progress' && method === 'GET') {
      const sp = new URL(request.url).searchParams;
      const ym = sp.get('ym') || dayStr(Date.now(), tzOffsetOf(env)).slice(0, 7);
      return json(await goalProgress(db, wsid, ym));
    }
    if (p === '/api/goals' && method === 'POST') {
      if (!(await may('finance','update'))) return fail('no_permission', 403);
      const b = await body(request);
      const r = await saveMonthlyGoal(db, wsid, b.ym, b);
      notify(env, wsid, 'reports'); return json(r);
    }
    {
      const m = p.match(/^\/api\/goals\/(\d+)$/);
      if (m && method === 'DELETE') {
        if (!(await may('finance','delete'))) return fail('no_permission', 403);
        const r = await deleteMonthlyGoal(db, wsid, +m[1]);
        if (!r.ok) return wr(r);
        notify(env, wsid, 'reports'); return json(r);
      }
    }

    // ---- v3.74 应收应付到期提醒 + 催收记录 ----
    if (p === '/api/dues' && method === 'GET') {
      const sp = new URL(request.url).searchParams;
      return json(await dueSummary(db, wsid, { days: Number(sp.get('days') || 7), todayInput: sp.get('today') || '' }));
    }
    if (p === '/api/collections' && method === 'GET') {
      const sp = new URL(request.url).searchParams;
      return json(await listCollectionRecords(db, wsid, { direction: sp.get('direction') || '', party_id: Number(sp.get('party_id') || 0) }));
    }
    if (p === '/api/collections' && method === 'POST') {
      if (!(await may('finance','update'))) return fail('no_permission', 403);
      const b = await body(request);
      const r = await addCollectionRecord(db, wsid, b);
      notify(env, wsid, 'reports'); return json(r);
    }

    // ---- v3.75 智能预警中心：统一聚合 8 类预警（低库存/超储/呆滞/应收应付到期逾期/信用超限/会员沉睡/促销过期） ----
    if (p === '/api/alert-center' && method === 'GET') {
      return json(await alertCenter(db, wsid));
    }

    // ---- v3.75 商品批量调价 + 价格历史 ----
    if (p === '/api/products/bulk-price' && method === 'POST') {
      if (!(await may('products','update'))) return fail('no_permission', 403);
      const b = await body(request);
      const r = await bulkAdjustPrice(db, wsid, b);
      if (r.error) return fail(r.error, 400);
      notify(env, wsid, 'products'); return json(r);
    }
    if (p === '/api/products/bulk-stock-limits' && method === 'POST') {
      if (!(await may('products','update'))) return fail('no_permission', 403);
      const b = await body(request);
      const r = await bulkSetStockLimits(db, wsid, b);
      if (r.error) return fail(r.error, 400);
      notify(env, wsid, 'products'); return json(r);
    }
    {
      const m = p.match(/^\/api\/products\/(\d+)\/price-history$/);
      if (m && method === 'GET') {
        const sp = new URL(request.url).searchParams;
        return json({ rows: await listPriceHistory(db, wsid, +m[1], { limit: Number(sp.get('limit') || 50) }) });
      }
    }

    // ---- v3.75 单据附件管理：复用 /api/upload 上传后登记，删除需二次确认（前端） ----
    if (p === '/api/attachments' && method === 'POST') {
      const b = await body(request);
      if (!b.file_key || !b.ref_type || !b.ref_id) return fail('参数缺失', 400);
      const size = Number(b.file_size) || 0;
      if (size > 5 * 1024 * 1024) return fail('附件超过 5MB 限制', 400);
      const mime = String(b.mime || '');
      if (mime && !/^image\/(png|jpe?g|webp|gif)$/.test(mime) && mime !== 'application/pdf') return fail('仅支持图片/PDF 附件', 400);
      const need = { sale: ['sale','update'], purchase: ['purchase','update'], transfer: ['inventory','update'], voucher: ['purchase','update'], invoice: ['finance','update'] };
      const [mod, act] = need[b.ref_type] || ['sale','update'];
      if (!(await may(mod, act))) return fail('no_permission', 403);
      const r = await addDocAttachment(db, wsid, { ...b, uploaded_by: uid });
      if (r.error) return fail(r.error, 400);
      notify(env, wsid, 'attachments'); return json(r);
    }
    if (p === '/api/attachments' && method === 'GET') {
      const sp = new URL(request.url).searchParams;
      return json({ rows: await listDocAttachments(db, wsid, { ref_type: sp.get('ref_type') || '', ref_id: Number(sp.get('ref_id') || 0) }) });
    }
    {
      const m = p.match(/^\/api\/attachments\/(\d+)$/);
      if (m && method === 'DELETE') {
        if (!(await may('sale','update'))) return fail('no_permission', 403);
        const r = await deleteDocAttachment(db, wsid, +m[1]);
        if (r.error) return fail('not found', 404);
        try { if (r.file_key) await env.FILES.delete(r.file_key); } catch (_) {}
        notify(env, wsid, 'attachments'); return json({ ok: true });
      }
    }

    // ---- v3.75 经营快报：今日快报（对比前7日均值） / 任意区间简报 ----
    if (p === '/api/brief/daily' && method === 'GET') return json(await dailyBrief(db, wsid));
    if (p === '/api/brief/range' && method === 'GET') {
      const sp = new URL(request.url).searchParams;
      return json(await businessBrief(db, wsid, { from: Number(sp.get('from') || 0), to: Number(sp.get('to') || 0) }));
    }

    return fail('not_found', 404);
  },

  /* 每日自动备份 D1 → R2。
   * 2026-09-24 免费化：本 Worker 的 [triggers] cron 已注释（账号级 cron 上限 5 个，家族需收敛到 1 条），
   * 备份改由「惰性定时」驱动（见上方 maybeDailyBackup），本入口保留以便付费恢复后直接改回 cron 触发、零代码改动。 */
  async scheduled(controller, env) {
    try { await runDailyBackup(env); } catch (_) {}
  },
};
