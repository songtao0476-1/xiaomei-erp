-- ============================================================
-- v2.7 多单位换算迁移
-- 商品支持「大单位 + 换算比」（如 1 箱 = 12 个）
-- 采购/销售单据明细行记录录入单位
-- 库存/成本/报表仍以商品基准单位（products.unit）计
--
-- 说明：
--   * 仅用 ALTER TABLE ADD COLUMN 追加新列，不改动/删除任何已有列与索引
--   * 可重复执行（已存在列时 DDL 报错即已迁移，跳过即可）
--   * 生产环境执行方式见《v2.7_多单位换算交付说明.md》
--     wrangler d1 execute xiaomei-erp --file=worker/schema_migrations/002_multi_unit.sql
-- ============================================================

-- 商品表：大单位名（空=不启用多单位）、换算比（1 大单位 = 多少个基准单位）
ALTER TABLE products ADD COLUMN big_unit TEXT DEFAULT '';
ALTER TABLE products ADD COLUMN big_ratio REAL DEFAULT 1;

-- 采购明细行：本行实际录入/回显单位（= 商品 unit 或 big_unit）
ALTER TABLE purchase_items ADD COLUMN unit TEXT DEFAULT '';

-- 销售明细行：本行实际录入/回显单位（= 商品 unit 或 big_unit）
ALTER TABLE sales_items ADD COLUMN unit TEXT DEFAULT '';

-- 其余表（调拨 / 盘点 / 库存调整 / 退货）保持按基准单位，不加列。
