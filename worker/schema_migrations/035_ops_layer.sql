-- ========== 对标智慧商贸补齐运营层能力6项（v3.74） ==========
-- 1) 信用额度管理：客户/供应商信用额度（0=不限额），销售/采购超限拦截、强制通过留审计
-- 注：customers.credit_limit 已由历史迁移先行加入（034 账期轮），此处仅补 suppliers
ALTER TABLE suppliers ADD COLUMN credit_limit REAL NOT NULL DEFAULT 0;   -- 信用额度（0=不限）

-- 2) 商品启停管理：products.status 为单据生命周期态（draft/confirmed），独立启用列（启停与单据生命周期解耦）
ALTER TABLE products ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1;      -- 1=启用 0=停用（停用不可开单/不可选）

-- 3) 经营目标管理：月度目标（销售/毛利/回款）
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

-- 4) 应收应付到期提醒：催收/催付记录（发票核销台账 due_date + 未核销余额 口径）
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
