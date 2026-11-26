-- ========== 货位管理增强 + 账套功能模块（v3.26） ==========
-- 目标三件事：
--   1. 货位（racks）从「只记坐标」升级为「可管理实体」：别名/容量/启用态/备注，
--      支撑前端「货位管理」列表页批量编辑与蓝牙标签打印。
--   2. 账套级「功能模块开关」（workspaces.features）：注册时按行业特性自动匹配，
--      用户后续可在系统工具里手动调整（不锁死）。
--   3. 账套级「货位编码规则」（workspaces.rack_rule）：前缀/分隔符/补零位数可配，
--      让货位码适配各仓库现场习惯（如 A-01-02-03 / A010203 / A1-2-3）。

-- ---------- 1. racks 扩展 ----------
-- label      货位别名（如「整机重件区」「常用快消位」），打印标签时更醒目
-- capacity   货位容量上限（0=不限制），用于超容预警
-- status     normal 正常 / disabled 停用（停用后不参与自动排布与标签打印）
-- note       现场备注（如「靠窗避光」）
ALTER TABLE racks ADD COLUMN label TEXT;
ALTER TABLE racks ADD COLUMN capacity REAL NOT NULL DEFAULT 0;
ALTER TABLE racks ADD COLUMN status TEXT NOT NULL DEFAULT 'normal';
ALTER TABLE racks ADD COLUMN note TEXT;

CREATE INDEX IF NOT EXISTS idx_racks_wh ON racks(owner, warehouse_id);
CREATE INDEX IF NOT EXISTS idx_racks_status ON racks(owner, status);

-- ---------- 2. workspaces 扩展 ----------
-- features  JSON 数组，存「启用的页面模块 id」。NULL 或空串 = 全开（向后兼容老账套）。
--           例如 ["dash","reports","products","purchase","sale","inventory",...]
-- rack_rule JSON，货位编码规则 { prefix:'A', sep:'-', pad:2 }，默认与历史 rackCode 一致。
ALTER TABLE workspaces ADD COLUMN features TEXT;
ALTER TABLE workspaces ADD COLUMN rack_rule TEXT;
