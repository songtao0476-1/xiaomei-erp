-- v3.97 盘点的序列号关联（盘亏置 lost / 盘盈找回 instock）
-- 语义：本行「涉及差额的那些整机件」——
--   盘亏（实盘 < 账面）：记丢掉的件，过账时 instock → lost；
--   盘盈（实盘 > 账面）：记找回的件，过账时 lost → instock。
-- 存逗号分隔的 SN 串（与 sales/purchase/borrow 明细同口径），空/未填为 NULL。
-- 🔴 不要存 JSON：回读时统一走 normSerialList（按逗号切），JSON 会被切成 '["V397-01"' 这种假 SN。
-- 纯追加列；D1 不支持 IF NOT EXISTS 加列，重复执行报 duplicate column 属预期，已由发版脚本容错。
ALTER TABLE stock_take_items ADD COLUMN serial_nos TEXT;
