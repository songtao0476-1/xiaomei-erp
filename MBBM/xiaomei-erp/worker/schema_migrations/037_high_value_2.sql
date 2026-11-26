-- ============================================================================
-- 037 高价值功能2：单据审批流 / 消息中心 / 常用单据模板 / 草稿箱 / 客户关怀计划 / 数据回收站
-- 规则：新表 CREATE TABLE IF NOT EXISTS 追加末尾+索引；既有表列变更用 ALTER（本地/生产执行）
--       schema.sql 基线同步：既有表列并入 CREATE TABLE 定义；新表追加末尾。
-- 写前已核对 schema.sql（生产库基线）：相关表均无 deleted_at，customers 无 birthday，
--       5 张新表均不存在，无 duplicate column 风险。
-- ============================================================================

-- 1) 软删除列（数据回收站）：商品/客户/供应商/销售单/采购单/调拨单
ALTER TABLE products ADD COLUMN deleted_at INTEGER;
ALTER TABLE customers ADD COLUMN deleted_at INTEGER;
ALTER TABLE customers ADD COLUMN birthday INTEGER;
ALTER TABLE suppliers ADD COLUMN deleted_at INTEGER;
ALTER TABLE sales_orders ADD COLUMN deleted_at INTEGER;
ALTER TABLE purchase_orders ADD COLUMN deleted_at INTEGER;
ALTER TABLE transfers ADD COLUMN deleted_at INTEGER;
CREATE INDEX IF NOT EXISTS idx_products_deleted ON products(deleted_at);
CREATE INDEX IF NOT EXISTS idx_customers_deleted ON customers(deleted_at);
CREATE INDEX IF NOT EXISTS idx_suppliers_deleted ON suppliers(deleted_at);
CREATE INDEX IF NOT EXISTS idx_sales_orders_deleted ON sales_orders(deleted_at);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_deleted ON purchase_orders(deleted_at);
CREATE INDEX IF NOT EXISTS idx_transfers_deleted ON transfers(deleted_at);

-- 2) 单据审批流：当前状态 + 审批动作历史（审批记录随单展示）
CREATE TABLE IF NOT EXISTS approval_flows (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  ref_type TEXT NOT NULL,                -- sale | purchase | transfer | stocktake
  ref_id INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',-- draft待提交 | pending待审 | approved已审 | rejected驳回
  submitter_id INTEGER,
  submitter_name TEXT DEFAULT '',
  submitted_at INTEGER,
  reviewer_id INTEGER,
  reviewer_name TEXT DEFAULT '',
  reviewed_at INTEGER,
  review_note TEXT DEFAULT '',
  created_at INTEGER NOT NULL,
  UNIQUE(owner, ref_type, ref_id)
);
CREATE INDEX IF NOT EXISTS idx_af_owner_status ON approval_flows(owner, status, created_at);

CREATE TABLE IF NOT EXISTS approval_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  ref_type TEXT NOT NULL,
  ref_id INTEGER NOT NULL,
  action TEXT NOT NULL,                  -- submit | approve | reject
  operator_id INTEGER,
  operator_name TEXT DEFAULT '',
  note TEXT DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_al_ref ON approval_logs(owner, ref_type, ref_id, id);

-- 3) 消息中心：系统消息聚合（预警通知/审批待办/对账单分享/备份结果/单据提醒）
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  type TEXT NOT NULL DEFAULT 'system',   -- alert预警 | approval审批 | statement对账分享 | backup备份 | doc_remind单据提醒 | system
  title TEXT NOT NULL DEFAULT '',
  body TEXT DEFAULT '',
  extra TEXT DEFAULT '',                 -- JSON 扩展（如 ref_type/ref_id/url）
  is_read INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_msg_owner_read ON messages(owner, is_read, id);

-- 4) 常用单据模板：开单模板（模板名+客户+商品明细+优惠）
CREATE TABLE IF NOT EXISTS doc_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  name TEXT NOT NULL,
  ref_type TEXT NOT NULL DEFAULT 'sale', -- sale | purchase | transfer
  customer_id INTEGER,
  discount_type TEXT DEFAULT '',
  discount_value REAL DEFAULT 0,
  note TEXT DEFAULT '',
  items TEXT DEFAULT '',                 -- JSON 数组 [{product_id, qty, price, ...}]
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dt_owner_type ON doc_templates(owner, ref_type, id);

-- 5) 客户关怀计划：关怀记录 + 下次跟进
CREATE TABLE IF NOT EXISTS care_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  customer_id INTEGER NOT NULL,
  contact_way TEXT DEFAULT '',           -- 电话/微信/短信/到店/其他
  content TEXT DEFAULT '',
  next_follow_at INTEGER,
  operator_id INTEGER,
  operator_name TEXT DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_care_customer ON care_records(owner, customer_id, id);
CREATE INDEX IF NOT EXISTS idx_care_next ON care_records(owner, next_follow_at);
