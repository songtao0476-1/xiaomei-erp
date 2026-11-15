-- v3.115 采购申请单（新增高价值模块）：需求 → 审批 → 转采购单，打通「需求到采购」闭环
-- 纯新增两张表 + 索引；不改任何已有表（天然幂等，CREATE TABLE IF NOT EXISTS）。
-- 表只存在于迁移（base schema.sql 不声明，与 v3.113 的 044 / v3.114 的 045 约定一致）。
-- 改完后务必重跑 tools/schema_drift_check.py（离线）确认线上与重放逐表逐列一致。
CREATE TABLE IF NOT EXISTS purchase_requisitions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  code TEXT NOT NULL,                 -- PRQ-YYYYMMDD-001
  applicant_id INTEGER,              -- -> employees.id（申请人，可空=未指定）
  warehouse_id INTEGER NOT NULL,     -- 期望到货/入库仓库
  needed_by INTEGER,                 -- 期望到货日期（Unix 毫秒，可空=不限）
  priority TEXT DEFAULT 'normal',    -- low | normal | high | urgent
  status TEXT DEFAULT 'draft',       -- draft | approved | rejected | converted | cancelled
  note TEXT DEFAULT '',
  total REAL DEFAULT 0,
  created_by INTEGER,
  result_purchase_id INTEGER,        -- 转采购单后回填的 purchase_orders.id
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)
);
CREATE INDEX IF NOT EXISTS idx_pr_owner ON purchase_requisitions(owner);
CREATE INDEX IF NOT EXISTS idx_pr_status ON purchase_requisitions(owner, status);
CREATE INDEX IF NOT EXISTS idx_pr_warehouse ON purchase_requisitions(owner, warehouse_id);

CREATE TABLE IF NOT EXISTS purchase_requisition_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  req_id INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  qty REAL NOT NULL DEFAULT 1,
  unit TEXT DEFAULT '',
  est_price REAL DEFAULT 0,          -- 预估单价（可选，仅用于合计估算，不写入采购单价格）
  note TEXT DEFAULT '',
  FOREIGN KEY(req_id) REFERENCES purchase_requisitions(id),
  FOREIGN KEY(product_id) REFERENCES products(id)
);
CREATE INDEX IF NOT EXISTS idx_pri_req ON purchase_requisition_items(owner, req_id);
