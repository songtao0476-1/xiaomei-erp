-- v3.114 价格口径闭环（根治 v3.112 留待的独立轮）：
-- sales_items / purchase_items 逐行溯源 price_source（sale_price/tier_price/customer_price/manual / purchase_price）。
--
-- 🔴 本迁移是这两列的唯一真相源：base schema.sql 故意不声明 price_source（与 v3.113 的 044 约定一致，
--    新增列只走迁移，避免「base 已含列 + 迁移再 ALTER」在真 D1 上撞 duplicate column）。
-- 🔴 D1 的 SQLite 分支不支持 `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`（语法错误），
--    故此处用**裸 ALTER**；迁移按文件名排序只跑一次（真 D1 有迁移追踪表），不会重跑撞列。
-- 🔴 纯新增列（默认 sale_price / purchase_price），不改任何现有价格数值；存量销售/采购明细落默认标签。
--    改动后务必重跑 `python3 tools/schema_drift_check.py`（离线）确认线上与重放逐列一致。
ALTER TABLE sales_items ADD COLUMN price_source TEXT NOT NULL DEFAULT 'sale_price';
ALTER TABLE purchase_items ADD COLUMN price_source TEXT NOT NULL DEFAULT 'purchase_price';
