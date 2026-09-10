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
