-- 039 高价值 6 项（v3.78）：经营驾驶舱 / 供应商报价比价 / 打印模板自定义增强 / 条码标签批量打印 / 智能销售预测 / 经营目标拆解
-- 1) 供应商报价与比价：新增 supplier_quotes 表（供应商+商品+报价+有效期+备注），商品详情比价、采购开单最低报价参考
-- 2) 经营目标拆解：新增 goal_weeks（月度目标自动按周拆分，按历史周权重）与 goal_assignments（月度目标手动按员工分配）
-- 3) 经营驾驶舱：复用 /api/reports/cockpit + profit/sales/inventory-distribution/top-customers 等只读接口，无需 DDL；
--    仓库库存占比新增只读查询（无新表）
-- 4) 打印模板自定义增强：字段显隐/纸张方向/LOGO/预览，沿用 localStorage erpPrintCfgModules，无需 DDL
-- 5) 条码标签批量打印：纯前端网格预览 + window.print，无需 DDL
-- 6) 智能销售预测：新增 12 个月月度聚合 + 规则外推 + Workers AI 洞察（复用 ai.js 回落机制），无新表
CREATE TABLE IF NOT EXISTS supplier_quotes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  supplier_id INTEGER NOT NULL,          -- -> suppliers.id
  product_id INTEGER NOT NULL,           -- -> products.id
  price REAL NOT NULL DEFAULT 0,         -- 含税报价
  valid_from INTEGER,                    -- 报价生效日（Unix 毫秒，可空=不限）
  valid_until INTEGER,                   -- 报价失效日（Unix 毫秒，可空=不限）
  note TEXT DEFAULT '',                  -- 报价备注（账期/起订量等）
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(owner, supplier_id, product_id, valid_from, valid_until)
);
CREATE INDEX IF NOT EXISTS idx_sq_supplier ON supplier_quotes(owner, supplier_id, product_id);
CREATE INDEX IF NOT EXISTS idx_sq_product ON supplier_quotes(owner, product_id);

-- 月度经营目标拆解-周权重（自动按周拆分；weight 0-100 之和为100）
CREATE TABLE IF NOT EXISTS goal_weeks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  ym TEXT NOT NULL,                      -- 'YYYY-MM' 目标月份
  week_no INTEGER NOT NULL,              -- 1~5（该月第几周）
  weight REAL NOT NULL DEFAULT 0,        -- 周权重（%）
  amount REAL NOT NULL DEFAULT 0,        -- 该周目标金额（= 月销售目标 × weight%）
  note TEXT DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(owner, ym, week_no)
);
CREATE INDEX IF NOT EXISTS idx_gw_owner ON goal_weeks(owner, ym);

-- 月度经营目标拆解-按人分配（手动把月目标分到员工）
CREATE TABLE IF NOT EXISTS goal_assignments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  ym TEXT NOT NULL,                      -- 'YYYY-MM' 目标月份
  emp_id INTEGER,                        -- -> employees.id（可空=未署名）
  emp_name TEXT DEFAULT '',              -- 员工姓名快照
  amount REAL NOT NULL DEFAULT 0,        -- 分配目标金额
  note TEXT DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(owner, ym, emp_id)
);
CREATE INDEX IF NOT EXISTS idx_ga_owner ON goal_assignments(owner, ym);
