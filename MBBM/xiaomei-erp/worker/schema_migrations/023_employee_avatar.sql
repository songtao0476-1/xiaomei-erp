-- 023 · 员工头像（2026-09-11）
-- employees 表新增头像字段 avatar_key：存投放 R2（env.FILES）的 Key，
--   前端经 /api/image/:key 展示；空串=未设置头像，显示姓名首字占位。
ALTER TABLE employees ADD COLUMN avatar_key TEXT DEFAULT '';
