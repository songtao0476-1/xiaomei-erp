-- ========== 名称别名自学习（v3.43）==========
-- 「一句话开单」里老板口述的名字（如「滤芯」）与账套内真实档案（如「液压滤芯」）
-- 建立映射后，下次同样的口述直接命中，不用再在一堆候选里挑。
CREATE TABLE IF NOT EXISTS name_aliases (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  owner      INTEGER NOT NULL,
  scope      TEXT NOT NULL,      -- product | customer | supplier
  ref_id     INTEGER NOT NULL,   -- 指向 products.id / customers.id / suppliers.id
  alias      TEXT NOT NULL,      -- 归一化口述名（去空白 + 小写）
  raw        TEXT DEFAULT '',    -- 原始口述，仅作留痕
  created_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_name_aliases_uniq ON name_aliases(owner, scope, alias);
CREATE INDEX IF NOT EXISTS idx_name_aliases_ref ON name_aliases(owner, scope, ref_id);
