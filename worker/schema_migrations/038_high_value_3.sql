-- 038 高价值 6 项（v3.77）：单据编号规则 / 系统参数设置 / 智能补货建议 / 业绩排行看板 / 成本核算增强 / 快捷操作中心
-- 1) 单据编号规则：新增 doc_number_rules 表（按单据类型配置前缀/日期格式/流水位数/仓库标识）
--    系统参数设置复用 workspace_settings(key='sys_params' 存 JSON)，无需 DDL；
--    成本核算增强复用 stock_logs / inventory / products(cost_price)，无需 DDL；
--    业绩排行看板复用 sales_orders / sales_items / employees，无需 DDL；
--    快捷操作中心复用 workspace_settings(key='quick_favs')，无需 DDL。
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
