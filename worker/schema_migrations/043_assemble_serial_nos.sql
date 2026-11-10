-- v3.100 组装/拆卸的整机件关联（物料形态转换：耗用旧件 / 登记产出新件）
-- 语义按单据方向区分（同一列、方向不同含义相反）：
--   组装 assemble：父件列 = 产出的新件（登记 instock）；子件列 = 被耗用的旧件（instock → consumed）
--   拆卸 disassemble：父件列 = 被拆掉的旧件（instock → consumed）；子件列 = 拆出的新件（登记 instock）
-- 存逗号分隔的 SN 串（与 sales/purchase/borrow/stock_take 明细同口径），空/未填为 NULL。
-- 🔴 不要存 JSON：回读统一走 normSerialList（按逗号切），JSON 会被切成 '["V3100-01"' 这种假 SN。
-- 纯追加列；D1 不支持 IF NOT EXISTS 加列，重复执行报 duplicate column 属预期，已由发版脚本容错。
ALTER TABLE assemble_orders ADD COLUMN parent_serial_nos TEXT;
ALTER TABLE assemble_items ADD COLUMN serial_nos TEXT;
