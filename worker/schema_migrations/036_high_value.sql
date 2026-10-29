-- ========== 高价值能力6项（v3.75） ==========
-- 1) 商品调价历史：单改 / 批量调价（固定值 / 百分比）均写入价格轨迹，商品详情可查
CREATE TABLE IF NOT EXISTS price_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  field TEXT NOT NULL,                   -- sale_price 售价 | cost_price 进价
  old_price REAL NOT NULL DEFAULT 0,
  new_price REAL NOT NULL DEFAULT 0,
  change_type TEXT NOT NULL DEFAULT 'manual', -- manual单改 | fixed固定值 | percent百分比
  scope TEXT DEFAULT '',                 -- 调价范围描述（分类:XX / 供应商:XX / 全部商品）
  batch_id TEXT DEFAULT '',              -- 批量调价批次标识（同批同值，便于追溯）
  operator_id INTEGER,
  note TEXT DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ph_owner ON price_history(owner, product_id, created_at);

-- 2) 单据附件：采购 / 销售 / 调拨 / 盘点 / 凭证等单据挂附件（复用 R2，单文件≤5MB，图片/PDF）
CREATE TABLE IF NOT EXISTS doc_attachments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  ref_type TEXT NOT NULL,                -- sale | purchase | transfer | stocktake | voucher | invoice | service ...
  ref_id INTEGER NOT NULL,
  file_key TEXT NOT NULL,                -- R2 key（env.FILES）
  file_name TEXT NOT NULL DEFAULT '',
  file_size INTEGER NOT NULL DEFAULT 0,
  mime TEXT DEFAULT '',
  uploaded_by INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_da_ref ON doc_attachments(owner, ref_type, ref_id);
