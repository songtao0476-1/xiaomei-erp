-- 小莓进销存 D1 schema（通用零售/批发 · SaaS 多账套）
-- 建表：wrangler d1 execute xiaomei-erp-d1 --remote --file=schema.sql
--
-- 🔴 【安装路径 = 本文件 + schema_migrations/ 全部迁移（按文件名排序）】
--   两者合起来才等于线上真实结构，**本文件单独跑不等于完整库**（有若干表只存在于迁移里）。
--   本文件单跑会缺表 → 该功能一调即 500（no such table）。
--   这条路径已由 `python3 tools/schema_drift_check.py`（离线模式）守护，并纳入 acceptance.sh：
--   它会「空库重放 schema.sql + 全部迁移」，断言**代码引用到的每张表都能被建出来**，
--   以及**线上与重放逐表逐列一致**。改动本文件或新增迁移后务必重跑。
--
-- ⚠ 历史教训（v3.51）：`module_customizations` 表当时只存在于迁移里、且该迁移从未在线上执行，
--   而 store.js 的 getModuleCustomization 又在首屏接口上读它 → 每次加载 /api/settings/modules 必 500，
--   前端 catch 把它吞掉 → 界面照常、模块开关与行业术语静默失效，**潜伏多个版本无人发现**。
--   因此：新增表/列必须**同时**确认「迁移已真正在线上执行」，不能只提交文件。
--
-- 【SaaS 兼容策略】所有业务表 owner 列现表示 workspace_id（账套 ID）。
-- v1.0 单租户期间 owner = user.id；v1.1 注册自动建 workspace(id=user.id) 平滑过渡，无需数据迁移。
-- 未来多账套时，user.id 与 workspace_id 解耦，owner 列保持 workspace_id 语义不变。

-- 商户/用户（独立账号体系）
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT UNIQUE NOT NULL,
  username TEXT UNIQUE,
  name TEXT NOT NULL,
  biz_name TEXT,
  pass_hash TEXT NOT NULL,           -- sha256:<salt>:<hash>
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
  sku TEXT,                          -- v3.46 商品编码（与 material_code 恒等，互为镜像；存量 SQL/安卓端复用）
  name TEXT NOT NULL,
  category_id INTEGER,
  spec TEXT,                         -- v3.46 规格 / 机型 / 型号（三者合一，唯一权威列）
  unit TEXT DEFAULT '个',
  big_unit TEXT DEFAULT '',             -- 大单位名（v2.7 多单位，迁移002；此前 schema.sql 遗漏合并）
  big_ratio REAL DEFAULT 1,             -- 1 大单位 = 多少个基准单位
  cost_price REAL DEFAULT 0,         -- 进货价
  sale_price REAL DEFAULT 0,         -- 售价
  image_key TEXT,                    -- R2 key
  barcode TEXT,                      -- v3.46 扫码别名串（多值空格分隔；商品编码本身亦可扫）
  attrs TEXT DEFAULT '[]',           -- v3.71 多属性 JSON（键值对对象，如 {"颜色":"红色"}）
  barcodes TEXT DEFAULT '[]',        -- v3.71 副条码 JSON 数组（扫码枪可直接命中）
  safety_stock REAL DEFAULT 0,       -- 安全库存（低库存预警线）
  max_stock REAL DEFAULT 0,          -- 高库存上限（0=不预警，迁移031并入基线）
  material_code TEXT,                -- v3.46 商品编码（权威列；sku 为其镜像）
  model TEXT,                        -- v3.46 兼容镜像（= spec，供存量打印/机型回退复用）
  note TEXT,                         -- 备注
  serial_tracked INTEGER NOT NULL DEFAULT 0,   -- v3.48 1=启用序列号（一物一码）管理
  warranty_months INTEGER NOT NULL DEFAULT 0,  -- v3.49 默认质保月数（采购入库据此推到期日；0=不质保）
  track_batch INTEGER NOT NULL DEFAULT 0,      -- 1=启用批次/效期管理（v3.0）
  shelf_life_days INTEGER NOT NULL DEFAULT 0,  -- 默认保质期天数（据生产日期自动推到期日）
  expire_warn_days INTEGER NOT NULL DEFAULT 30,-- 临期预警提前天数
  machine_model_id INTEGER,                    -- 非空=该商品是某机型(machine_models)的整机商品；整机商品不进 inventory，可售量=该机型 instock 机器台数
  enabled INTEGER NOT NULL DEFAULT 1,          -- v3.74 启停管理：1=启用 0=停用（停用不可开单/不可选）
  deleted_at INTEGER,                          -- 037 数据回收站：软删除时间戳（NULL=正常，非空=回收站）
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
  -- v3.51 回写：同上，线上有 created_at 但无任何安装路径创建它（同为线上直接 ALTER 的遗留）。
  created_at INTEGER,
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
  note TEXT,
  address TEXT                    -- 经营地址（v3.11+ 迁移011：原有表单一直提交但后端未落库）
  ,credit_days INTEGER DEFAULT 30  -- 应付账期天数（迁移034，默认30）
  ,credit_limit REAL NOT NULL DEFAULT 0   -- v3.74 信用额度（0=不限），采购应付超限拦截
  ,deleted_at INTEGER                     -- 037 数据回收站：软删除时间戳
);
CREATE INDEX IF NOT EXISTS idx_sup_owner ON suppliers(owner);

-- 客户
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  name TEXT NOT NULL,
  contact TEXT,
  phone TEXT,
  note TEXT,
  address TEXT,                -- 经营地址（v3.11+ 迁移011：原有表单一直提交但后端未落库）
  tier_id INTEGER,             -- 价格等级（价格带）：NULL=默认售价。见 price_tiers
  -- ---- v3.73 精细运营：应收账期 + RFM 客户分层（迁移034）----
  credit_days INTEGER DEFAULT 30,   -- 应收账期天数（默认30）
  rfm_label TEXT DEFAULT '',        -- 高价值/潜力/普通/流失风险
  rfm_r REAL DEFAULT 0,             -- 最近消费间隔天数
  rfm_f INTEGER DEFAULT 0,          -- 消费频次（订单数）
  rfm_m REAL DEFAULT 0,             -- 消费金额合计
  rfm_updated_at INTEGER,
  credit_limit REAL NOT NULL DEFAULT 0   -- v3.74 信用额度（0=不限），销售应收超限拦截
  ,birthday INTEGER                       -- 037 客户关怀：生日（unix 秒，用于生日客户提醒）
  ,deleted_at INTEGER                     -- 037 数据回收站：软删除时间戳
);
CREATE INDEX IF NOT EXISTS idx_cus_owner ON customers(owner);
CREATE INDEX IF NOT EXISTS idx_cus_tier ON customers(tier_id);

-- 采购单
CREATE TABLE IF NOT EXISTS purchase_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  code TEXT NOT NULL,                -- PR-YYYYMMDD-001
  supplier_id INTEGER,
  warehouse_id INTEGER NOT NULL,
  status TEXT DEFAULT 'draft',       -- draft | confirmed
  total REAL DEFAULT 0,
  settle REAL DEFAULT 0,            -- 已付金额
  discount_type TEXT DEFAULT '',    -- 折扣类型 amount|rate（v3.70）
  discount_value REAL DEFAULT 0,
  note TEXT,
  machine_model_id INTEGER,          -- -> machine_models.id (采购整机机型)
  machine_no TEXT DEFAULT '',        -- 采购单关联机号
  receiver_emp_id INTEGER,           -- -> employees.id (收货/领料)
  receiver_name TEXT DEFAULT '',
  maker_emp_id INTEGER,              -- -> employees.id (制单人/采购员)
  maker_name TEXT DEFAULT '',
  maker_user_id INTEGER,             -- -> users.id (审计)
  print_count INTEGER NOT NULL DEFAULT 0,  -- 单据打印次数（每次打印+1，回显「第 N 次打印」）
  deleted_at INTEGER,                       -- 037 数据回收站：软删除时间戳（NULL=正常，非空=回收站）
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
  -- v3.51 回写：线上存在 unit 列，但 schema.sql 与全部迁移都造不出它（当初是直接对线上
  -- 执行 ALTER 加的，未落成迁移文件）→ 新装库缺列，建采购单必 no such column。
  unit TEXT DEFAULT '',
  batch_no TEXT NOT NULL DEFAULT '',   -- 批次号（商品启用批次时有效）
  produced_at TEXT,                    -- 生产日期 YYYY-MM-DD
  expire_at TEXT,                      -- 到期日期 YYYY-MM-DD
  serial_nos TEXT NOT NULL DEFAULT '', -- v3.49 本行入库登记的序列号（规范化后逗号分隔）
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
  settle REAL DEFAULT 0,            -- 已收/已付金额（收款核销后累加）
  note TEXT,
  machine_model_id INTEGER,          -- -> machine_models.id (整机机型)
  machine_no TEXT DEFAULT '',        -- 单台机号
  receiver_emp_id INTEGER,           -- -> employees.id (领料人)
  receiver_name TEXT DEFAULT '',     -- 领料人姓名快照
  maker_emp_id INTEGER,              -- -> employees.id (制单人)
  maker_name TEXT DEFAULT '',        -- 制单人姓名快照
  maker_user_id INTEGER,             -- -> users.id (制单人账号,审计)
  print_count INTEGER NOT NULL DEFAULT 0,  -- 单据打印次数（每次打印+1，回显「第 N 次打印」）
  member_id INTEGER,                        -- v3.71 会员（POS/零售消费关联）
  points_earned REAL DEFAULT 0,             -- v3.71 本次获积分
  points_used REAL DEFAULT 0,               -- v3.71 本次用积分
  points_discount REAL DEFAULT 0,           -- v3.71 积分抵扣金额
  balance_paid REAL DEFAULT 0,              -- v3.71 储值支付金额
  coupon_id INTEGER,                        -- v3.71 使用的优惠券
  coupon_discount REAL DEFAULT 0,           -- v3.71 券抵扣金额
  salesperson_emp_id INTEGER,               -- v3.71 经手业务员（业绩提成归属）
  commission_rate REAL DEFAULT 0,           -- v3.71 提成比例(%)
  commission_amount REAL DEFAULT 0,         -- v3.71 提成金额
  shipped_at INTEGER,                       -- v3.72 出库时间（NULL=待出库）
  customer_confirmed_at INTEGER,            -- v3.72 下游客户确认收货时间（账单分享回写）
  promo_id INTEGER,                         -- v3.73 促销活动（迁移034）
  promo_name TEXT DEFAULT '',               -- v3.73 促销名称（冗余记录）
  promo_discount REAL DEFAULT 0,            -- v3.73 促销优惠金额
  deleted_at INTEGER,                       -- 037 数据回收站：软删除时间戳（NULL=正常，非空=回收站）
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
  unit TEXT,
  machine_id INTEGER,            -- 整机商品行手动锁定的机号(id)；NULL=确认时自动挑机
  serial_nos TEXT NOT NULL DEFAULT '',  -- v3.49 本行实际发出的序列号（规范化后逗号分隔）
  FOREIGN KEY(order_id) REFERENCES sales_orders(id),
  FOREIGN KEY(product_id) REFERENCES products(id)
);
CREATE INDEX IF NOT EXISTS idx_si_order ON sales_items(order_id);

-- 销售报价单（v3.113 新增高价值模块：报价 → 有效期 → 转销售单，复用客户价目）
CREATE TABLE IF NOT EXISTS sales_quotes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  code TEXT NOT NULL,                -- QT-YYYYMMDD-001
  customer_id INTEGER,               -- -> customers.id（可空=散客/未指定客户）
  warehouse_id INTEGER NOT NULL,     -- 报价所用仓库（影响可用量展示）
  status TEXT DEFAULT 'draft',       -- draft | sent | accepted | rejected | converted | expired
  valid_until INTEGER,               -- 报价有效期（Unix 毫秒，可空=长期有效）
  discount_type TEXT DEFAULT '',     -- amount=折扣额(元) | percent=折扣率(%)
  discount_value REAL DEFAULT 0,
  note TEXT DEFAULT '',
  total REAL DEFAULT 0,
  created_by INTEGER,                -- -> users.id（制单人）
  result_sale_id INTEGER,            -- 转销售单后回填（关联溯源，不放 sales_orders 避免改存量表）
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY(customer_id) REFERENCES customers(id),
  FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)
);
CREATE INDEX IF NOT EXISTS idx_sq_owner ON sales_quotes(owner);
CREATE INDEX IF NOT EXISTS idx_sq_customer ON sales_quotes(customer_id);

CREATE TABLE IF NOT EXISTS sales_quote_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  quote_id INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  qty REAL NOT NULL DEFAULT 1,
  unit TEXT DEFAULT '',
  price REAL DEFAULT 0,
  cost REAL DEFAULT 0,
  price_source TEXT DEFAULT '',       -- sale_price | tier_price | customer_price | manual（v3.113 客户价闭环溯源）
  line_total REAL DEFAULT 0,
  note TEXT DEFAULT '',
  FOREIGN KEY(quote_id) REFERENCES sales_quotes(id),
  FOREIGN KEY(product_id) REFERENCES products(id)
);
CREATE INDEX IF NOT EXISTS idx_sqi_quote ON sales_quote_items(quote_id);

-- 调拨单
CREATE TABLE IF NOT EXISTS transfers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  code TEXT NOT NULL,                -- TR-YYYYMMDD-001
  from_wh INTEGER NOT NULL,
  to_wh INTEGER NOT NULL,
  status TEXT DEFAULT 'draft',
  note TEXT,
  deleted_at INTEGER,                       -- 037 数据回收站：软删除时间戳（NULL=正常，非空=回收站）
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
  features TEXT,                            -- 启用的功能模块 id(JSON数组)；NULL/空=全开
  rack_rule TEXT,                           -- 货位编码规则(JSON)：{prefix,sep,pad}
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

-- ========== 应收应付资金闭环（v1.2） ==========
-- 结算流水（收款/付款）：每笔核销记一行；订单余额 = 应收/应付总额 - 已结算
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,            -- workspace_id
  dir TEXT NOT NULL,                 -- receive(收款-客户付我) | pay(付款-我付供应商)
  order_kind TEXT,                   -- sale | purchase
  order_id INTEGER,
  party_id INTEGER,                  -- customer_id / supplier_id
  amount REAL NOT NULL,
  method TEXT DEFAULT '现金',        -- 现金/微信/支付宝/银行转账/其他
  note TEXT,
  voided INTEGER DEFAULT 0,          -- 1=已冲销/作废
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pay_owner_dir ON payments(owner, dir);
CREATE INDEX IF NOT EXISTS idx_pay_order ON payments(order_kind, order_id);
CREATE INDEX IF NOT EXISTS idx_pay_owner ON payments(owner);
CREATE INDEX IF NOT EXISTS idx_pay_party ON payments(owner, party_id, dir);
CREATE INDEX IF NOT EXISTS idx_pay_order ON payments(order_kind, order_id);

-- ========== 库存盘点（v1.3） ==========
-- 盘点单：锁定某仓库的账面库存快照，逐品录入实盘数，完成后按差异(盘盈/盘亏)过账到 inventory。
-- 盘点单主表带 owner；明细表 stock_take_items 沿用「明细无 owner 列、靠父单隔离」约定（与 purchase_items 一致）。
CREATE TABLE IF NOT EXISTS stock_takes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  code TEXT NOT NULL,                -- PD-YYYYMMDD-001
  warehouse_id INTEGER NOT NULL,     -- 盘点仓库（单仓盘点；多仓建单时一仓一单、共享 batch_no）
  status TEXT NOT NULL DEFAULT 'draft',  -- draft | counting | reviewing(待复核) | completed | cancelled
  kind TEXT NOT NULL DEFAULT 'full', -- full=全盘 | partial=抽盘/分区
  scope TEXT,                        -- JSON: 抽盘范围 product_id 数组（partial 专用；null=全盘）
  section TEXT,                      -- 分区/库位名（可选）
  batch_no TEXT,                     -- 组单号（多仓一次建单同组共享）
  operator_name TEXT,                -- 盘点人
  reviewer TEXT,                     -- 复核人
  loss_note TEXT,                    -- 整体报损说明
  submitted_at INTEGER,              -- 提交复核时间
  reviewed_by TEXT,                  -- 实际过账复核人
  note TEXT,
  created_at INTEGER NOT NULL,
  completed_at INTEGER,
  FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)
);
CREATE INDEX IF NOT EXISTS idx_st_owner ON stock_takes(owner);
CREATE INDEX IF NOT EXISTS idx_st_status ON stock_takes(owner, status);

-- 盘点明细：建单时快照系统账面数量(expected_qty)，实盘数(counted_qty)录入；差异 = counted - expected
CREATE TABLE IF NOT EXISTS stock_take_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  take_id INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  expected_qty REAL DEFAULT 0,       -- 建单时系统账面数量
  counted_qty REAL DEFAULT NULL,     -- 实盘数量（NULL=未盘）
  loss_reason TEXT,                  -- 盘亏报损原因（破损/丢失/过期/录入错等）
  rack_code TEXT,                    -- 该货品库位编码（展示用）
  serial_nos TEXT,                   -- v3.97 差额涉及的整机件（逗号分隔）：盘亏=丢的件(→lost) / 盘盈=找回的件(→instock)
  FOREIGN KEY(take_id) REFERENCES stock_takes(id),
  FOREIGN KEY(product_id) REFERENCES products(id)
);
CREATE INDEX IF NOT EXISTS idx_sti_take ON stock_take_items(take_id);
CREATE INDEX IF NOT EXISTS idx_sti_prod ON stock_take_items(product_id);

-- 电子单据分享：出库方生成短链 + token，邀请客户/经手/复核三方在线签字
-- owner=出库账套 workspace_id；token_raw 只在创建瞬间回明文给生成者；DB 只存 hash 防泄漏
CREATE TABLE IF NOT EXISTS shared_docs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,                -- 出库账套 workspace_id
  order_kind TEXT NOT NULL,              -- sales / purchases
  order_id INTEGER NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,       -- SHA-256(raw_token)
  note TEXT,                             -- 生成时备注（可选）
  created_by INTEGER,                    -- 创建人 user_id
  created_at INTEGER NOT NULL,
  revoked INTEGER DEFAULT 0,             -- 1=撤销分享（不删历史签字，便于审计）
  status TEXT DEFAULT 'sent',           -- 流转状态：sent=待签字 / partial=部分签字 / signed=三方已签完成
  expires_at INTEGER                    -- 可选过期时间（NULL=长期有效）
);
CREATE INDEX IF NOT EXISTS idx_sd_owner ON shared_docs(owner);
CREATE INDEX IF NOT EXISTS idx_sd_order ON shared_docs(order_kind, order_id);

-- 三方签字（按角色单一）：customer / handler / reviewer；每角色至多一份最新签字
CREATE TABLE IF NOT EXISTS shared_signatures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  share_id INTEGER NOT NULL,
  role TEXT NOT NULL,                    -- customer | handler | reviewer
  signer_name TEXT NOT NULL,             -- 签字人姓名（自填）
  image_data TEXT NOT NULL,              -- PNG base64（画板签名，控制 < ~80KB）
  signed_at INTEGER NOT NULL,
  ip TEXT,
  UNIQUE(share_id, role),
  FOREIGN KEY(share_id) REFERENCES shared_docs(id)
);
CREATE INDEX IF NOT EXISTS idx_sig_share ON shared_signatures(share_id);

-- 流转事件表：审计与时间线（create / sign / revoke / regen）
CREATE TABLE IF NOT EXISTS shared_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  share_id INTEGER NOT NULL,
  event TEXT NOT NULL,                  -- create | sign | revoke | regen
  role TEXT,                            -- customer | handler | reviewer（sign 事件用）
  actor_name TEXT,                      -- 操作人姓名（内部操作或签字人名）
  detail TEXT,                          -- 事件说明
  created_at INTEGER NOT NULL,
  ip TEXT,
  FOREIGN KEY(share_id) REFERENCES shared_docs(id)
);
CREATE INDEX IF NOT EXISTS idx_sev_share ON shared_events(share_id);
CREATE INDEX IF NOT EXISTS idx_sev_time ON shared_events(share_id, created_at);

-- 销售退货单：从已确认销售单原单红冲发起，确认后回补库存 + 冲减应收 + 回冲毛利
CREATE TABLE IF NOT EXISTS sales_returns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  code TEXT NOT NULL,                -- RT-YYYYMMDD-001
  source_sale_id INTEGER,            -- 原销售单（可空：支持直接退货）
  customer_id INTEGER,
  warehouse_id INTEGER NOT NULL,     -- 退回仓库
  status TEXT DEFAULT 'draft',       -- draft | confirmed | cancelled
  total REAL DEFAULT 0,              -- 退货商品金额（应退客户/冲减应收额）
  refund REAL DEFAULT 0,             -- 实际退款金额（已通过退款登记核销，<=total）
  reason TEXT,                       -- 退货原因（质量问题/拒收/多发/其他）
  note TEXT,
  created_at INTEGER NOT NULL,
  confirmed_at INTEGER,
  created_by INTEGER,
  FOREIGN KEY(customer_id) REFERENCES customers(id),
  FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)
);
CREATE INDEX IF NOT EXISTS idx_sr_owner ON sales_returns(owner);
CREATE INDEX IF NOT EXISTS idx_sr_src ON sales_returns(source_sale_id);
CREATE INDEX IF NOT EXISTS idx_sr_customer ON sales_returns(customer_id);
CREATE INDEX IF NOT EXISTS idx_sr_status ON sales_returns(status);

-- 退货明细：qty 为正（回补数量）；cost 取原出库成本用于毛利回冲
CREATE TABLE IF NOT EXISTS sales_return_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  return_id INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  qty REAL NOT NULL,
  price REAL DEFAULT 0,              -- 退货单价（通常=原销售单价）
  cost REAL DEFAULT 0,               -- 原出库单位成本
  src_item_id INTEGER,               -- 关联原 sales_items 行（溯源）
  serial_nos TEXT,                   -- v3.93 退回的逐件序列号（逗号分隔，经 normSerialList 归一）
  FOREIGN KEY(return_id) REFERENCES sales_returns(id),
  FOREIGN KEY(product_id) REFERENCES products(id)
);
CREATE INDEX IF NOT EXISTS idx_sritem_ret ON sales_return_items(return_id);

-- ========== 销售价目表（价格带 v1.6）==========
-- 价格等级/价格带（零售/批发/代理A…）：客户绑定某等级后，开单按其等级价自动带价；未设档价则回落默认售价 sale_price。
CREATE TABLE IF NOT EXISTS price_tiers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  name TEXT NOT NULL,               -- 等级名（如：零售/批发/代理A/代理B）
  sort INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE(owner, name)
);
CREATE INDEX IF NOT EXISTS idx_pt_owner ON price_tiers(owner);

-- 每商品每价格带的档价：缺省时回落 products.sale_price；UNIQUE 防重复设价
CREATE TABLE IF NOT EXISTS product_prices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  tier_id INTEGER NOT NULL,
  price REAL DEFAULT 0,
  UNIQUE(owner, product_id, tier_id),
  FOREIGN KEY(product_id) REFERENCES products(id),
  FOREIGN KEY(tier_id) REFERENCES price_tiers(id)
);
CREATE INDEX IF NOT EXISTS idx_pp_owner ON product_prices(owner);
CREATE INDEX IF NOT EXISTS idx_pp_prod ON product_prices(product_id);
CREATE INDEX IF NOT EXISTS idx_pp_tier ON product_prices(tier_id);

-- ========== 采购退货 / 进货退货（v1.7）==========
-- 镜像销售退货：把不合格/多发/错发的货退回供应商。确认时扣减仓库库存(type='purchase_return' 负向)。
-- 主表带 owner；明细表 purchase_return_items 沿用「明细无 owner、靠父单隔离」约定。
CREATE TABLE IF NOT EXISTS purchase_returns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  code TEXT NOT NULL,                -- PRT-YYYYMMDD-001
  source_purchase_id INTEGER,        -- 原采购单（可空：支持直接退货）
  supplier_id INTEGER,
  warehouse_id INTEGER NOT NULL,     -- 退货出库仓
  status TEXT DEFAULT 'draft',       -- draft | confirmed | cancelled
  total REAL DEFAULT 0,              -- 退货商品金额（应退货款/冲减应付额）
  refund REAL DEFAULT 0,             -- 实际退款金额(供应商退回，<=total)
  reason TEXT,                       -- 退货原因（质量问题/退换/多发/其他）
  note TEXT,
  created_at INTEGER NOT NULL,
  confirmed_at INTEGER,
  created_by INTEGER,
  FOREIGN KEY(supplier_id) REFERENCES suppliers(id),
  FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)
);
CREATE INDEX IF NOT EXISTS idx_pr_owner ON purchase_returns(owner);
CREATE INDEX IF NOT EXISTS idx_pr_src ON purchase_returns(source_purchase_id);
CREATE INDEX IF NOT EXISTS idx_pr_supplier ON purchase_returns(supplier_id);
CREATE INDEX IF NOT EXISTS idx_pr_status ON purchase_returns(status);

-- 退货明细：qty 为正（退回数量），price=原采购单价
CREATE TABLE IF NOT EXISTS purchase_return_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  return_id INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  qty REAL NOT NULL,
  price REAL DEFAULT 0,              -- 退货单价（通常=原采购单价）
  src_item_id INTEGER,               -- 关联原 purchase_items 行（溯源）
  serial_nos TEXT,                   -- v3.93 退厂的逐件序列号（逗号分隔，经 normSerialList 归一）
  FOREIGN KEY(return_id) REFERENCES purchase_returns(id),
  FOREIGN KEY(product_id) REFERENCES products(id)
);
CREATE INDEX IF NOT EXISTS idx_pritem_ret ON purchase_return_items(return_id);

-- ========== 往来对账单 / 对账门户（v1.9）==========
-- 出库方为某客户/供应商生成对账短链，对方免登录打开即见自己账上的往来明细与结余，可打印/导出。
-- party_kind: customer(客户-应收) | supplier(供应商-应付)；party_id 指向对应表。
CREATE TABLE IF NOT EXISTS statement_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  party_kind TEXT NOT NULL,           -- customer | supplier
  party_id INTEGER NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,    -- SHA-256(raw_token)
  note TEXT,
  created_by INTEGER,
  created_at INTEGER NOT NULL,
  revoked INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_sl_owner ON statement_links(owner);
CREATE INDEX IF NOT EXISTS idx_sl_party ON statement_links(party_kind, party_id);

-- ========== 3D货架 / 库位（v2.2）==========
-- 每个(仓库×货品)一个物理货位。zone=货架区字母; row=排号; col=该排内列位; level=层号(1底层)。
-- rack_code 展示形如 A-2-1-3 (区-排-列-层)。自动排布 + 手动可调。
CREATE TABLE IF NOT EXISTS racks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  warehouse_id INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  zone TEXT DEFAULT 'A',
  row INTEGER DEFAULT 1,
  col INTEGER DEFAULT 1,
  level INTEGER DEFAULT 1,
  label TEXT,                               -- 货位别名(如「整机重件区」)
  capacity REAL NOT NULL DEFAULT 0,         -- 容量上限(0=不限)
  status TEXT NOT NULL DEFAULT 'normal',    -- normal 正常 / disabled 停用
  note TEXT,                                -- 现场备注
  UNIQUE(owner, warehouse_id, product_id),
  FOREIGN KEY(warehouse_id) REFERENCES warehouses(id),
  FOREIGN KEY(product_id) REFERENCES products(id)
);
CREATE INDEX IF NOT EXISTS idx_racks_wh ON racks(owner, warehouse_id);
CREATE INDEX IF NOT EXISTS idx_racks_status ON racks(owner, status);
CREATE INDEX IF NOT EXISTS idx_racks_owner_wh ON racks(owner, warehouse_id);
CREATE INDEX IF NOT EXISTS idx_racks_prod ON racks(product_id);

-- ========== 批次与保质期（v3.0）==========
-- 商品 track_batch=1 时启用：采购入库按批号建批，销售出库按到期日升序(FEFO)自动扣批，批次流水可追溯。
CREATE TABLE IF NOT EXISTS product_batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  warehouse_id INTEGER NOT NULL,
  batch_no TEXT NOT NULL DEFAULT '',
  produced_at TEXT,             -- 生产日期 YYYY-MM-DD
  expire_at TEXT,               -- 到期日期 YYYY-MM-DD
  qty REAL NOT NULL DEFAULT 0,  -- 批次剩余数量（基准单位）
  cost REAL NOT NULL DEFAULT 0, -- 批次单位成本
  status INTEGER NOT NULL DEFAULT 1,  -- 1=正常 0=冻结（禁止出库）
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY(product_id) REFERENCES products(id),
  FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)
);
CREATE INDEX IF NOT EXISTS idx_bat_owner ON product_batches(owner);
CREATE INDEX IF NOT EXISTS idx_bat_prod ON product_batches(owner, product_id);
CREATE INDEX IF NOT EXISTS idx_bat_wh ON product_batches(owner, warehouse_id);
CREATE INDEX IF NOT EXISTS idx_bat_exp ON product_batches(owner, expire_at);

-- 批次流水：正=入批 负=出批，ref_type/ref_id 指回单据，用于「某批货卖给了谁」追溯
CREATE TABLE IF NOT EXISTS batch_moves (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  batch_id INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  warehouse_id INTEGER NOT NULL,
  qty_change REAL NOT NULL,
  ref_type TEXT NOT NULL DEFAULT '',
  ref_id INTEGER,
  created_at INTEGER NOT NULL,
  FOREIGN KEY(batch_id) REFERENCES product_batches(id)
);
CREATE INDEX IF NOT EXISTS idx_bm_owner ON batch_moves(owner);
CREATE INDEX IF NOT EXISTS idx_bm_batch ON batch_moves(batch_id);
CREATE INDEX IF NOT EXISTS idx_bm_ref ON batch_moves(owner, ref_type, ref_id);

-- ================= 工程机械行业扩展（v3.0） =================
-- 面向工程机械配件/整机/售后场景：机型主数据、配件-机型适配、整机机号档案、售后工单领料。

-- 1) 机型字典（整机型号主数据，如 ZE215E 挖掘机）
CREATE TABLE IF NOT EXISTS machine_models (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  name TEXT NOT NULL,              -- 型号名，如 ZE215E
  brand TEXT DEFAULT '中联重科',
  mtype TEXT,                      -- 设备类型：挖掘机/起重机/混凝土/铲运/桩工/其他
  category_id INTEGER,             -- 可选归类到分类
  spec TEXT,
  note TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE(owner, name),
  FOREIGN KEY(category_id) REFERENCES categories(id)
);

-- 2) 配件-机型适配（多对多：某配件适用哪些机型 + 标准单台用量）
CREATE TABLE IF NOT EXISTS product_model_fit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  model_id INTEGER NOT NULL,
  std_qty REAL DEFAULT 1,          -- 标准单台用量
  created_at INTEGER NOT NULL,
  UNIQUE(owner, product_id, model_id),
  FOREIGN KEY(product_id) REFERENCES products(id),
  FOREIGN KEY(model_id) REFERENCES machine_models(id)
);
CREATE INDEX IF NOT EXISTS idx_pmf_prod ON product_model_fit(owner, product_id);
CREATE INDEX IF NOT EXISTS idx_pmf_model ON product_model_fit(owner, model_id);

-- 3) 整机档案（机号追踪：一机一档案，可追去向与维修史）
CREATE TABLE IF NOT EXISTS machines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  machine_no TEXT NOT NULL,        -- 机号/机器编号（唯一）
  chassis_no TEXT,                 -- 底盘号
  engine_no TEXT,                  -- 发动机号
  model_id INTEGER,                -- 机型
  mtype TEXT,                      -- 设备类型冗余（便于按类型筛）
  year TEXT,                       -- 出厂年份
  sale_date TEXT,                  -- 销售/交付日期
  customer_id INTEGER,             -- 现持有客户（在售=null）
  status TEXT DEFAULT 'instock',   -- instock在库 | sold已售 | warranty保修 | retired报废
  warehouse_id INTEGER,            -- 整机所在仓（在库时）
  sold_sale_id INTEGER,            -- 经哪张销售单售出(sales_orders.id)，供取消回退与溯源
  sold_price REAL,                 -- 成交价（整机销售单该行单价）
  note TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE(owner, machine_no),
  FOREIGN KEY(model_id) REFERENCES machine_models(id),
  FOREIGN KEY(customer_id) REFERENCES customers(id),
  FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)
);
CREATE INDEX IF NOT EXISTS idx_mach_owner ON machines(owner);
CREATE INDEX IF NOT EXISTS idx_mach_model ON machines(owner, model_id);
CREATE INDEX IF NOT EXISTS idx_mach_status ON machines(owner, status);

-- 4) 售后工单（进厂保养/维修：领配件出库 + 工时费，关联客户与整机）
CREATE TABLE IF NOT EXISTS service_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  code TEXT NOT NULL,              -- WO-YYYYMMDD-001
  customer_id INTEGER,
  machine_id INTEGER,              -- 关联整机档案
  stype TEXT DEFAULT 'repair',     -- repair维修 | maintain保养 | warranty索赔 | other
  fault_desc TEXT,                 -- 故障/服务内容描述
  warehouse_id INTEGER NOT NULL,   -- 领料仓库
  parts_total REAL DEFAULT 0,      -- 配件金额合计
  labor_fee REAL DEFAULT 0,        -- 工时费
  discount REAL DEFAULT 0,
  total REAL DEFAULT 0,            -- 应付 = parts_total + labor_fee - discount
  status TEXT DEFAULT 'open',      -- open待修 | progress维修中 | settle待结算 | done已完工 | cancelled已取消
  tech TEXT,                       -- 维修技师
  settle INTEGER DEFAULT 0,        -- 已结算金额
  note TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY(customer_id) REFERENCES customers(id),
  FOREIGN KEY(machine_id) REFERENCES machines(id),
  FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)
);
CREATE INDEX IF NOT EXISTS idx_so_owner ON service_orders(owner);
CREATE INDEX IF NOT EXISTS idx_so_machine ON service_orders(owner, machine_id);
CREATE INDEX IF NOT EXISTS idx_so_status ON service_orders(owner, status);

-- 5) 工单领料明细（配件出库行）
CREATE TABLE IF NOT EXISTS service_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  qty REAL NOT NULL,               -- 领用数量
  price REAL DEFAULT 0,            -- 领料单价（售价口径）
  cost REAL DEFAULT 0,             -- 出库成本
  note TEXT,
  FOREIGN KEY(order_id) REFERENCES service_orders(id),
  FOREIGN KEY(product_id) REFERENCES products(id)
);
CREATE INDEX IF NOT EXISTS idx_si_order ON service_items(order_id);

-- 6) 仓库加网点层级与库位编码（中心库/服务站）
ALTER TABLE warehouses ADD COLUMN kind TEXT DEFAULT 'plain';   -- plain通用 | center中心库 | site服务站
ALTER TABLE warehouses ADD COLUMN code TEXT;                    -- 库位前缀编码，如 A01 / B02
ALTER TABLE warehouses ADD COLUMN parent_id INTEGER;            -- 上级中心库（站点挂中心库下）


-- 7) OE 互换件：配件-可互换替代（双向边；连通分量=互换组）
CREATE TABLE IF NOT EXISTS interchangeables (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  alt_product_id INTEGER NOT NULL,
  note TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE(owner, product_id, alt_product_id),
  FOREIGN KEY(product_id) REFERENCES products(id),
  FOREIGN KEY(alt_product_id) REFERENCES products(id)
);
CREATE INDEX IF NOT EXISTS idx_ie_owner_pid ON interchangeables(owner, product_id);
CREATE INDEX IF NOT EXISTS idx_ie_owner_alt ON interchangeables(owner, alt_product_id);

-- 8) 用户偏好（外观主题等多端同步设置；用户级，不随账套切换变化）
CREATE TABLE IF NOT EXISTS user_prefs (
  user_id    INTEGER PRIMARY KEY,
  theme      TEXT NOT NULL DEFAULT 'auto',  -- auto|dark|ocean|sunrise|forest|graphite|indigo|rose|contrast
  updated_at INTEGER NOT NULL
);

-- 9) 账套级 KV 设置（016：电子签字角色开关等通用设置）
CREATE TABLE IF NOT EXISTS workspace_settings (
  owner INTEGER NOT NULL,
  key   TEXT    NOT NULL,
  value TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(owner, key)
);
CREATE INDEX IF NOT EXISTS idx_ws_settings_owner ON workspace_settings(owner);

-- 10) 盘点差异报告固化（016：盘点过账自动生成，可历史追溯/打印）
CREATE TABLE IF NOT EXISTS stock_take_reports (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  owner         INTEGER NOT NULL,
  stock_take_id INTEGER NOT NULL,
  report_no     TEXT,
  total_items   INTEGER DEFAULT 0,
  diff_items    INTEGER DEFAULT 0,
  gain_qty      REAL    DEFAULT 0,
  gain_amount   REAL    DEFAULT 0,
  loss_qty      REAL    DEFAULT 0,
  loss_amount   REAL    DEFAULT 0,
  adj_qty       REAL    DEFAULT 0,
  adj_amount    REAL    DEFAULT 0,
  reason_breakdown TEXT,
  created_at    INTEGER NOT NULL,
  generated_by  TEXT,
  FOREIGN KEY(stock_take_id) REFERENCES stock_takes(id)
);
CREATE INDEX IF NOT EXISTS idx_str_owner ON stock_take_reports(owner);
CREATE INDEX IF NOT EXISTS idx_str_st   ON stock_take_reports(stock_take_id);

-- 11) 自定义角色（owner 可建角色并配权限矩阵；内置角色保留 key 语义）
CREATE TABLE IF NOT EXISTS rbac_roles (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  owner      INTEGER NOT NULL,              -- 账套
  role_key   TEXT    NOT NULL,              -- 预置: owner/admin/operator/viewer;自定义: user定义
  name       TEXT    NOT NULL,              -- 显示名
  builtin    INTEGER DEFAULT 0,
  scope      TEXT    DEFAULT 'all',
  active     INTEGER DEFAULT 1,
  created_at INTEGER NOT NULL,
  UNIQUE(owner, role_key)
);
CREATE INDEX IF NOT EXISTS idx_rr_owner ON rbac_roles(owner);

-- 12) 角色→模块动作 权限位
CREATE TABLE IF NOT EXISTS rbac_perms (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  owner      INTEGER NOT NULL,
  role_key   TEXT    NOT NULL,
  module     TEXT    NOT NULL,
  actions    TEXT    DEFAULT '',
  updated_at INTEGER NOT NULL,
  UNIQUE(owner, role_key, module)
);
CREATE INDEX IF NOT EXISTS idx_rp_owner ON rbac_perms(owner, role_key);

-- 13) 部门（树形）
CREATE TABLE IF NOT EXISTS departments (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  owner      INTEGER NOT NULL,
  name       TEXT    NOT NULL,
  parent_id  INTEGER DEFAULT 0,
  leader_id  INTEGER,
  sort       INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE(owner, parent_id, name)
);
CREATE INDEX IF NOT EXISTS idx_dept_owner ON departments(owner);

-- 14) 岗位字典
CREATE TABLE IF NOT EXISTS positions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  owner      INTEGER NOT NULL,
  name       TEXT    NOT NULL,
  category   TEXT    DEFAULT '管理',
  created_at INTEGER NOT NULL,
  UNIQUE(owner, name)
);
CREATE INDEX IF NOT EXISTS idx_pos_owner ON positions(owner);

-- 15) 员工档案（HR 花名册）
CREATE TABLE IF NOT EXISTS employees (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  owner       INTEGER NOT NULL,
  emp_no      TEXT,
  name        TEXT    NOT NULL,
  gender      TEXT    DEFAULT '',
  phone       TEXT    DEFAULT '',
  email       TEXT    DEFAULT '',
  department_id INTEGER,
  position_id INTEGER,
  hire_date   INTEGER,
  birthday    INTEGER,
  id_number   TEXT    DEFAULT '',
  address     TEXT    DEFAULT '',
  user_id     INTEGER,
  employee_status TEXT DEFAULT 'active',
  avatar_key  TEXT    DEFAULT '',   -- 头像(上传至R2的key)
  remark      TEXT    DEFAULT '',
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_emp_owner   ON employees(owner);
CREATE INDEX IF NOT EXISTS idx_emp_dept    ON employees(owner, department_id);
CREATE INDEX IF NOT EXISTS idx_emp_status  ON employees(owner, employee_status);
CREATE INDEX IF NOT EXISTS idx_emp_user    ON employees(user_id);

-- ========== 服务工单全流程（v3.21） ==========
-- 工单领料 → 退库/转销 → 财务核销开票 → 工时/配件提成 → 工单完成
-- 分区 19)

-- 19.1) 工单主表扩展：技师/领料人选员工、开票/提成进度
--   tech_emp_id   维修技师(employees.id)；tech 保留姓名快照(从员工选也写回)
--   receiver_emp_id 领料人(employees.id, 到仓领料人)；receiver_name 姓名快照
--   invoiced_amt  该工单已开票金额累计(发票台账累加)
--   commission_done 是否已完成提成结算(1/0)
ALTER TABLE service_orders ADD COLUMN tech_emp_id     INTEGER;
ALTER TABLE service_orders ADD COLUMN receiver_emp_id INTEGER;
ALTER TABLE service_orders ADD COLUMN receiver_name   TEXT DEFAULT '';
ALTER TABLE service_orders ADD COLUMN invoiced_amt    REAL DEFAULT 0;
ALTER TABLE service_orders ADD COLUMN commission_done INTEGER DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_so_tech_emp   ON service_orders(tech_emp_id);
CREATE INDEX IF NOT EXISTS idx_so_recv_emp   ON service_orders(receiver_emp_id);

-- 19.2) 工单领料明细行扩展：单行领出/退库/转销进度
--   issued_qty   已实际领出数(从仓库扣料)；qty 为开单预算/领用总数，issued 可能分批
--   returned_qty 已退库回仓数
--   transfer_qty 已转销数(生成对客户销售单并扣销)
--   不变量: issued_qty = returned_qty + transfer_qty + (仍在工单耗用/待定数)
--   库存口径: 扣料 = qty(领出)；退库回补 = returned_qty；转销 = 销售单另行扣销且冲工单
ALTER TABLE service_items ADD COLUMN issued_qty    REAL DEFAULT 0;
ALTER TABLE service_items ADD COLUMN returned_qty  REAL DEFAULT 0;
ALTER TABLE service_items ADD COLUMN transfer_qty  REAL DEFAULT 0;

-- 19.3) 工单物料动作流水（领料/退库/转销 每笔审计，供冲销与对账）
CREATE TABLE IF NOT EXISTS service_material_flows (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  order_id INTEGER NOT NULL,
  item_id INTEGER,                -- service_items.id(可空，兼容整单领料)
  product_id INTEGER NOT NULL,
  flow_type TEXT NOT NULL,        -- pick领出 | return退库 | transfer_sale转销 | refund冲正
  qty REAL NOT NULL,              -- 本笔数量(正数)
  price REAL DEFAULT 0,           -- 售价口径快照
  cost REAL DEFAULT 0,            -- 成本口径快照
  sale_id INTEGER,                -- 转销生成的 sales_orders.id
  ref_type TEXT,                  -- service领料 | service_return退库 | transfer转销(联动销售单) 用于对应 stock_logs
  operator TEXT DEFAULT '',
  note TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY(order_id) REFERENCES service_orders(id),
  FOREIGN KEY(product_id) REFERENCES products(id)
);
CREATE INDEX IF NOT EXISTS idx_smf_order ON service_material_flows(order_id);
CREATE INDEX IF NOT EXISTS idx_smf_item  ON service_material_flows(item_id);
CREATE INDEX IF NOT EXISTS idx_smf_owner ON service_material_flows(owner, flow_type);

-- 19.4) 发票台账（工单/销售 收款后可开票；amount 可拆 配件+工时）
CREATE TABLE IF NOT EXISTS invoices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  code TEXT NOT NULL,             -- INV-YYYYMMDD-001
  order_kind TEXT,                -- sale | service
  order_id INTEGER NOT NULL,
  order_code TEXT,                -- 冗余原单号便于对账展示
  party_id INTEGER,               -- customer_id
  customer_name TEXT,
  invoice_type TEXT DEFAULT '普通发票', -- 普通发票/增值税专用发票/电子发票/收据
  amount REAL NOT NULL,           -- 开票金额
  parts_amt REAL DEFAULT 0,       -- 配件金额(service 拆分)
  labor_amt REAL DEFAULT 0,       -- 工时金额(service 拆分)
  status TEXT DEFAULT 'issued',   -- issued已开具 | void已作废（票据状态；核销状态由 settled_amt 派生）
  note TEXT,
  created_at INTEGER NOT NULL,
  void_at INTEGER,
  -- ---- v3.46 发票核销：票面信息 + 核销进度（迁移 028）----
  direction TEXT NOT NULL DEFAULT 'out',        -- out销项(开给客户) | in进项(供应商开给我)
  party_kind TEXT NOT NULL DEFAULT 'customer',  -- customer | supplier
  invoice_no TEXT NOT NULL DEFAULT '',          -- 发票号码（税控号码）
  invoice_date TEXT,                            -- 开票日期 YYYY-MM-DD
  due_date TEXT,                                -- 约定回款/付款到期日
  tax_rate REAL NOT NULL DEFAULT 0,             -- 税率 %
  tax_amt REAL NOT NULL DEFAULT 0,              -- 税额
  settled_amt REAL NOT NULL DEFAULT 0,          -- 已核销金额（= Σ 有效核销流水）
  settled_at INTEGER,                           -- 首次结清时间
  source TEXT NOT NULL DEFAULT 'order',         -- order由单据开票 | manual手工登记
  void_reason TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_inv_owner ON invoices(owner);
CREATE INDEX IF NOT EXISTS idx_inv_order ON invoices(order_kind, order_id);
CREATE INDEX IF NOT EXISTS idx_inv_status ON invoices(owner, status);
CREATE INDEX IF NOT EXISTS idx_invoices_owner_dir ON invoices(owner, direction, status);

-- 19.4b) 发票核销流水（v3.46）：一条流水 = 一笔认领金额，可勾稽收付款单；反核销置 voided=1 留痕
CREATE TABLE IF NOT EXISTS invoice_settlements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  invoice_id INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT 'manual',     -- receipt收款核销 | payment付款核销 | offset冲抵 | manual手工
  ref_kind TEXT NOT NULL DEFAULT '',       -- sale | service | purchase | ''
  ref_id INTEGER,
  ref_code TEXT NOT NULL DEFAULT '',
  payment_id INTEGER,                      -- 关联 payments.id（空=纯手工核销）
  amount REAL NOT NULL DEFAULT 0,
  method TEXT NOT NULL DEFAULT '银行转账',
  note TEXT NOT NULL DEFAULT '',
  operator_user_id INTEGER,
  operator_name TEXT NOT NULL DEFAULT '',
  voided INTEGER NOT NULL DEFAULT 0,
  voided_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_invsettle_owner_invoice ON invoice_settlements(owner, invoice_id);
CREATE INDEX IF NOT EXISTS idx_invsettle_owner_time ON invoice_settlements(owner, created_at);

-- 19.5) 工时/配件提成
CREATE TABLE IF NOT EXISTS service_commissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  order_id INTEGER NOT NULL,
  tech TEXT,                      -- 技师姓名快照
  tech_emp_id INTEGER,            -- 技师 employees.id
  labor_base REAL DEFAULT 0,      -- 工时费基数
  labor_rate REAL DEFAULT 30,     -- 工时提成 %
  labor_comm REAL DEFAULT 0,      -- 工时提成额 = labor_base×rate/100
  parts_profit_base REAL DEFAULT 0, -- 配件毛利基数(Σ qty×(price-cost))
  parts_rate REAL DEFAULT 10,     -- 配件毛利提成 %
  parts_comm REAL DEFAULT 0,      -- 配件提成额
  total REAL DEFAULT 0,           -- 提成合计
  status TEXT DEFAULT 'calc',     -- calc已计提 | paid已发放
  note TEXT,
  created_at INTEGER NOT NULL,
  settled_at INTEGER,
  FOREIGN KEY(order_id) REFERENCES service_orders(id)
);
CREATE INDEX IF NOT EXISTS idx_sc_order ON service_commissions(order_id);
CREATE INDEX IF NOT EXISTS idx_sc_tech ON service_commissions(owner, tech_emp_id);

-- ========== 会计凭证与总账（v3.25） ==========
-- 目标：把已有业务流（销售/采购/退货/收付款/费用/工资）沉淀为会计凭证，产出试算平衡、
-- 科目余额表、明细账、资产负债表雏形。采用「科目表 + 凭证主表 + 分录明细表」三段式。

-- ---------- 会计科目表 ----------
-- 类别：asset 资产 / liability 负债 / equity 所有者权益 / cost 成本 / profit 损益
-- dir ：借 debit / 贷 credit（该科目的「增加方向」）
-- is_leaf：1=明细科目(可挂分录)，0=汇总科目(仅用于报表汇总)
CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,                -- workspace_id（多账套隔离，SQL 必带 owner=?）
  code TEXT NOT NULL,                    -- 科目编码 如 1001 / 1122 / 6001
  name TEXT NOT NULL,                    -- 科目名称 如 库存现金 / 应收账款 / 主营业务收入
  category TEXT NOT NULL DEFAULT 'asset',-- asset|liability|equity|cost|profit
  dir TEXT NOT NULL DEFAULT 'debit',     -- debit|credit（增加方向）
  parent_id INTEGER,                     -- 上级科目 id（可空）
  is_leaf INTEGER NOT NULL DEFAULT 1,    -- 1=明细科目
  init_balance REAL NOT NULL DEFAULT 0,  -- 期初余额（按 dir 方向的正数）
  remark TEXT,
  disabled INTEGER NOT NULL DEFAULT 0,   -- 1=停用
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_acc_owner ON accounts(owner);
CREATE INDEX IF NOT EXISTS idx_acc_owner_code ON accounts(owner, code);
CREATE INDEX IF NOT EXISTS idx_acc_owner_cat ON accounts(owner, category);
CREATE UNIQUE INDEX IF NOT EXISTS uq_acc_owner_code ON accounts(owner, code);

-- ---------- 会计凭证主表 ----------
-- status：draft 草稿 / posted 已过账（不可改）/ void 已作废
-- source：manual 手工录入 / sale 销售 / purchase 采购 / receive 收款 / pay 付款 / expense 费用 / payroll 工资 / auto 系统自动
CREATE TABLE IF NOT EXISTS vouchers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  code TEXT NOT NULL,                    -- 凭证号 记-YYYYMM-001
  vdate INTEGER NOT NULL,                -- 凭证日期（业务发生日，timestamp）
  period TEXT NOT NULL,                  -- 会计期间 YYYY-MM（便于按月出表）
  summary TEXT,                          -- 凭证摘要（分录可各自覆盖）
  source TEXT NOT NULL DEFAULT 'manual', -- 来源
  ref_kind TEXT,                         -- 关联单据类型 sale|purchase|payment|expense|...
  ref_id INTEGER,                        -- 关联单据 id
  attachments INTEGER NOT NULL DEFAULT 0,-- 附件张数
  status TEXT NOT NULL DEFAULT 'draft',  -- draft|posted|void
  maker_user_id INTEGER,                 -- 制单人
  maker_name TEXT,
  poster_user_id INTEGER,                -- 过账人
  poster_name TEXT,
  posted_at INTEGER,
  voided_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_vch_owner ON vouchers(owner);
CREATE INDEX IF NOT EXISTS idx_vch_owner_period ON vouchers(owner, period);
CREATE INDEX IF NOT EXISTS idx_vch_owner_status ON vouchers(owner, status);
CREATE INDEX IF NOT EXISTS idx_vch_ref ON vouchers(owner, ref_kind, ref_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_vch_owner_code ON vouchers(owner, code);

-- ---------- 凭证分录明细 ----------
-- 借贷：同一凭证内 Σdebit == Σcredit（后端强制校验，不平不许保存/过账）
-- 辅助核算：party_id 往来单位（客户/供应商），可空
CREATE TABLE IF NOT EXISTS voucher_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  voucher_id INTEGER NOT NULL,           -- 父凭证（明细无 owner，靠父单隔离，沿用既有约定）
  account_id INTEGER NOT NULL,           -- 科目
  summary TEXT,                          -- 分录摘要（空则取主表 summary）
  debit REAL NOT NULL DEFAULT 0,         -- 借方金额
  credit REAL NOT NULL DEFAULT 0,        -- 贷方金额
  party_id INTEGER,                      -- 辅助核算：往来单位
  sort_no INTEGER NOT NULL DEFAULT 0     -- 行序
);
CREATE INDEX IF NOT EXISTS idx_ve_voucher ON voucher_entries(voucher_id);
CREATE INDEX IF NOT EXISTS idx_ve_account ON voucher_entries(account_id);
CREATE INDEX IF NOT EXISTS idx_ve_party ON voucher_entries(party_id);

-- ---------- 单据打印审计流水（v3.32） ----------
-- 目标：单据每次打印除了自增 print_count，同时落一条 print_logs，记录「谁在何时打印过」，
-- 供对账留痕与追溯 —— 单据详情抽屉新增「打印记录」区块。
CREATE TABLE IF NOT EXISTS print_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner TEXT NOT NULL,
  ref_type TEXT NOT NULL,
  ref_id INTEGER NOT NULL,
  printed_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
  operator_id TEXT DEFAULT '',
  operator TEXT DEFAULT '',
  note TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_print_logs_ref ON print_logs(owner, ref_type, ref_id);

-- ========== 名称别名自学习（v3.43）==========
-- 「一句话开单」里老板口述的名字（如「滤芯」）与账套内真实档案（如「液压滤芯」）
-- 建立映射后，下次同样的口述直接命中，不用再在一堆候选里挑。
CREATE TABLE IF NOT EXISTS name_aliases (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  owner      INTEGER NOT NULL,
  scope      TEXT NOT NULL,      -- product | customer | supplier
  ref_id     INTEGER NOT NULL,   -- 指向 products.id / customers.id / suppliers.id
  alias      TEXT NOT NULL,      -- 归一化口述名（去空白 + 小写）
  raw        TEXT DEFAULT '',    -- 原始口述，仅作留痕
  created_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_name_aliases_uniq ON name_aliases(owner, scope, alias);
CREATE INDEX IF NOT EXISTS idx_name_aliases_ref ON name_aliases(owner, scope, ref_id);

-- ========== 序列号（一物一码）全生命周期追溯（v3.48）==========
-- 配件级追溯：发动机 / 液压泵 / 电控模块等靠批次只能追到「哪一批」，
-- 质保索赔、防伪验真、缺陷召回必须追到「哪一件」。表结构详见迁移
-- schema_migrations/029_serial_tracking.sql。
CREATE TABLE IF NOT EXISTS product_serials (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  owner         INTEGER NOT NULL,
  product_id    INTEGER NOT NULL,
  warehouse_id  INTEGER,
  sn            TEXT NOT NULL,                 -- 规范化值（去空白+大写）
  sn_raw        TEXT NOT NULL DEFAULT '',      -- 原始录入串
  batch_id      INTEGER,
  status        TEXT NOT NULL DEFAULT 'instock', -- instock|sold|installed|service|returned|scrap
  in_ref        TEXT NOT NULL DEFAULT '',
  in_at         INTEGER,
  out_ref       TEXT NOT NULL DEFAULT '',
  out_at        INTEGER,
  party_id      INTEGER,
  party_kind    TEXT NOT NULL DEFAULT '',
  machine_id    INTEGER,
  warranty_months INTEGER NOT NULL DEFAULT 0,
  warranty_until  TEXT,
  cost          REAL,
  note          TEXT NOT NULL DEFAULT '',
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  FOREIGN KEY(product_id) REFERENCES products(id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_serial_owner_sn ON product_serials(owner, sn);
CREATE INDEX IF NOT EXISTS idx_serial_owner_product ON product_serials(owner, product_id, status);
CREATE INDEX IF NOT EXISTS idx_serial_owner_status ON product_serials(owner, status);
CREATE INDEX IF NOT EXISTS idx_serial_owner_warranty ON product_serials(owner, warranty_until);
CREATE INDEX IF NOT EXISTS idx_serial_owner_time ON product_serials(owner, created_at);

CREATE TABLE IF NOT EXISTS serial_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  owner       INTEGER NOT NULL,
  serial_id   INTEGER NOT NULL,
  sn          TEXT NOT NULL,
  etype       TEXT NOT NULL,                   -- register|inbound|outbound|install|uninstall|service|return|scrap|transfer|note
  ref         TEXT NOT NULL DEFAULT '',
  from_status TEXT NOT NULL DEFAULT '',
  to_status   TEXT NOT NULL DEFAULT '',
  warehouse_id INTEGER,
  machine_id  INTEGER,
  party_id    INTEGER,
  actor       TEXT NOT NULL DEFAULT '',
  note        TEXT NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_serev_owner_serial ON serial_events(owner, serial_id, created_at);
CREATE INDEX IF NOT EXISTS idx_serev_owner_sn ON serial_events(owner, sn);
CREATE INDEX IF NOT EXISTS idx_serev_owner_time ON serial_events(owner, created_at);
-- v3.49 单据反查件 / 开单选件
CREATE INDEX IF NOT EXISTS idx_serials_out_ref ON product_serials(owner, out_ref);
CREATE INDEX IF NOT EXISTS idx_serials_in_ref  ON product_serials(owner, in_ref);
CREATE INDEX IF NOT EXISTS idx_serials_pick ON product_serials(owner, product_id, status, warehouse_id);

-- ================= 组装拆卸（v3.70） =================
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
  confirmed_at INTEGER,
  parent_serial_nos TEXT                -- v3.100 父件整机件（逗号分隔）：组装=产出的新件 / 拆卸=被耗用的旧件
);
CREATE INDEX IF NOT EXISTS idx_asm_owner ON assemble_orders(owner);
CREATE INDEX IF NOT EXISTS idx_asm_owner_status ON assemble_orders(owner, status);

CREATE TABLE IF NOT EXISTS assemble_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL,
  owner INTEGER NOT NULL,
  product_id INTEGER NOT NULL,           -- 子件商品
  qty REAL NOT NULL,                     -- 组装消耗 / 拆卸产出数量
  cost_price REAL NOT NULL DEFAULT 0,    -- 确认时的移动加权成本快照
  serial_nos TEXT                        -- v3.100 子件整机件（逗号分隔）：组装=被耗用的旧件 / 拆卸=拆出的新件
);
CREATE INDEX IF NOT EXISTS idx_asm_items_order ON assemble_items(order_id);

-- ================= 日常收入登记（v3.70） =================
CREATE TABLE IF NOT EXISTS incomes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  category TEXT NOT NULL DEFAULT '其他',  -- 租金收入 / 利息收入 / 废品收入 / 其他收入
  amount REAL NOT NULL,
  method TEXT DEFAULT '现金',
  party_id INTEGER,
  note TEXT,
  voided INTEGER DEFAULT 0,
  created_by INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_inc_owner ON incomes(owner);
CREATE INDEX IF NOT EXISTS idx_inc_owner_created ON incomes(owner, created_at);

-- ================= 资金转账登记（v3.70） =================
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

-- ========== v3.71 会员营销（会员档案 + 积分 + 储值 + 优惠券） ==========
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

-- ========== v3.71 借入借出（单据 + 归还回写库存） ==========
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
  serial_nos TEXT DEFAULT '',     -- v3.96 该行在外的序列号（借出/借入，逗号分隔）
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_borrow_items_order ON borrow_items(order_id);

-- ========== 对标智慧商贸补齐外围能力6项（v3.72） ==========
-- 1) 商品套餐/组合销售
CREATE TABLE IF NOT EXISTS combos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  name TEXT NOT NULL,
  price REAL DEFAULT 0,
  note TEXT DEFAULT '',
  status TEXT DEFAULT 'active',
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_combo_owner ON combos(owner);

CREATE TABLE IF NOT EXISTS combo_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  combo_id INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  qty REAL DEFAULT 1,
  created_at INTEGER NOT NULL,
  FOREIGN KEY(combo_id) REFERENCES combos(id)
);
CREATE INDEX IF NOT EXISTS idx_ci_combo ON combo_items(combo_id);

-- 2) 账单分享确认（确认收货/确认收款+留言，回写单据）
CREATE TABLE IF NOT EXISTS share_confirmations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  share_id INTEGER NOT NULL,
  order_kind TEXT NOT NULL,
  order_id INTEGER NOT NULL,
  confirm_type TEXT NOT NULL,       -- receive=确认收货 | receipt=确认收款
  name TEXT DEFAULT '',
  comment TEXT DEFAULT '',
  confirmed_at INTEGER NOT NULL,
  ip TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_sc_order ON share_confirmations(order_kind, order_id);

-- 3) 云打印队列（打印任务记录 + 打印分享码）
CREATE TABLE IF NOT EXISTS print_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  ref_type TEXT NOT NULL,
  ref_id INTEGER NOT NULL,
  doc_code TEXT DEFAULT '',
  status TEXT DEFAULT 'queued',     -- queued | printing | done | failed
  share_token TEXT DEFAULT '',
  created_by INTEGER,
  created_at INTEGER NOT NULL,
  printed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_pt_owner ON print_tasks(owner, status);

-- ========== v3.73 精细运营能力6项（迁移034） ==========

-- 1) 客户专属价目表：客户-商品-专属价 三级维护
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

-- 3) 促销活动管理：满减 / 折扣 / 赠品
CREATE TABLE IF NOT EXISTS promotions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  name TEXT NOT NULL,
  promo_type TEXT NOT NULL,       -- reduction满减 | discount折扣 | gift赠品
  start_at INTEGER,               -- 生效开始（Unix 毫秒）
  end_at INTEGER,                 -- 生效结束
  threshold REAL DEFAULT 0,       -- 门槛金额（满 X 元）
  discount_val REAL DEFAULT 0,    -- reduction=减金额；discount=折扣率(0.85)；gift 不使用
  gift_product_id INTEGER,        -- 赠品商品
  gift_qty REAL DEFAULT 1,        -- 赠品数量
  customer_scope TEXT DEFAULT 'all',   -- all全部 | tier按价格等级 | customer指定客户
  scope_value TEXT DEFAULT '',    -- tier_id 或逗号分隔 customer_id 列表
  status TEXT DEFAULT 'active',   -- active生效 | paused暂停 | ended已结束
  note TEXT DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_promo_owner ON promotions(owner, status);

-- 4) 智能配货：多单合并配货，确认后批量出库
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
  picked_qty REAL DEFAULT 0,      -- 已配货数量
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

-- 5) 操作日志/审计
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

-- ==================== v3.74 运营层能力（迁移035） ====================

-- 6) 经营目标管理：月度目标（销售/毛利/回款）
CREATE TABLE IF NOT EXISTS monthly_goals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  ym TEXT NOT NULL,                     -- 'YYYY-MM' 目标月份
  sale_goal REAL NOT NULL DEFAULT 0,    -- 月度销售目标
  gross_goal REAL NOT NULL DEFAULT 0,   -- 月度毛利目标
  collection_goal REAL NOT NULL DEFAULT 0, -- 月度回款目标
  created_at INTEGER NOT NULL,
  updated_at INTEGER,
  UNIQUE(owner, ym)
);
CREATE INDEX IF NOT EXISTS idx_mg_owner ON monthly_goals(owner, ym);

-- 7) 应收应付到期提醒：催收/催付记录（发票核销台账 due_date + 未核销余额 口径）
CREATE TABLE IF NOT EXISTS collection_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  party_kind TEXT NOT NULL,             -- customer | supplier
  party_id INTEGER NOT NULL,
  party_name TEXT DEFAULT '',
  direction TEXT NOT NULL DEFAULT 'out',-- out应收催收 | in应付催付
  amount REAL NOT NULL DEFAULT 0,       -- 涉及金额
  invoice_id INTEGER,                   -- 关联发票（可空=按单位催收）
  invoice_code TEXT DEFAULT '',
  method TEXT DEFAULT '电话',           -- 电话/微信/上门/短信/其他
  note TEXT DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cr_owner ON collection_records(owner, party_kind, created_at);

-- ========== v3.75 高价值能力6项（迁移036） ==========

-- 1) 商品调价历史：单改 / 批量调价（固定值 / 百分比）均写入价格轨迹，商品详情可查
CREATE TABLE IF NOT EXISTS price_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  field TEXT NOT NULL,                   -- sale_price 售价 | cost_price 进价
  old_price REAL NOT NULL DEFAULT 0,
  new_price REAL NOT NULL DEFAULT 0,
  change_type TEXT NOT NULL DEFAULT 'manual', -- manual单改 | fixed固定值 | percent百分比
  scope TEXT DEFAULT '',                 -- 调价范围描述（分类:XX / 供应商:XX / 全部商品）
  batch_id TEXT DEFAULT '',              -- 批量调价批次标识（同批同值，便于追溯）
  operator_id INTEGER,
  note TEXT DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ph_owner ON price_history(owner, product_id, created_at);

-- 2) 单据附件：采购 / 销售 / 调拨 / 盘点 / 凭证等单据挂附件（复用 R2，单文件≤5MB，图片/PDF）
CREATE TABLE IF NOT EXISTS doc_attachments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  ref_type TEXT NOT NULL,                -- sale | purchase | transfer | stocktake | voucher | invoice | service ...
  ref_id INTEGER NOT NULL,
  file_key TEXT NOT NULL,                -- R2 key（env.FILES）
  file_name TEXT NOT NULL DEFAULT '',
  file_size INTEGER NOT NULL DEFAULT 0,
  mime TEXT DEFAULT '',
  uploaded_by INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_da_ref ON doc_attachments(owner, ref_type, ref_id);

-- ========== v3.76 高价值功能2（迁移037） ==========

-- 1) 单据审批流：当前状态（approval_flows）+ 审批动作历史（approval_logs，随单展示）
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

-- 2) 消息中心：系统消息聚合（预警通知/审批待办/对账单分享/备份结果/单据提醒）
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

-- 3) 常用单据模板：开单模板（模板名+客户+商品明细+优惠）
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

-- 4) 客户关怀计划：关怀记录 + 下次跟进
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

-- 038 单据编号规则（v3.77：按单据类型配置前缀/日期格式/流水位数/仓库标识，新单生效不回溯）
CREATE TABLE IF NOT EXISTS doc_number_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  doc_type TEXT NOT NULL,                -- purchase采购 | sale销售 | stock出入库 | transfer调拨 | stocktake盘点 | payment收付款 | voucher凭证
  prefix TEXT NOT NULL DEFAULT '',       -- 单号前缀（空=沿用系统默认 PR/SA/...）
  date_format TEXT NOT NULL DEFAULT 'YYYYMMDD', -- YYYYMMDD | YYYYMM | YYMMDD | NONE
  seq_digits INTEGER NOT NULL DEFAULT 3, -- 流水位数
  include_wh INTEGER NOT NULL DEFAULT 0, -- 是否含仓库/网点标识
  updated_at INTEGER NOT NULL,
  UNIQUE(owner, doc_type)
);
CREATE INDEX IF NOT EXISTS idx_dnr_owner ON doc_number_rules(owner);

-- 039 供应商报价与比价（v3.78：供应商+商品+报价+有效期+备注；商品详情比价/采购开单参考）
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

-- 039 经营目标拆解-周权重（自动按周拆分；weight 0-100 之和为100）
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

-- 039 经营目标拆解-按人分配（手动把月目标分到员工）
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
