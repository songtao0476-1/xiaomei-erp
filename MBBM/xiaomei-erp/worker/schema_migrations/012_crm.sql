-- 迁移012：客户关系管理（CRM）模块（v4.0，档位B）
-- ① 客户档案增强列（来源/行业/区域/等级/信用额度/销售归属人/跟进时间）
ALTER TABLE customers ADD COLUMN source TEXT;
ALTER TABLE customers ADD COLUMN industry TEXT;
ALTER TABLE customers ADD COLUMN region TEXT;
ALTER TABLE customers ADD COLUMN level TEXT DEFAULT 'B';
ALTER TABLE customers ADD COLUMN credit_limit REAL DEFAULT 0;
ALTER TABLE customers ADD COLUMN sales_owner TEXT;
ALTER TABLE customers ADD COLUMN last_contact_at INTEGER;
ALTER TABLE customers ADD COLUMN next_follow_at INTEGER;

-- ② 客户跟进记录
CREATE TABLE IF NOT EXISTS customer_activities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  customer_id INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT 'other',      -- call/visit/wechat/after_sale/other
  content TEXT,
  next_follow_at INTEGER,                   -- 本次跟进预约的下次跟进时间
  created_by INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ca_owner_cus ON customer_activities(owner,customer_id);

-- ③ 线索池
CREATE TABLE IF NOT EXISTS customer_leads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  name TEXT NOT NULL,
  phone TEXT,
  source TEXT,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'new',      -- new/contacting/converted/discarded
  created_at INTEGER NOT NULL,
  created_by INTEGER
);
CREATE INDEX IF NOT EXISTS idx_cl_owner ON customer_leads(owner);

-- ④ 商机（销售漏斗）
CREATE TABLE IF NOT EXISTS customer_opportunities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  customer_id INTEGER,
  name TEXT NOT NULL,
  stage TEXT NOT NULL DEFAULT 'qualify',   -- qualify/analyze/quote/negotiate/won/lost
  amount REAL DEFAULT 0,
  expect_close_at TEXT,                    -- YYYY-MM-DD
  win_rate REAL DEFAULT 0,
  note TEXT,
  created_at INTEGER NOT NULL,
  created_by INTEGER,
  closed_at INTEGER                        -- won/lost 时写时间戳
);
CREATE INDEX IF NOT EXISTS idx_co_owner ON customer_opportunities(owner);
