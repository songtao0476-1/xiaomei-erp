-- ============================================================================
-- v3.46 发票核销（用户需求：加入发票的核销功能）
-- ----------------------------------------------------------------------------
-- 在既有发票台账（invoices）上补齐「票面信息 + 核销进度」，并新增核销流水表。
-- 设计要点：
--   · 不改既有列语义：status 仍是 issued|void（票据状态）；核销状态由
--     settled_amt 与 amount 比较实时派生（unsettled / partial / settled），
--     因此历史发票无需回填即可显示「未核销」。
--   · 销项(out) / 进项(in) 双向：out 挂在销售单/服务工单/手工客户票，
--     in 挂在采购单/手工供应商票（party_kind 区分往来单位类型）。
--   · 核销是「票 ↔ 收付款单据」的勾稽：一条核销流水 = 一笔认领金额，
--     可关联 payments.id（收款/付款单）或纯手工核销；支持反核销（voided=1）
--     保留审计痕迹，绝不物理删除。
--   · 作废护栏：只要存在有效核销，发票不允许作废（先反核销），
--     避免「已勾稽的票被作废」造成账实不符。
-- ============================================================================

-- ---------- invoices 补列（每次 ADD 独立成句，便于新库/老库双向兼容）----------
ALTER TABLE invoices ADD COLUMN direction TEXT NOT NULL DEFAULT 'out';
ALTER TABLE invoices ADD COLUMN party_kind TEXT NOT NULL DEFAULT 'customer';
ALTER TABLE invoices ADD COLUMN invoice_no TEXT NOT NULL DEFAULT '';
ALTER TABLE invoices ADD COLUMN invoice_date TEXT;
ALTER TABLE invoices ADD COLUMN due_date TEXT;
ALTER TABLE invoices ADD COLUMN tax_rate REAL NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN tax_amt REAL NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN settled_amt REAL NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN settled_at INTEGER;
ALTER TABLE invoices ADD COLUMN source TEXT NOT NULL DEFAULT 'order';
ALTER TABLE invoices ADD COLUMN void_reason TEXT NOT NULL DEFAULT '';

-- ---------- 核销流水表 ----------
CREATE TABLE IF NOT EXISTS invoice_settlements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,                  -- 账套隔离（D1 用 workspace id 当 owner）
  invoice_id INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT 'manual',     -- receipt收款核销 | payment付款核销 | offset冲抵 | manual手工
  ref_kind TEXT NOT NULL DEFAULT '',       -- sale | service | purchase | ''
  ref_id INTEGER,
  ref_code TEXT NOT NULL DEFAULT '',
  payment_id INTEGER,                      -- 关联 payments.id（可空=纯手工核销）
  amount REAL NOT NULL DEFAULT 0,
  method TEXT NOT NULL DEFAULT '银行转账',
  note TEXT NOT NULL DEFAULT '',
  operator_user_id INTEGER,
  operator_name TEXT NOT NULL DEFAULT '',
  voided INTEGER NOT NULL DEFAULT 0,       -- 1=已反核销（保留审计）
  voided_at INTEGER,
  created_at INTEGER NOT NULL
);

-- 按票查流水、按账套汇总两条主查询路径
CREATE INDEX IF NOT EXISTS idx_invsettle_owner_invoice ON invoice_settlements(owner, invoice_id);
CREATE INDEX IF NOT EXISTS idx_invsettle_owner_time ON invoice_settlements(owner, created_at);
-- 发票台账常用筛选：方向 + 状态
CREATE INDEX IF NOT EXISTS idx_invoices_owner_dir ON invoices(owner, direction, status);
