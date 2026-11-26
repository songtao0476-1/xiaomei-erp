-- ========== 财务管理（v3.12） ==========
-- 费用单：记录日常开支（房租/工资/水电/运费/营销等），资金流水与经营损益口径纳入费用。
CREATE TABLE IF NOT EXISTS expenses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,               -- workspace_id
  category TEXT NOT NULL DEFAULT '其他', -- 房租/员工工资/水电燃气/物流运费/营销推广/办公用品/维修保养/税费/其他
  amount REAL NOT NULL,
  method TEXT DEFAULT '现金',            -- 现金/微信/支付宝/银行转账/其他
  party_id INTEGER,                     -- 可选：费用往来对象（供应商/客户）
  order_kind TEXT,                      -- 可选：关联单据类型 sale | purchase
  order_id INTEGER,
  note TEXT,
  voided INTEGER DEFAULT 0,             -- 1=已作废/冲销
  created_by INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_exp_owner ON expenses(owner);
CREATE INDEX IF NOT EXISTS idx_exp_owner_created ON expenses(owner, created_at);
CREATE INDEX IF NOT EXISTS idx_exp_party ON expenses(owner, party_id);
