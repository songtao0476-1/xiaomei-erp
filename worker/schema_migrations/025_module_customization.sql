-- ========== 模块定制（v3.29）存储表 ==========
-- 每账套一行，重命名 / 排序 / 分组重命名以 JSON 落字段。
-- 该实现曾于 v3.33-v3.35 合并中丢失，现随 store.js 的 getModuleCustomization /
-- setModuleCustomization / applyModuleCustomization 一并恢复，使构建与定制功能复常。
CREATE TABLE IF NOT EXISTS module_customizations (
  workspace_id INTEGER PRIMARY KEY,   -- 同 workspaces.id（多账套隔离）
  rename       TEXT,                  -- JSON: { module_id: '新名' }
  module_order TEXT,                  -- JSON: module_id 数组（置顶顺序），null=默认
  group_rename TEXT,                  -- JSON: { group: '新分组名' }
  updated_at   INTEGER
);
