-- ========== 对标补齐剩余6项短板（v3.71） ==========
-- 1) 商品档案增强：多属性 JSON（颜色/规格等键值对数组，前端属性编辑器落库）+ 多条码（主条码 barcode + 副条码 JSON 数组）
ALTER TABLE products ADD COLUMN attrs TEXT DEFAULT '[]';
ALTER TABLE products ADD COLUMN barcodes TEXT DEFAULT '[]';

-- 2) 会员营销：会员档案 + 积分 + 储值 + 优惠券
CREATE TABLE IF NOT EXISTS members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  name TEXT NOT NULL,
  phone TEXT DEFAULT '',
  level TEXT DEFAULT '普通会员',
  points REAL DEFAULT 0,          -- 积分余额
  balance REAL DEFAULT 0,         -- 储值余额
  note TEXT DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_member_owner ON members(owner);

CREATE TABLE IF NOT EXISTS member_points_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  member_id INTEGER NOT NULL,
  change REAL NOT NULL,           -- 正=增加 负=扣减
  reason TEXT DEFAULT '',
  ref_type TEXT DEFAULT '',       -- consume | recharge | manual | used
  ref_id INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mpl_member ON member_points_log(member_id);

CREATE TABLE IF NOT EXISTS member_recharges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  member_id INTEGER NOT NULL,
  amount REAL NOT NULL,           -- 充值金额
  method TEXT DEFAULT '现金',
  note TEXT DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mr_member ON member_recharges(member_id);

CREATE TABLE IF NOT EXISTS coupons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  member_id INTEGER NOT NULL,
  title TEXT DEFAULT '',          -- 券名，如「满100减10」
  kind TEXT DEFAULT 'full_reduce',
  threshold REAL DEFAULT 0,       -- 满 X 可用
  value REAL DEFAULT 0,           -- 减 Y 元
  status TEXT DEFAULT 'active',   -- active | used | void
  ref_sale_id INTEGER,
  used_at INTEGER,
  issued_at INTEGER NOT NULL,
  note TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_coupon_member ON coupons(member_id);
CREATE INDEX IF NOT EXISTS idx_coupon_status ON coupons(status);

-- 3) 借入借出：单据 + 归还回写库存
CREATE TABLE IF NOT EXISTS borrow_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  kind TEXT NOT NULL,             -- in=借入 | out=借出
  warehouse_id INTEGER NOT NULL,  -- 生效仓库（库存变动落此仓）
  party_name TEXT DEFAULT '',     -- 往来单位
  party_phone TEXT DEFAULT '',
  status TEXT DEFAULT 'open',     -- open | closed
  total_qty REAL DEFAULT 0,
  returned_qty REAL DEFAULT 0,
  note TEXT DEFAULT '',
  created_by TEXT DEFAULT '',
  created_at INTEGER NOT NULL,
  returned_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_borrow_owner ON borrow_orders(owner);

CREATE TABLE IF NOT EXISTS borrow_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  order_id INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  product_name TEXT DEFAULT '',
  unit TEXT DEFAULT '',
  qty REAL DEFAULT 0,
  returned_qty REAL DEFAULT 0,    -- 已归还数量
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_borrow_items_order ON borrow_items(order_id);

-- 4) 销售单扩展：会员消费（积分/储值/券）+ 员工业绩提成
ALTER TABLE sales_orders ADD COLUMN member_id INTEGER;          -- 会员（POS 消费）
ALTER TABLE sales_orders ADD COLUMN points_earned REAL DEFAULT 0;   -- 本次获积分
ALTER TABLE sales_orders ADD COLUMN points_used REAL DEFAULT 0;     -- 本次用积分
ALTER TABLE sales_orders ADD COLUMN points_discount REAL DEFAULT 0; -- 积分抵扣金额
ALTER TABLE sales_orders ADD COLUMN balance_paid REAL DEFAULT 0;    -- 储值支付金额
ALTER TABLE sales_orders ADD COLUMN coupon_id INTEGER;              -- 使用的优惠券
ALTER TABLE sales_orders ADD COLUMN coupon_discount REAL DEFAULT 0; -- 券抵扣金额
ALTER TABLE sales_orders ADD COLUMN salesperson_emp_id INTEGER;     -- 经手业务员
ALTER TABLE sales_orders ADD COLUMN commission_rate REAL DEFAULT 0; -- 提成比例(%)
ALTER TABLE sales_orders ADD COLUMN commission_amount REAL DEFAULT 0;-- 提成金额
