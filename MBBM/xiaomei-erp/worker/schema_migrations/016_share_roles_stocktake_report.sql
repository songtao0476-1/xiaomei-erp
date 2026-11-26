-- 016 · 电子签字角色开关 + 盘点差异报告固化（2026-09-09 v3.16b）
-- 1) workspace_settings：账套级 KV 设置（通用，签名角色开关首用）
CREATE TABLE IF NOT EXISTS workspace_settings (
  owner INTEGER NOT NULL,
  key   TEXT    NOT NULL,
  value TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(owner, key)
);
CREATE INDEX IF NOT EXISTS idx_ws_settings_owner ON workspace_settings(owner);

-- 2) stock_take_reports：盘点过账时把差异结果固化为一条独立报告（可历史追溯）
--    与 stock_takes 1:1；冗余存快照便于 report 不依赖逐 item 实时计算。
CREATE TABLE IF NOT EXISTS stock_take_reports (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  owner         INTEGER NOT NULL,
  stock_take_id INTEGER NOT NULL,
  report_no     TEXT,               -- 报告编号（= 盘点单号 + '-R'）
  total_items   INTEGER DEFAULT 0,  -- 参与盘点的货品项数
  diff_items    INTEGER DEFAULT 0,  -- 有差异项数
  gain_qty      REAL    DEFAULT 0,  -- 盘盈数量合计
  gain_amount   REAL    DEFAULT 0,  -- 盘盈金额合计（按成本价）
  loss_qty      REAL    DEFAULT 0,  -- 盘亏数量合计
  loss_amount   REAL    DEFAULT 0,  -- 盘亏金额合计
  adj_qty       REAL    DEFAULT 0,  -- 调整净数量（盘盈-盘亏）
  adj_amount    REAL    DEFAULT 0,  -- 调整净金额
  reason_breakdown TEXT,            -- JSON: 盘亏原因 -> {qty, amount}
  created_at    INTEGER NOT NULL,
  generated_by  TEXT,               -- 触发过账人
  FOREIGN KEY(stock_take_id) REFERENCES stock_takes(id)
);
CREATE INDEX IF NOT EXISTS idx_str_owner ON stock_take_reports(owner);
CREATE INDEX IF NOT EXISTS idx_str_st   ON stock_take_reports(stock_take_id);
