-- 小莓进销存 D1 schema（通用零售/批发 · SaaS 多账套）
-- 建表：wrangler d1 execute xiaomei-erp-d1 --remote --file=schema.sql
--
-- 【SaaS 兼容策略】所有业务表 owner 列现表示 workspace_id（账套 ID）。
-- v1.0 单租户期间 owner = user.id；v1.1 注册自动建 workspace(id=user.id) 平滑过渡，无需数据迁移。
-- 未来多账套时，user.id 与 workspace_id 解耦，owner 列保持 workspace_id 语义不变。

-- 商户/用户（独立账号体系）
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  biz_name TEXT,
  pass_hash TEXT NOT NULL,           -- PBKDF2: <saltHex>:<hashHex>
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);

-- 商品分类
CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  name TEXT NOT NULL,
  sort INTEGER DEFAULT 0,
  UNIQUE(owner, name)
);
CREATE INDEX IF NOT EXISTS idx_cat_owner ON categories(owner);

-- 商品
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  sku TEXT,
  name TEXT NOT NULL,
  category_id INTEGER,
  spec TEXT,
  unit TEXT DEFAULT '个',
  cost_price REAL DEFAULT 0,         -- 进货价
  sale_price REAL DEFAULT 0,         -- 售价
  image_key TEXT,                    -- R2 key
  barcode TEXT,
  safety_stock REAL DEFAULT 0,       -- 安全库存（低库存预警线）
  created_at INTEGER NOT NULL,
  FOREIGN KEY(owner) REFERENCES users(id),
  FOREIGN KEY(category_id) REFERENCES categories(id)
);
CREATE INDEX IF NOT EXISTS idx_prod_owner ON products(owner);
CREATE INDEX IF NOT EXISTS idx_prod_cat ON products(category_id);

-- 仓库
CREATE TABLE IF NOT EXISTS warehouses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  name TEXT NOT NULL,
  location TEXT,
  UNIQUE(owner, name)
);
CREATE INDEX IF NOT EXISTS idx_wh_owner ON warehouses(owner);

-- 库存（每商品每仓库一条）
CREATE TABLE IF NOT EXISTS inventory (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  warehouse_id INTEGER NOT NULL,
  qty REAL DEFAULT 0,
  UNIQUE(owner, product_id, warehouse_id),
  FOREIGN KEY(product_id) REFERENCES products(id),
  FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)
);
CREATE INDEX IF NOT EXISTS idx_inv_owner ON inventory(owner);
CREATE INDEX IF NOT EXISTS idx_inv_prod ON inventory(product_id);

-- 供应商
CREATE TABLE IF NOT EXISTS suppliers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  name TEXT NOT NULL,
  contact TEXT,
  phone TEXT,
  note TEXT
);
CREATE INDEX IF NOT EXISTS idx_sup_owner ON suppliers(owner);

-- 客户
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  name TEXT NOT NULL,
  contact TEXT,
  phone TEXT,
  note TEXT
);
CREATE INDEX IF NOT EXISTS idx_cus_owner ON customers(owner);

-- 采购单
CREATE TABLE IF NOT EXISTS purchase_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  code TEXT NOT NULL,                -- PR-YYYYMMDD-001
  supplier_id INTEGER,
  warehouse_id INTEGER NOT NULL,
  status TEXT DEFAULT 'draft',       -- draft | confirmed
  total REAL DEFAULT 0,
  note TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY(supplier_id) REFERENCES suppliers(id),
  FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)
);
CREATE INDEX IF NOT EXISTS idx_po_owner ON purchase_orders(owner);

-- 采购明细
CREATE TABLE IF NOT EXISTS purchase_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  qty REAL NOT NULL,
  price REAL DEFAULT 0,
  FOREIGN KEY(order_id) REFERENCES purchase_orders(id),
  FOREIGN KEY(product_id) REFERENCES products(id)
);
CREATE INDEX IF NOT EXISTS idx_pi_order ON purchase_items(order_id);

-- 销售单
CREATE TABLE IF NOT EXISTS sales_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  code TEXT NOT NULL,                -- SA-YYYYMMDD-001
  customer_id INTEGER,
  warehouse_id INTEGER NOT NULL,
  status TEXT DEFAULT 'draft',       -- draft | confirmed
  total REAL DEFAULT 0,
  profit REAL DEFAULT 0,
  pay_method TEXT,
  note TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY(customer_id) REFERENCES customers(id),
  FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)
);
CREATE INDEX IF NOT EXISTS idx_so_owner ON sales_orders(owner);
CREATE INDEX IF NOT EXISTS idx_so_created ON sales_orders(created_at);

-- 销售明细
CREATE TABLE IF NOT EXISTS sales_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  qty REAL NOT NULL,
  price REAL DEFAULT 0,
  cost REAL DEFAULT 0,
  FOREIGN KEY(order_id) REFERENCES sales_orders(id),
  FOREIGN KEY(product_id) REFERENCES products(id)
);
CREATE INDEX IF NOT EXISTS idx_si_order ON sales_items(order_id);

-- 调拨单
CREATE TABLE IF NOT EXISTS transfers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  code TEXT NOT NULL,                -- TR-YYYYMMDD-001
  from_wh INTEGER NOT NULL,
  to_wh INTEGER NOT NULL,
  status TEXT DEFAULT 'draft',
  note TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY(from_wh) REFERENCES warehouses(id),
  FOREIGN KEY(to_wh) REFERENCES warehouses(id)
);
CREATE INDEX IF NOT EXISTS idx_tr_owner ON transfers(owner);

-- 调拨明细
CREATE TABLE IF NOT EXISTS transfer_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  transfer_id INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  qty REAL NOT NULL,
  FOREIGN KEY(transfer_id) REFERENCES transfers(id),
  FOREIGN KEY(product_id) REFERENCES products(id)
);
CREATE INDEX IF NOT EXISTS idx_ti_transfer ON transfer_items(transfer_id);

-- 库存流水（审计 + 实时同步触发）
CREATE TABLE IF NOT EXISTS stock_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  product_id INTEGER,
  warehouse_id INTEGER,
  type TEXT,                         -- purchase | sale | transfer_in | transfer_out | adjust
  qty_change REAL,
  ref_id INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_log_owner ON stock_logs(owner);
CREATE INDEX IF NOT EXISTS idx_log_created ON stock_logs(created_at);

-- 同步版本号（每次写操作 bump，供多端增量同步）
CREATE TABLE IF NOT EXISTS sync_meta (
  owner INTEGER PRIMARY KEY,
  revision INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

-- 会话令牌（随机 token 入库，验证走 D1 查询，避免每请求 HMAC 占满 Free 计划 10ms CPU）
CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token TEXT UNIQUE NOT NULL,
  owner INTEGER NOT NULL,                -- user.id
  active_workspace_id INTEGER,          -- 多账套切换：NULL 表示沿用 user 默认个人账套（=user.id）
  expires INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token);

-- ========== SaaS 多账套（v1.1） ==========
-- 账套：公司或个人账套。采用「纯邀请制」入驻：员工必须凭企业邀请码注册加入；首个用户（系统为空时）可建企业账套成为老板并再发码。
-- 账套生命周期 status:  initial(刚建/期初建账中,业务被门禁) -> opened(已开账,锁定期初,可正常业务)
CREATE TABLE IF NOT EXISTS workspaces (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,                       -- 账套/企业名
  type TEXT NOT NULL DEFAULT 'personal',    -- personal | company
  owner_user_id INTEGER NOT NULL,           -- 账套所有者(老板)
  status TEXT NOT NULL DEFAULT 'initial',   -- initial | opened
  opened_at INTEGER,                        -- 开账时间
  contact TEXT,                             -- 企业资料：联系人/电话/地址/行业
  phone TEXT,
  address TEXT,
  industry TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY(owner_user_id) REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_ws_owner ON workspaces(owner_user_id);

-- 账套成员（多对多：1 用户可加入多账套，1 账套可有多用户）
CREATE TABLE IF NOT EXISTS workspace_members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  role TEXT NOT NULL DEFAULT 'operator',  -- owner | admin | operator | viewer
  joined_at INTEGER NOT NULL,
  UNIQUE(workspace_id, user_id),
  FOREIGN KEY(workspace_id) REFERENCES workspaces(id),
  FOREIGN KEY(user_id) REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_wm_user ON workspace_members(user_id);
CREATE INDEX IF NOT EXISTS idx_wm_ws ON workspace_members(workspace_id);

-- 邀请码（owner/admin 生成，被邀请人凭码加入账套）
CREATE TABLE IF NOT EXISTS invite_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE NOT NULL,              -- 短码 8 位字母数字
  workspace_id INTEGER NOT NULL,
  role TEXT NOT NULL DEFAULT 'operator',
  created_by INTEGER NOT NULL,
  max_uses INTEGER DEFAULT 1,
  used_count INTEGER DEFAULT 0,
  expires_at INTEGER,
  revoked INTEGER DEFAULT 0,              -- 软撤销
  created_at INTEGER NOT NULL,
  FOREIGN KEY(workspace_id) REFERENCES workspaces(id),
  FOREIGN KEY(created_by) REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_inv_ws ON invite_codes(workspace_id);
CREATE INDEX IF NOT EXISTS idx_inv_code ON invite_codes(code);

-- 邀请码消费记录
CREATE TABLE IF NOT EXISTS invite_redemptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  workspace_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY(code_id) REFERENCES invite_codes(id),
  FOREIGN KEY(user_id) REFERENCES users(id),
  FOREIGN KEY(workspace_id) REFERENCES workspaces(id)
);
