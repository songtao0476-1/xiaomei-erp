-- ========== 单据打印审计流水（v3.32） ==========
-- 目标：单据每次打印除了自增 print_count，同时落一条 print_logs，记录「谁在何时打印过」，
-- 供对账留痕与追溯 —— 单据详情抽屉新增「打印记录」区块。
-- printed_at 用 +8 时区 datetime；老数据无需回填。

CREATE TABLE IF NOT EXISTS print_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner TEXT NOT NULL,
  ref_type TEXT NOT NULL,        -- 'sale' 销售出库单 | 'purchase' 采购入库单
  ref_id INTEGER NOT NULL,
  printed_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
  operator_id TEXT DEFAULT '',   -- 操作人用户ID（空表示未登录等）
  operator TEXT DEFAULT '',      -- 操作人姓名
  note TEXT DEFAULT ''           -- 备注（预留）
);
CREATE INDEX IF NOT EXISTS idx_print_logs_ref ON print_logs(owner, ref_type, ref_id);
