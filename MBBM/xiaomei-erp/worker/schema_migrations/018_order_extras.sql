-- 018: 销售/采购订单加机型/机号/领料人/制单人字段
-- 对应 schema.sql 分区 16)
-- 目的: 让销售出库单/采购入库单在打印时显示机型、机号、领料人、制单人，
--       并把"领料人"从在职员工(employees)里下拉选，符合中联体系整机的实际业务。

-- 16) 销售/采购订单字段追加
--   machine_model_id   整机机型(指向 machine_models.id, 可空=非整机或没选)
--   machine_no         单台机号(自由文本, 仅在销售单选中整机时建议填)
--   receiver_emp_id    领料人(指向 employees.id, 可空)
--   receiver_name      领料人姓名快照(冗余, 在职员工姓名变动时保留历史; 也兼容手填)
--   maker_emp_id       制单人(指向 employees.id, 默认当前登入员工, 可空)
--   maker_name         制单人姓名快照
--   maker_user_id      制单人账号 users.id (用于审计)
ALTER TABLE sales_orders   ADD COLUMN machine_model_id INTEGER;     -- -> machine_models.id
ALTER TABLE sales_orders   ADD COLUMN machine_no       TEXT    DEFAULT '';
ALTER TABLE sales_orders   ADD COLUMN receiver_emp_id  INTEGER;     -- -> employees.id
ALTER TABLE sales_orders   ADD COLUMN receiver_name    TEXT    DEFAULT '';
ALTER TABLE sales_orders   ADD COLUMN maker_emp_id     INTEGER;     -- -> employees.id
ALTER TABLE sales_orders   ADD COLUMN maker_name       TEXT    DEFAULT '';
ALTER TABLE sales_orders   ADD COLUMN maker_user_id    INTEGER;     -- -> users.id (审计)

ALTER TABLE purchase_orders ADD COLUMN machine_model_id INTEGER;
ALTER TABLE purchase_orders ADD COLUMN machine_no       TEXT    DEFAULT '';
ALTER TABLE purchase_orders ADD COLUMN receiver_emp_id  INTEGER;
ALTER TABLE purchase_orders ADD COLUMN receiver_name    TEXT    DEFAULT '';
ALTER TABLE purchase_orders ADD COLUMN maker_emp_id     INTEGER;
ALTER TABLE purchase_orders ADD COLUMN maker_name       TEXT    DEFAULT '';
ALTER TABLE purchase_orders ADD COLUMN maker_user_id    INTEGER;

CREATE INDEX IF NOT EXISTS idx_so_machine     ON sales_orders(machine_model_id);
CREATE INDEX IF NOT EXISTS idx_so_receiver    ON sales_orders(receiver_emp_id);
CREATE INDEX IF NOT EXISTS idx_so_maker       ON sales_orders(maker_user_id);
CREATE INDEX IF NOT EXISTS idx_po_machine     ON purchase_orders(machine_model_id);
CREATE INDEX IF NOT EXISTS idx_po_receiver    ON purchase_orders(receiver_emp_id);
CREATE INDEX IF NOT EXISTS idx_po_maker       ON purchase_orders(maker_user_id);
