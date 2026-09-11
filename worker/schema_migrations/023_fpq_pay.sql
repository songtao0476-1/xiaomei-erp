-- ========== 富掌柜（富友）在线收款（v3.29） ==========
-- 目标：在既有「线下人工登记核销」（payments 表）之外，新增一条「第三方在线收款」链路。
-- 设计原则：
--   1) 独立表，不改动 payments / sales_orders 等既有表结构（对既有逻辑零侵入）；
--   2) 支付成功后的账务核销仍复用既有 createPayment()，只在 fpq_orders.payment_id 上留痕，
--      因此在线收款与手工登记在应收口径上完全一致（订单 settle 同步累加）；
--   3) 金额双口径：amount（元，本地记账）+ amount_fen（分，富友报送），避免浮点误差。

-- ---------- 在线收款单 ----------
-- status 业务态：pending 待支付 / paid 已支付 / closed 已关闭 / failed 失败 / refunded 已全额退款 / partial_refunded 部分退款
-- pay_mode：native=主扫（用户扫商户码）/ barcode=被扫（收银员扫用户付款码）
CREATE TABLE IF NOT EXISTS fpq_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,                   -- workspace_id（多账套隔离，查询必带 owner=?）
  out_order_no TEXT NOT NULL,               -- 商户订单号（提交富友，5-30 位字母数字，全局唯一）
  fy_order_no TEXT,                         -- 富友订单号 reserved_fy_order_no
  channel_order_id TEXT,                    -- 渠道流水号 reserved_channel_order_id
  session_id TEXT,                          -- 预支付会话标识（支付宝，2 小时有效）
  qr_code TEXT,                             -- 收款二维码内容（主扫下单返回）
  order_type TEXT NOT NULL DEFAULT 'WECHAT',-- WECHAT / ALIPAY / UNIONPAY / BESTPAY ...
  pay_mode TEXT NOT NULL DEFAULT 'native',  -- native | barcode
  amount REAL NOT NULL,                     -- 应收金额（元）
  amount_fen INTEGER NOT NULL,              -- 应收金额（分，报送口径）
  status TEXT NOT NULL DEFAULT 'pending',   -- 见上「业务态」
  trans_stat TEXT,                          -- 富友原始交易状态 SUCCESS/USERPAYING/NOTPAY/CLOSED/REVOKED/REFUND/PAYERROR
  buyer_id TEXT,
  transaction_id TEXT,
  txn_fin_ts TEXT,                          -- 支付完成时间 yyyyMMddHHmmss
  settle_amount REAL,                       -- 实收/结算金额（元）
  payment_id INTEGER,                       -- 核销生成的 payments.id
  order_kind TEXT,                          -- 核销挂账对象 sale | service
  order_id INTEGER,                         -- 本地销售单/工单 id
  party_id INTEGER,                         -- 客户 id
  note TEXT,
  expire_at INTEGER,                        -- 收款码失效时间（毫秒）
  last_query_at INTEGER,                    -- 上次主动查询时间（订单查询有频控）
  source TEXT DEFAULT 'web',                -- web | android | api
  created_by INTEGER,                       -- 操作人 users.id
  created_at INTEGER NOT NULL,
  paid_at INTEGER,
  updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_fpq_orders_owner ON fpq_orders(owner, id DESC);
CREATE INDEX IF NOT EXISTS idx_fpq_orders_status ON fpq_orders(owner, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_fpq_orders_out_no ON fpq_orders(out_order_no);
CREATE INDEX IF NOT EXISTS idx_fpq_orders_order ON fpq_orders(order_kind, order_id);

-- ---------- 在线退款单 ----------
-- status：pending 处理中 / success 成功 / failed 失败
CREATE TABLE IF NOT EXISTS fpq_refunds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  order_id INTEGER NOT NULL,                -- fpq_orders.id
  out_order_no TEXT NOT NULL,               -- 原商户订单号
  refund_order_no TEXT NOT NULL,            -- 商户退款单号（5-30 位，需带订单前缀）
  fy_refund_id TEXT,                        -- 富友退款流水号 reserved_refund_id / refund_id
  transaction_id TEXT,
  amount REAL NOT NULL,                     -- 本次退款金额（元）
  amount_fen INTEGER NOT NULL,              -- 本次退款金额（分）
  total_amt_fen INTEGER,                    -- 原订单总额（分）
  status TEXT NOT NULL DEFAULT 'pending',
  trans_stat TEXT,                          -- SUCCESS / PAYERROR
  reason TEXT,
  operator TEXT,
  created_by INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_fpq_refunds_no ON fpq_refunds(refund_order_no);
CREATE INDEX IF NOT EXISTS idx_fpq_refunds_order ON fpq_refunds(order_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_fpq_refunds_owner ON fpq_refunds(owner, id DESC);

-- ---------- 接口调用 / 异步通知日志（排查对账用，只增不改）----------
-- kind：notify 异步通知 / request 请求报文 / response 响应报文 / error 异常
CREATE TABLE IF NOT EXISTS fpq_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER,
  order_id INTEGER,
  kind TEXT NOT NULL,
  payload TEXT,
  verified INTEGER,                         -- 1 验签通过 / 0 验签失败 / NULL 不适用
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fpq_logs_order ON fpq_logs(order_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_fpq_logs_owner ON fpq_logs(owner, id DESC);
