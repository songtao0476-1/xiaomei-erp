-- ========== 对标智慧商贸补齐外围能力6项（v3.72） ==========
-- 1) 商品套餐/组合销售：套餐定义（名称/售价/包含商品明细），销售开单可整选套餐展开明细
CREATE TABLE IF NOT EXISTS combos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  name TEXT NOT NULL,               -- 套餐名称
  price REAL DEFAULT 0,             -- 套餐售价
  note TEXT DEFAULT '',
  status TEXT DEFAULT 'active',     -- active | disabled
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_combo_owner ON combos(owner);

CREATE TABLE IF NOT EXISTS combo_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  combo_id INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  qty REAL DEFAULT 1,               -- 套餐内含数量
  created_at INTEGER NOT NULL,
  FOREIGN KEY(combo_id) REFERENCES combos(id)
);
CREATE INDEX IF NOT EXISTS idx_ci_combo ON combo_items(combo_id);

-- 2) 账单分享确认：客户/供应商在免鉴权确认页「确认收货 / 确认收款」并可留言，
--    状态回写单据（sales_orders.customer_confirmed_at / purchase_orders.supplier_confirmed_at）
CREATE TABLE IF NOT EXISTS share_confirmations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  share_id INTEGER NOT NULL,        -- -> shared_docs.id（可为空：直接单据确认时）
  order_kind TEXT NOT NULL,         -- sales | purchases
  order_id INTEGER NOT NULL,
  confirm_type TEXT NOT NULL,       -- receive=确认收货 | receipt=确认收款
  name TEXT DEFAULT '',             -- 确认人（客户/供应商自填）
  comment TEXT DEFAULT '',          -- 留言
  confirmed_at INTEGER NOT NULL,
  ip TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_sc_order ON share_confirmations(order_kind, order_id);

-- 3) 云打印队列：打印任务记录（单据类型/单号/时间/状态），支持列表查询、重打、打印分享码
CREATE TABLE IF NOT EXISTS print_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  ref_type TEXT NOT NULL,           -- sales | purchases | returns | purchase_returns | ...
  ref_id INTEGER NOT NULL,
  doc_code TEXT DEFAULT '',         -- 单据号快照（列表直接展示，免联查）
  status TEXT DEFAULT 'queued',     -- queued=排队中 | printing=打印中 | done=已打印 | failed=失败
  share_token TEXT DEFAULT '',      -- 打印分享码（短链 /print/t/<token>，免鉴权只读打印页）
  created_by INTEGER,
  created_at INTEGER NOT NULL,
  printed_at INTEGER                -- 完成时间
);
CREATE INDEX IF NOT EXISTS idx_pt_owner ON print_tasks(owner, status);

-- 4) 待出入库提醒：销售单出库 / 采购单入库标记（NULL=待出库/待入库）
ALTER TABLE sales_orders ADD COLUMN shipped_at INTEGER;          -- 出库时间（NULL=待出库）
ALTER TABLE sales_orders ADD COLUMN customer_confirmed_at INTEGER; -- 下游客户确认收货时间（账单分享回写）
ALTER TABLE purchase_orders ADD COLUMN received_at INTEGER;      -- 入库时间（NULL=待入库）
ALTER TABLE purchase_orders ADD COLUMN supplier_confirmed_at INTEGER; -- 供应商确认收款时间（账单分享回写）
