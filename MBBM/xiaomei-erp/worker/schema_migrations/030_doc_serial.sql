-- 030_doc_serial.sql —— 单据级序列号（v3.49）
-- 把 v3.48 的一物一码台账接进业务单据：销售出库自动带出、采购入库自动登记、作废自动回退。
-- 全部为 ADD COLUMN（非破坏）+ 幂等，旧数据零改写。

-- 1) 销售明细行：本行实际发出的序列号（规范化后逗号分隔，与 product_serials.sn 同口径）
ALTER TABLE sales_items ADD COLUMN serial_nos TEXT NOT NULL DEFAULT '';

-- 2) 采购明细行：本行入库登记的序列号（同上口径）
ALTER TABLE purchase_items ADD COLUMN serial_nos TEXT NOT NULL DEFAULT '';

-- 3) 商品默认质保月数：采购入库时按此推算该件质保到期日（0=不质保）
ALTER TABLE products ADD COLUMN warranty_months INTEGER NOT NULL DEFAULT 0;

-- 4) 单据反查序列号的常用路径：按出/入库凭证号找件
CREATE INDEX IF NOT EXISTS idx_serials_out_ref ON product_serials(owner, out_ref);
CREATE INDEX IF NOT EXISTS idx_serials_in_ref  ON product_serials(owner, in_ref);

-- 5) 开单选件的高频筛选：某商品在某仓的在库件
CREATE INDEX IF NOT EXISTS idx_serials_pick ON product_serials(owner, product_id, status, warehouse_id);
