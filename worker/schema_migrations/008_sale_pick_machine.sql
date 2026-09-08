-- 迁移008：整机销售支持手动指定机号（v3.3）
-- sales_items.machine_id：整机商品行售出时锁定的具体机号机器(id)。NULL=确认时按该机型在库自动挑机。
ALTER TABLE sales_items ADD COLUMN machine_id INTEGER;
