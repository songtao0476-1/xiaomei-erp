-- 019: 服务工单全流程——领料/退库/转销 → 核销开票 → 工时/配件提成 → 完工
-- 对应 schema.sql 分区 19)
-- 让「售后工单」从简单的"领配件+工时费+收款"升级为完整闭环：
--   ① 工单领料(可分批, 技师/领料人关联员工)
--   ② 多余领料 → 退库回仓 或 → 转销(生成对客户销售单)
--   ③ 财务核销收款 + 独立发票台账(可拆配件/工时)
--   ④ 工时/配件提成(比例可配置) ⑤ 工单完成

-- 19.1) 工单主表扩展
ALTER TABLE service_orders ADD COLUMN tech_emp_id     INTEGER;
ALTER TABLE service_orders ADD COLUMN receiver_emp_id INTEGER;
ALTER TABLE service_orders ADD COLUMN receiver_name   TEXT DEFAULT '';
ALTER TABLE service_orders ADD COLUMN invoiced_amt    REAL DEFAULT 0;
ALTER TABLE service_orders ADD COLUMN commission_done INTEGER DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_so_tech_emp ON service_orders(tech_emp_id);
CREATE INDEX IF NOT EXISTS idx_so_recv_emp ON service_orders(receiver_emp_id);

-- 19.2) 工单领料明细行进度
ALTER TABLE service_items ADD COLUMN issued_qty    REAL DEFAULT 0;
ALTER TABLE service_items ADD COLUMN returned_qty  REAL DEFAULT 0;
ALTER TABLE service_items ADD COLUMN transfer_qty  REAL DEFAULT 0;

-- 19.3) 工单物料动作流水
CREATE TABLE IF NOT EXISTS service_material_flows (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  order_id INTEGER NOT NULL,
  item_id INTEGER,
  product_id INTEGER NOT NULL,
  flow_type TEXT NOT NULL,        -- pick | return | transfer_sale | refund
  qty REAL NOT NULL,
  price REAL DEFAULT 0,
  cost REAL DEFAULT 0,
  sale_id INTEGER,
  ref_type TEXT,
  operator TEXT DEFAULT '',
  note TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY(order_id) REFERENCES service_orders(id),
  FOREIGN KEY(product_id) REFERENCES products(id)
);
CREATE INDEX IF NOT EXISTS idx_smf_order ON service_material_flows(order_id);
CREATE INDEX IF NOT EXISTS idx_smf_item  ON service_material_flows(item_id);
CREATE INDEX IF NOT EXISTS idx_smf_owner ON service_material_flows(owner, flow_type);

-- 19.4) 发票台账
CREATE TABLE IF NOT EXISTS invoices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  code TEXT NOT NULL,
  order_kind TEXT,
  order_id INTEGER NOT NULL,
  order_code TEXT,
  party_id INTEGER,
  customer_name TEXT,
  invoice_type TEXT DEFAULT '普通发票',
  amount REAL NOT NULL,
  parts_amt REAL DEFAULT 0,
  labor_amt REAL DEFAULT 0,
  status TEXT DEFAULT 'issued',
  note TEXT,
  created_at INTEGER NOT NULL,
  void_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_inv_owner  ON invoices(owner);
CREATE INDEX IF NOT EXISTS idx_inv_order  ON invoices(order_kind, order_id);
CREATE INDEX IF NOT EXISTS idx_inv_status ON invoices(owner, status);

-- 19.5) 工时/配件提成
CREATE TABLE IF NOT EXISTS service_commissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  order_id INTEGER NOT NULL,
  tech TEXT,
  tech_emp_id INTEGER,
  labor_base REAL DEFAULT 0,
  labor_rate REAL DEFAULT 30,
  labor_comm REAL DEFAULT 0,
  parts_profit_base REAL DEFAULT 0,
  parts_rate REAL DEFAULT 10,
  parts_comm REAL DEFAULT 0,
  total REAL DEFAULT 0,
  status TEXT DEFAULT 'calc',
  note TEXT,
  created_at INTEGER NOT NULL,
  settled_at INTEGER,
  FOREIGN KEY(order_id) REFERENCES service_orders(id)
);
CREATE INDEX IF NOT EXISTS idx_sc_order ON service_commissions(order_id);
CREATE INDEX IF NOT EXISTS idx_sc_tech  ON service_commissions(owner, tech_emp_id);
