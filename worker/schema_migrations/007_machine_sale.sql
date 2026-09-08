-- 007 · 整机销售联动（v3.2）：整机商品标记 + 整机销售溯源
-- 行业场景：一台整机(挖掘机/起重机等)按机型聚合为"整机商品"销售，销售确认时自动把该机型在库机置 sold。
-- 整机商品(products.machine_model_id 非空)不进 inventory；其可售存量 = 该机型 status='instock' 的 machines 台数。
-- 机器台账(machines)补销售溯源：记录从哪张销售单售出(sold_sale_id)与成交价(sold_price)，供取消回退与台账核对。

ALTER TABLE products ADD COLUMN machine_model_id INTEGER;   -- 非空 ⇒ 该商品是某机型(machine_models.id)的整机商品；一个机型至多一个整机商品(代码保证唯一)

ALTER TABLE machines ADD COLUMN sold_sale_id INTEGER;        -- 经哪张销售单(sales_orders.id)售出（NULL=直接建档售出/在库）
ALTER TABLE machines ADD COLUMN sold_price REAL;             -- 成交价（整机销售单该行单价）
