-- 迁移009：配件 OE 互换件（v3.4）
-- interchangeables：配件-可互换替代件（双向边）。一行表示「alt_product_id 可互换替代 product_id」。
-- 前端/后端维护时自动补对称行，使互换关系天然对称，连通分量即为一组可互相替代的配件。
CREATE TABLE IF NOT EXISTS interchangeables (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  product_id INTEGER NOT NULL,        -- 被替代的配件（主件）
  alt_product_id INTEGER NOT NULL,    -- 可互换替代它的配件（替代件）
  note TEXT,                          -- 互换说明（如：同为中联原厂件/副厂可互换）
  created_at INTEGER NOT NULL,
  UNIQUE(owner, product_id, alt_product_id),
  FOREIGN KEY(product_id) REFERENCES products(id),
  FOREIGN KEY(alt_product_id) REFERENCES products(id)
);
CREATE INDEX IF NOT EXISTS idx_ie_owner_pid ON interchangeables(owner, product_id);
CREATE INDEX IF NOT EXISTS idx_ie_owner_alt ON interchangeables(owner, alt_product_id);
