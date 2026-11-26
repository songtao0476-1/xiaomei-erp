-- ========== 对标智慧商贸补齐精细运营能力6项（v3.73） ==========
-- 1) 客户专属价目表：客户-商品-专属价 三级维护，销售开单选客户后优先带出专属价
CREATE TABLE IF NOT EXISTS customer_prices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  customer_id INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  price REAL NOT NULL,            -- 客户专属单价（优先于商品三档价）
  updated_at INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE(owner, customer_id, product_id)
);
CREATE INDEX IF NOT EXISTS idx_cp_customer ON customer_prices(owner, customer_id);

-- 2) RFM 客户分层：最近消费 R / 消费频率 F / 消费金额 M，分层打标
ALTER TABLE customers ADD COLUMN credit_days INTEGER DEFAULT 30;      -- 应收账期天数（默认30）
ALTER TABLE customers ADD COLUMN rfm_label TEXT DEFAULT '';           -- 高价值/潜力/普通/流失风险
ALTER TABLE customers ADD COLUMN rfm_r REAL DEFAULT 0;                -- 最近消费间隔天数
ALTER TABLE customers ADD COLUMN rfm_f INTEGER DEFAULT 0;             -- 消费频次（订单数）
ALTER TABLE customers ADD COLUMN rfm_m REAL DEFAULT 0;                -- 消费金额合计
ALTER TABLE customers ADD COLUMN rfm_updated_at INTEGER;
ALTER TABLE suppliers ADD COLUMN credit_days INTEGER DEFAULT 30;      -- 应付账期天数（默认30）

-- 3) 促销活动管理：满减 / 折扣 / 赠品，生效时间段 + 适用客户范围
CREATE TABLE IF NOT EXISTS promotions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  name TEXT NOT NULL,
  promo_type TEXT NOT NULL,       -- reduction满减 | discount折扣 | gift赠品
  start_at INTEGER,               -- 生效开始（Unix 毫秒）
  end_at INTEGER,                 -- 生效结束
  threshold REAL DEFAULT 0,       -- 满减/折扣/赠品门槛金额（满 X 元）
  discount_val REAL DEFAULT 0,    -- reduction=减金额；discount=折扣率(0.85 表示85折)；gift 不使用
  gift_product_id INTEGER,        -- 赠品商品
  gift_qty REAL DEFAULT 1,        -- 赠品数量
  customer_scope TEXT DEFAULT 'all',   -- all全部 | tier按价格等级 | customer指定客户
  scope_value TEXT DEFAULT '',        -- tier_id 或逗号分隔 customer_id 列表
  status TEXT DEFAULT 'active',        -- active生效 | paused暂停 | ended已结束
  note TEXT DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_promo_owner ON promotions(owner, status);

-- 销售单记录命中的促销（优惠金额入折扣、赠品行随单），便于溯源
ALTER TABLE sales_orders ADD COLUMN promo_id INTEGER;
ALTER TABLE sales_orders ADD COLUMN promo_name TEXT DEFAULT '';
ALTER TABLE sales_orders ADD COLUMN promo_discount REAL DEFAULT 0;

-- 4) 智能配货：勾选多张待出库销售单合并生成配货单，配货确认后批量出库
CREATE TABLE IF NOT EXISTS picking_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  code TEXT NOT NULL,             -- PK-YYYYMMDD-001
  warehouse_id INTEGER,           -- 配货仓
  status TEXT DEFAULT 'draft',    -- draft待配货 | picked已配货 | shipped已出库 | cancelled已取消
  item_kinds INTEGER DEFAULT 0,   -- 商品种类数
  item_qty REAL DEFAULT 0,        -- 商品总数量
  sale_count INTEGER DEFAULT 0,   -- 关联销售单数
  created_by INTEGER,
  created_at INTEGER NOT NULL,
  confirmed_at INTEGER,
  cancelled_at INTEGER,
  note TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_pk_owner ON picking_orders(owner, status);

CREATE TABLE IF NOT EXISTS picking_order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  picking_id INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  qty REAL DEFAULT 0,             -- 需配货数量（销售单汇总）
  picked_qty REAL DEFAULT 0,      -- 已配货数量（预留，配货确认时默认等于 qty）
  FOREIGN KEY(picking_id) REFERENCES picking_orders(id)
);
CREATE INDEX IF NOT EXISTS idx_poi_picking ON picking_order_items(picking_id);

CREATE TABLE IF NOT EXISTS picking_order_sales (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  picking_id INTEGER NOT NULL,
  sale_id INTEGER NOT NULL,
  sale_code TEXT DEFAULT '',
  FOREIGN KEY(picking_id) REFERENCES picking_orders(id)
);
CREATE INDEX IF NOT EXISTS idx_pos_picking ON picking_order_sales(picking_id);

-- 5) 操作日志/审计：单据确认/删除/作废/导入/批量出库等关键动作
CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  operator_id INTEGER,            -- 操作人（员工/账号）
  operator_name TEXT DEFAULT '',  -- 冗余操作人名便于展示
  action TEXT NOT NULL,           -- confirm确认 | cancel作废 | delete删除 | import导入 | pick配货 | batch_out批量出库 | clear清空日志
  target_type TEXT NOT NULL,      -- sale | purchase | transfer | customer | product | picking | invoice ...
  target_id INTEGER,
  target_code TEXT DEFAULT '',    -- 单据号/编码
  detail TEXT DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_owner ON audit_logs(owner, created_at);
CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_logs(owner, action);
