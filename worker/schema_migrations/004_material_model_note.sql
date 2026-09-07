-- ============================================================
-- v2.9 物料档案扩展迁移
-- 商品支持「物料编码 + 机型/型号」；备注列落库（此前 UI 有备注框但后端不存，静默丢弃）
-- 规则：物料编码已填 → SKU 强制同值（由应用层 store.js 保证，DB 层仅加列）
--
-- 说明：
--   * 仅用 ALTER TABLE ADD COLUMN 追加新列，不改动/删除任何已有列与索引
--   * 可重复执行（已存在列时 DDL 报错即已迁移，跳过即可）
--   * 生产执行方式见《v2.9_物料档案交付说明.md》
--     wrangler d1 execute xiaomei-erp-d1 --remote --file=worker/schema_migrations/004_material_model_note.sql
-- ============================================================

-- 商品表：物料编码（业务内部编码，SKU 与其同值）、机型/型号（自由文本，如 iPhone 15 128G）
ALTER TABLE products ADD COLUMN material_code TEXT DEFAULT '';
ALTER TABLE products ADD COLUMN model TEXT DEFAULT '';
-- 备注列落库（前端「备注」输入框此前收集后未写入，现补齐存储）
ALTER TABLE products ADD COLUMN note TEXT DEFAULT '';
