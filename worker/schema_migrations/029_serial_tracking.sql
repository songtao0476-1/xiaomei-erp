-- ============================================================================
-- v3.48 序列号（一物一码）全生命周期追溯
-- ----------------------------------------------------------------------------
-- 工程机械配件（发动机 / 液压泵 / 电控模块 / 涡轮增压器）靠「批次」只能追到
-- 「哪一批」，追不到「哪一件」——质保索赔、防伪验真、缺陷召回全都无从下手。
-- 本迁移补上配件级的一物一码：
--   · product_serials：一件一行，状态机 + 出入库凭证 + 装机归属 + 质保到期；
--   · serial_events：只增不改的流水，任何状态跃迁都留痕（含操作人与关联单据）。
-- 设计要点：
--   · 与既有 batch（批次）是「可叠加」而非互斥：序列号可挂 batch_id，
--     没开批次管理的商品也能单独管序列号。
--   · 状态由列直接存（instock/sold/installed/service/returned/scrap），
--     因为它不是能从别处算出来的派生值（不像发票核销可由金额比较派生）。
--   · 与整机档案 machines 打通：配件装到哪台机器 → machine_id，形成
--     「这台泵的 SN 装在那台挖掘机（机号 X）上，质保到 Y 年 M 月」的闭环。
--   · 全部查询带 owner=?，多账套严格隔离；sn 在账套内唯一（UNIQUE(owner,sn)）。
-- ============================================================================

-- ---------- products：标记该商品是否需要管序列号（默认 0 = 不开，零影响存量）----------
ALTER TABLE products ADD COLUMN serial_tracked INTEGER NOT NULL DEFAULT 0;

-- ---------- 序列号主表 ----------
CREATE TABLE IF NOT EXISTS product_serials (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  owner         INTEGER NOT NULL,
  product_id    INTEGER NOT NULL,
  warehouse_id  INTEGER,                       -- 当前所在仓（报废/装机后保留最后仓，便于回溯）
  sn            TEXT NOT NULL,                 -- 序列号（账套内唯一；存规范化值：去空白+大写）
  sn_raw        TEXT NOT NULL DEFAULT '',      -- 原始录入串（保留大小写，供打印/核对）
  batch_id      INTEGER,                       -- 所属批次（可空）
  status        TEXT NOT NULL DEFAULT 'instock', -- instock在库|sold已售|installed已装机|service售后中|returned已退回|scrap报废
  in_ref        TEXT NOT NULL DEFAULT '',      -- 入库来源凭证（采购单号 / 退货单号）
  in_at         INTEGER,                       -- 入库时间
  out_ref       TEXT NOT NULL DEFAULT '',      -- 出库凭证（销售单号 / 工单号）
  out_at        INTEGER,                       -- 出库时间
  party_id      INTEGER,                       -- 往来单位（客户 / 供应商）
  party_kind    TEXT NOT NULL DEFAULT '',      -- customer | supplier
  machine_id    INTEGER,                       -- 装在哪个整机（machines.id）
  warranty_months INTEGER NOT NULL DEFAULT 0,  -- 质保期（月）；0=不限
  warranty_until  TEXT,                        -- 质保到期日 YYYY-MM-DD（由售出/装机时间+质保月数推算）
  cost          REAL,                          -- 该件进价（便于单件核算毛利）
  note          TEXT NOT NULL DEFAULT '',
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  FOREIGN KEY(product_id) REFERENCES products(id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_serial_owner_sn ON product_serials(owner, sn);
CREATE INDEX IF NOT EXISTS idx_serial_owner_product ON product_serials(owner, product_id, status);
CREATE INDEX IF NOT EXISTS idx_serial_owner_status ON product_serials(owner, status);
CREATE INDEX IF NOT EXISTS idx_serial_owner_warranty ON product_serials(owner, warranty_until);
CREATE INDEX IF NOT EXISTS idx_serial_owner_time ON product_serials(owner, created_at);

-- ---------- 序列号流水（只增不改，反悔=再写一条反向事件）----------
CREATE TABLE IF NOT EXISTS serial_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  owner       INTEGER NOT NULL,
  serial_id   INTEGER NOT NULL,
  sn          TEXT NOT NULL,                   -- 冗余存 sn，便于不 join 直接查流水
  etype       TEXT NOT NULL,                   -- register登记|inbound入库|outbound出库|install装机|uninstall拆机|service售后|return退回|scrap报废|transfer调拨|note备注
  ref         TEXT NOT NULL DEFAULT '',        -- 关联单据号
  from_status TEXT NOT NULL DEFAULT '',
  to_status   TEXT NOT NULL DEFAULT '',
  warehouse_id INTEGER,
  machine_id  INTEGER,
  party_id    INTEGER,
  actor       TEXT NOT NULL DEFAULT '',        -- 操作人姓名快照
  note        TEXT NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_serev_owner_serial ON serial_events(owner, serial_id, created_at);
CREATE INDEX IF NOT EXISTS idx_serev_owner_sn ON serial_events(owner, sn);
CREATE INDEX IF NOT EXISTS idx_serev_owner_time ON serial_events(owner, created_at);
