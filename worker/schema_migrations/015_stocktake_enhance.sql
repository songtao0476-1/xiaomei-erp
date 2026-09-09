-- 015 · 库存盘点模块增强（2026-09-09）
-- 盘点单支持：全盘/抽盘(kind)、分区(scope 内 product 清单 + section 分区名)、
--   多仓一次建单(batch_no 组单号)、审批流(status 新增 reviewing=待复核)、
--   盘点人 operator_name / 复核人 reviewer / 整体报损 loss_note、提交复核时间。
-- 明细支持：盘亏报损原因 loss_reason、库位 rack_code。
-- 全部 ALTER ADD COLUMN，向后兼容既有存量数据（既有盘点单自动归为 kind=full）。

ALTER TABLE stock_takes ADD COLUMN kind TEXT NOT NULL DEFAULT 'full';       -- full=全盘 | partial=抽盘/分区
ALTER TABLE stock_takes ADD COLUMN scope TEXT;                              -- JSON: 抽盘范围 product_id 数组（partial 专用；null=全盘）
ALTER TABLE stock_takes ADD COLUMN section TEXT;                            -- 分区/库位名（可选）
ALTER TABLE stock_takes ADD COLUMN batch_no TEXT;                           -- 组单号（多仓一次建单，同组共享；单仓为单号自身）
ALTER TABLE stock_takes ADD COLUMN operator_name TEXT;                      -- 盘点人
ALTER TABLE stock_takes ADD COLUMN reviewer TEXT;                           -- 复核人
ALTER TABLE stock_takes ADD COLUMN loss_note TEXT;                          -- 整体报损说明（过账时可填）
ALTER TABLE stock_takes ADD COLUMN submitted_at INTEGER;                    -- 提交复核时间
ALTER TABLE stock_takes ADD COLUMN reviewed_by TEXT;                        -- 实际过账复核人

ALTER TABLE stock_take_items ADD COLUMN loss_reason TEXT;                   -- 盘亏报损原因（破损/丢失/过期/录入错等）
ALTER TABLE stock_take_items ADD COLUMN rack_code TEXT;                     -- 该货品库位编码（展示用）
