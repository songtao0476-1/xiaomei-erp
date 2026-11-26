-- 迁移011：往来单位地址落库（v3.11 bug 修复）
-- 背景：前端客户/供应商表单一直有「地址」输入框并向 /api/parties/* 提交 address 字段，
-- 但 customers/suppliers 表从未有 address 列，后端 createParty/updateParty 也就一直静默丢弃，
-- 导致地址保存后丢失（新建与编辑均不落库）。本次为两张表补列，并配套 store.js 写列。
ALTER TABLE customers ADD COLUMN address TEXT;
ALTER TABLE suppliers ADD COLUMN address TEXT;
