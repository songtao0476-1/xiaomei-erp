-- 迁移010：全局注册码（v3.11 简化注册）
-- 背景：废除「邮件申请 + 牛肉干订单截图核验」流程，改为「小莓大脑/管理员发放一次性注册码」。
-- 客户在登录页凭 姓名+邮箱+密码+注册码 自助开户，注册码消费后自动建独立 owner 账套走建账向导。
-- register_codes 为全局表（不挂某工作区），每个码限 max_uses 次（默认1），到期/撤销即失效。
CREATE TABLE IF NOT EXISTS register_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE NOT NULL,          -- 10 位注册码（大写字母+数字，去易混淆）
  note TEXT,                          -- 用途备注（发给谁/渠道）
  max_uses INTEGER DEFAULT 1,         -- 可用次数（一次性=1）
  used_count INTEGER DEFAULT 0,       -- 已用次数
  expires_at INTEGER,                 -- 过期时间戳，NULL=永不过期
  revoked INTEGER DEFAULT 0,          -- 1=已撤销
  created_by INTEGER,                 -- 生成者 user id（NULL=小莓大脑/系统）
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_regcode_code ON register_codes(code);
CREATE INDEX IF NOT EXISTS idx_regcode_created ON register_codes(created_at);
