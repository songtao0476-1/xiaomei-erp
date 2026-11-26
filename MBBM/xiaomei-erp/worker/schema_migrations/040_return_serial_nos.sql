-- 040 v3.93 退货逐件指定序列号
-- 背景：v3.91/v3.92 打通了采购入库登记与调拨换仓，退货两端仍然完全不碰件 ——
--   销售退货后件还挂在客户名下（sold），采购退货后件还在库（instock），账实不符。
-- 做法：两张退货明细加 serial_nos（与 purchase_items/sales_items 同口径，逗号分隔、经 normSerialList 归一）。
--   不改动/删除任何已有列与索引，纯追加；重复执行时 DDL 报「duplicate column」即已迁移。
ALTER TABLE sales_return_items ADD COLUMN serial_nos TEXT;
ALTER TABLE purchase_return_items ADD COLUMN serial_nos TEXT;
