-- ========== 对标补齐8项核心短板（v3.70） ==========
-- 1) 商品三档价格 + 高库存上限（多价格体系 / 库存预警完善）
ALTER TABLE products ADD COLUMN retail_price REAL DEFAULT 0;     -- 零售价
ALTER TABLE products ADD COLUMN wholesale_price REAL DEFAULT 0;  -- 批发价
ALTER TABLE products ADD COLUMN min_sale_price REAL DEFAULT 0;   -- 最低售价（开单校验）
ALTER TABLE products ADD COLUMN max_stock REAL DEFAULT 0;        -- 高库存上限（0=不预警）

-- 2) 销售/采购订单折扣（折扣额 / 折扣率，单头级）
ALTER TABLE sales_orders ADD COLUMN discount_type TEXT DEFAULT '';   -- '' | amount | rate
ALTER TABLE sales_orders ADD COLUMN discount_value REAL DEFAULT 0;
ALTER TABLE purchase_orders ADD COLUMN discount_type TEXT DEFAULT '';
ALTER TABLE purchase_orders ADD COLUMN discount_value REAL DEFAULT 0;

-- 3) 组装单 / 拆卸单（库存组装拆卸）
CREATE TABLE IF NOT EXISTS assemble_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  code TEXT NOT NULL,                    -- AS-YYYYMMDD-001
  type TEXT NOT NULL DEFAULT 'assemble', -- assemble | disassemble
  status TEXT NOT NULL DEFAULT 'draft',  -- draft | confirmed | cancelled
  warehouse_id INTEGER NOT NULL,
  parent_product_id INTEGER NOT NULL,    -- 父件商品
  parent_qty REAL NOT NULL DEFAULT 1,    -- 组装产出 / 拆卸消耗的父件数量
  total REAL NOT NULL DEFAULT 0,         -- 成本金额（确认时按移动加权计算）
  note TEXT DEFAULT '',
  created_by INTEGER,
  created_at INTEGER NOT NULL,
  confirmed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_asm_owner ON assemble_orders(owner);
CREATE INDEX IF NOT EXISTS idx_asm_owner_status ON assemble_orders(owner, status);

CREATE TABLE IF NOT EXISTS assemble_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL,
  owner INTEGER NOT NULL,
  product_id INTEGER NOT NULL,           -- 子件商品
  qty REAL NOT NULL,                     -- 组装消耗 / 拆卸产出数量
  cost_price REAL NOT NULL DEFAULT 0     -- 确认时的移动加权成本快照
);
CREATE INDEX IF NOT EXISTS idx_asm_items_order ON assemble_items(order_id);

-- 4) 日常收入登记（非主营收入：租金 / 利息 / 废品等），纳入资金流水与报表
CREATE TABLE IF NOT EXISTS incomes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  category TEXT NOT NULL DEFAULT '其他',  -- 租金收入 / 利息收入 / 废品收入 / 其他收入
  amount REAL NOT NULL,
  method TEXT DEFAULT '现金',
  party_id INTEGER,
  note TEXT,
  voided INTEGER DEFAULT 0,               -- 1=已作废/冲销
  created_by INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_inc_owner ON incomes(owner);
CREATE INDEX IF NOT EXISTS idx_inc_owner_created ON incomes(owner, created_at);

-- 5) 资金账户间转账登记（现金→微信/支付宝/银行等），纳入资金流水
CREATE TABLE IF NOT EXISTS fund_transfers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  from_method TEXT NOT NULL DEFAULT '现金',
  to_method TEXT NOT NULL DEFAULT '银行转账',
  amount REAL NOT NULL,
  note TEXT,
  voided INTEGER DEFAULT 0,
  created_by INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ft_owner ON fund_transfers(owner);
CREATE INDEX IF NOT EXISTS idx_ft_owner_created ON fund_transfers(owner, created_at);
