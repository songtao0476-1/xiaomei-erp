-- v3.96 借出/借入的序列号关联
-- 借出（out）：该行「目前在外的」序列号，逗号分隔；归还时按先入先出逐个弹出并回写件状态。
-- 借入（in）：我方替别人保管的件，归还时整体置「已退回」。
-- 纯追加列，幂等：已存在则忽略错误（沿用 040 的容错口径）。
ALTER TABLE borrow_items ADD COLUMN serial_nos TEXT DEFAULT '';
