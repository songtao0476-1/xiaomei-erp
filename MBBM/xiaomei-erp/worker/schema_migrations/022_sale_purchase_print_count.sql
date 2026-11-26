-- ========== 销售/采购单据打印次数标记（v3.29） ==========
-- 目标：单据每次打印自增 print_count，并回显到打印版式「第 N 次打印」，方便追溯单据被打印过几次。
-- 列均带 DEFAULT 0，老数据无需回填；Number(o.print_count||0) 兼容未迁移库。

-- 销售出库单
ALTER TABLE sales_orders ADD COLUMN print_count INTEGER NOT NULL DEFAULT 0;

-- 采购入库单
ALTER TABLE purchase_orders ADD COLUMN print_count INTEGER NOT NULL DEFAULT 0;
