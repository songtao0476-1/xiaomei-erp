-- v3.113 销售报价单（新增高价值模块）
-- 纯新增两张表 + 索引；不改任何已有表，故无需 ALTER，天然幂等。
-- 新装库由 schema.sql 直接建表；本迁移供历史库升级叠加（IF NOT EXISTS 重复执行安全）。
CREATE TABLE IF NOT EXISTS sales_quotes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  code TEXT NOT NULL,
  customer_id INTEGER,
  warehouse_id INTEGER NOT NULL,
  status TEXT DEFAULT 'draft',
  valid_until INTEGER,
  discount_type TEXT DEFAULT '',
  discount_value REAL DEFAULT 0,
  note TEXT DEFAULT '',
  total REAL DEFAULT 0,
  created_by INTEGER,
  result_sale_id INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY(customer_id) REFERENCES customers(id),
  FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)
);
CREATE INDEX IF NOT EXISTS idx_sq_owner ON sales_quotes(owner);
CREATE INDEX IF NOT EXISTS idx_sq_customer ON sales_quotes(customer_id);

CREATE TABLE IF NOT EXISTS sales_quote_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  quote_id INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  qty REAL NOT NULL DEFAULT 1,
  unit TEXT DEFAULT '',
  price REAL DEFAULT 0,
  cost REAL DEFAULT 0,
  price_source TEXT DEFAULT '',
  line_total REAL DEFAULT 0,
  note TEXT DEFAULT '',
  FOREIGN KEY(quote_id) REFERENCES sales_quotes(id),
  FOREIGN KEY(product_id) REFERENCES products(id)
);
CREATE INDEX IF NOT EXISTS idx_sqi_quote ON sales_quote_items(quote_id);
