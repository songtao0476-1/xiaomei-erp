-- 014 · 用户偏好（外观主题等多端同步设置）
-- 用户级（不随账套切换变化）：网页 / 手机 / 平板共用一套外观。
CREATE TABLE IF NOT EXISTS user_prefs (
  user_id    INTEGER PRIMARY KEY,
  theme      TEXT NOT NULL DEFAULT 'auto',  -- auto|dark|ocean|sunrise|forest|graphite|indigo|rose|contrast
  updated_at INTEGER NOT NULL
);
