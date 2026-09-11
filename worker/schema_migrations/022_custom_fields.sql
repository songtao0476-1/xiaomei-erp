-- v3.29 自定义字段（Custom Fields）：账套级为关键实体加私有字段
-- 用 EAV 表存 values（text/num 两路，减少列依赖）；field_definitions 存账套级的 schema
-- 不强制迁移任何已有数据；旧账套的字段定义为空（不破不立）

CREATE TABLE IF NOT EXISTS custom_field_defs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,                 -- workspace id（账套）
  entity_type TEXT NOT NULL,              -- 'product' | 'customer' | 'supplier'
  field_key TEXT NOT NULL,                -- 程序用 key：英文下划线，长度≤40
  label TEXT NOT NULL,                    -- 行业显示：默认与 key 同名，可改
  field_type TEXT NOT NULL,               -- 'text' | 'textarea' | 'int' | 'num' | 'date' | 'select' | 'bool'
  options_json TEXT,                      -- 当 field_type='select' 时存 '["A","B","C"]'
  required INTEGER NOT NULL DEFAULT 0,    -- 0/1
  show_in_list INTEGER NOT NULL DEFAULT 0, -- 是否在列表页显示（默认仅详情显示）
  sort_order INTEGER NOT NULL DEFAULT 100,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(owner, entity_type, field_key)
);
CREATE INDEX IF NOT EXISTS idx_cfd_owner_entity ON custom_field_defs(owner, entity_type);

CREATE TABLE IF NOT EXISTS entity_attributes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id INTEGER NOT NULL,
  field_key TEXT NOT NULL,
  value_text TEXT,                         -- text/textarea/date/select/bool 都走这里
  value_num REAL,                          -- int/num 走这里（便于报表 SUM/AVG）
  updated_at TEXT NOT NULL,
  UNIQUE(owner, entity_type, entity_id, field_key)
);
CREATE INDEX IF NOT EXISTS idx_ea_owner_entity
  ON entity_attributes(owner, entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_ea_owner_field
  ON entity_attributes(owner, entity_type, field_key);
