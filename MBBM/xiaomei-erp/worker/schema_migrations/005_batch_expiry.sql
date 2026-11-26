-- 005 · 批次与保质期（v3.0）
-- 设计原则：默认关闭（products.track_batch=0），未启用批次跟踪的商品行为完全不变。
-- 启用后：采购入库按批号建批/增批，销售出库按「到期日升序（FEFO）」自动扣批，全程留批次流水可追溯。

-- 1) 商品侧开关与默认保质期
ALTER TABLE products ADD COLUMN track_batch INTEGER NOT NULL DEFAULT 0;      -- 1=启用批次/效期管理
ALTER TABLE products ADD COLUMN shelf_life_days INTEGER NOT NULL DEFAULT 0;  -- 默认保质期天数（填生产日期时自动推到期日）
ALTER TABLE products ADD COLUMN expire_warn_days INTEGER NOT NULL DEFAULT 30;-- 临期预警提前天数（0=跟随全局30）

-- 2) 批次台账（每 商品+仓库+批号+到期日 一行）
CREATE TABLE IF NOT EXISTS product_batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  warehouse_id INTEGER NOT NULL,
  batch_no TEXT NOT NULL DEFAULT '',
  produced_at TEXT,             -- 生产日期 YYYY-MM-DD
  expire_at TEXT,               -- 到期日期 YYYY-MM-DD
  qty REAL NOT NULL DEFAULT 0,  -- 该批次剩余数量（基准单位）
  cost REAL NOT NULL DEFAULT 0, -- 该批次单位成本
  status INTEGER NOT NULL DEFAULT 1,  -- 1=正常 0=冻结（禁止出库）
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bat_owner ON product_batches(owner);
CREATE INDEX IF NOT EXISTS idx_bat_prod ON product_batches(owner, product_id);
CREATE INDEX IF NOT EXISTS idx_bat_wh ON product_batches(owner, warehouse_id);
CREATE INDEX IF NOT EXISTS idx_bat_exp ON product_batches(owner, expire_at);

-- 3) 批次流水（可追溯：某张销售单卖掉了哪些批号）
CREATE TABLE IF NOT EXISTS batch_moves (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  batch_id INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  warehouse_id INTEGER NOT NULL,
  qty_change REAL NOT NULL,        -- 正=入批 负=出批
  ref_type TEXT NOT NULL DEFAULT '', -- purchase/sale/adjust/init/stocktake/return/transfer
  ref_id INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bm_owner ON batch_moves(owner);
CREATE INDEX IF NOT EXISTS idx_bm_batch ON batch_moves(batch_id);
CREATE INDEX IF NOT EXISTS idx_bm_ref ON batch_moves(owner, ref_type, ref_id);

-- 4) 单据明细携带批次信息
ALTER TABLE purchase_items ADD COLUMN batch_no TEXT NOT NULL DEFAULT '';
ALTER TABLE purchase_items ADD COLUMN produced_at TEXT;
ALTER TABLE purchase_items ADD COLUMN expire_at TEXT;
