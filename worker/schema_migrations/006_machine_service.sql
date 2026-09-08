-- 006 · 工程机械行业扩展（v3.0）：机型字典 + 配件适配 + 整机机号追踪 + 售后工单 + 网点库层级
-- 面向工程机械配件/整机/售后场景，全部多账套隔离（owner），存量数据不受影响。

-- 1) 机型字典（整机型号主数据）
CREATE TABLE IF NOT EXISTS machine_models (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  name TEXT NOT NULL,
  brand TEXT DEFAULT '中联重科',
  mtype TEXT,
  category_id INTEGER,
  spec TEXT,
  note TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE(owner, name),
  FOREIGN KEY(category_id) REFERENCES categories(id)
);

-- 2) 配件-机型适配（多对多）
CREATE TABLE IF NOT EXISTS product_model_fit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  model_id INTEGER NOT NULL,
  std_qty REAL DEFAULT 1,
  created_at INTEGER NOT NULL,
  UNIQUE(owner, product_id, model_id),
  FOREIGN KEY(product_id) REFERENCES products(id),
  FOREIGN KEY(model_id) REFERENCES machine_models(id)
);
CREATE INDEX IF NOT EXISTS idx_pmf_prod ON product_model_fit(owner, product_id);
CREATE INDEX IF NOT EXISTS idx_pmf_model ON product_model_fit(owner, model_id);

-- 3) 整机档案
CREATE TABLE IF NOT EXISTS machines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  machine_no TEXT NOT NULL,
  chassis_no TEXT,
  engine_no TEXT,
  model_id INTEGER,
  mtype TEXT,
  year TEXT,
  sale_date TEXT,
  customer_id INTEGER,
  status TEXT DEFAULT 'instock',
  warehouse_id INTEGER,
  note TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE(owner, machine_no),
  FOREIGN KEY(model_id) REFERENCES machine_models(id),
  FOREIGN KEY(customer_id) REFERENCES customers(id),
  FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)
);
CREATE INDEX IF NOT EXISTS idx_mach_owner ON machines(owner);
CREATE INDEX IF NOT EXISTS idx_mach_model ON machines(owner, model_id);
CREATE INDEX IF NOT EXISTS idx_mach_status ON machines(owner, status);

-- 4) 售后工单
CREATE TABLE IF NOT EXISTS service_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  code TEXT NOT NULL,
  customer_id INTEGER,
  machine_id INTEGER,
  stype TEXT DEFAULT 'repair',
  fault_desc TEXT,
  warehouse_id INTEGER NOT NULL,
  parts_total REAL DEFAULT 0,
  labor_fee REAL DEFAULT 0,
  discount REAL DEFAULT 0,
  total REAL DEFAULT 0,
  status TEXT DEFAULT 'open',
  tech TEXT,
  settle INTEGER DEFAULT 0,
  note TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY(customer_id) REFERENCES customers(id),
  FOREIGN KEY(machine_id) REFERENCES machines(id),
  FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)
);
CREATE INDEX IF NOT EXISTS idx_so_owner ON service_orders(owner);
CREATE INDEX IF NOT EXISTS idx_so_machine ON service_orders(owner, machine_id);
CREATE INDEX IF NOT EXISTS idx_so_status ON service_orders(owner, status);

-- 5) 工单领料明细
CREATE TABLE IF NOT EXISTS service_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  qty REAL NOT NULL,
  price REAL DEFAULT 0,
  cost REAL DEFAULT 0,
  note TEXT,
  FOREIGN KEY(order_id) REFERENCES service_orders(id),
  FOREIGN KEY(product_id) REFERENCES products(id)
);
CREATE INDEX IF NOT EXISTS idx_si_order ON service_items(order_id);

-- 6) 仓库加网点层级与库位编码
ALTER TABLE warehouses ADD COLUMN kind TEXT DEFAULT 'plain';
ALTER TABLE warehouses ADD COLUMN code TEXT;
ALTER TABLE warehouses ADD COLUMN parent_id INTEGER;
