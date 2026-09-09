-- ============================================================
-- v2.8 电子单据分享 · 单据流转状态机 + 流转事件表
-- * shared_docs 增加 status 列：sent=待签字 / partial=部分签字 / signed=三方已签完成
--   （撤销沿用既有 revoked=1，不影响 status）
-- * 新建 shared_events 事件表：create / sign / revoke / regen，供审计与时间线
-- * 存量行状态回填：按既有 shared_signatures 已签角色数推导
--
-- 说明：
--   * 仅 ADD COLUMN / CREATE TABLE，不改动删除任何已有列、表、索引
--   * 幂等可重复执行（ADD COLUMN 已存在列时 DDL 报错即已迁移，跳过即可）
--   * 生产执行：wrangler d1 execute xiaomei-erp-d1 --remote --file=worker/schema_migrations/003_share_flow.sql
-- ============================================================

-- 1) shared_docs 增加流转状态列
ALTER TABLE shared_docs ADD COLUMN status TEXT DEFAULT 'sent';

-- 2) 流转事件表（幂等：CREATE TABLE IF NOT EXISTS）
CREATE TABLE IF NOT EXISTS shared_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  share_id INTEGER NOT NULL,
  event TEXT NOT NULL,
  role TEXT,
  actor_name TEXT,
  detail TEXT,
  created_at INTEGER NOT NULL,
  ip TEXT,
  FOREIGN KEY(share_id) REFERENCES shared_docs(id)
);
CREATE INDEX IF NOT EXISTS idx_sev_share ON shared_events(share_id);
CREATE INDEX IF NOT EXISTS idx_sev_time ON shared_events(share_id, created_at);

-- 3) 存量回填：按已签角色数 1~2 -> partial，3 -> signed（未签名保持 sent）
UPDATE shared_docs SET status = 'partial'
 WHERE status = 'sent'
   AND id IN (SELECT share_id FROM shared_signatures GROUP BY share_id HAVING COUNT(*) BETWEEN 1 AND 2);
UPDATE shared_docs SET status = 'signed'
 WHERE status IN ('sent','partial')
   AND id IN (SELECT share_id FROM shared_signatures GROUP BY share_id HAVING COUNT(*) >= 3);
