-- 017: RBAC 权限矩阵 + 人力资源管理（员工/部门/岗位）
-- 对应 schema.sql 分区 11)~15)

-- 11) 自定义角色（owner 可建角色并配权限矩阵；内置角色保留 key 语义）
CREATE TABLE IF NOT EXISTS rbac_roles (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  owner      INTEGER NOT NULL,              -- 账套
  role_key   TEXT    NOT NULL,              -- 预置: owner/admin/operator/viewer;自定义: user定义
  name       TEXT    NOT NULL,              -- 显示名(老板/管理员/员工/只读/自定义…)
  builtin    INTEGER DEFAULT 0,             -- 1=内置不可删(owner/admin/viewer/operator), 0=自定义
  scope      TEXT    DEFAULT 'all',         -- all=全模块权限取角色矩阵 | hr/warehouse等=可另做域限制(预留)
  active     INTEGER DEFAULT 1,
  created_at INTEGER NOT NULL,
  UNIQUE(owner, role_key)
);
CREATE INDEX IF NOT EXISTS idx_rr_owner ON rbac_roles(owner);

-- 12) 角色→模块动作 权限位
-- module ∈ RBAC_MODULES(如 sale/purchase/inventory/finance/crm/service/products/employees…)
-- actions: 逗号分隔的已授权动作子集，如 "view,create,audit,edit,delete"；'' 或 NULL=该模块全禁
CREATE TABLE IF NOT EXISTS rbac_perms (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  owner      INTEGER NOT NULL,
  role_key   TEXT    NOT NULL,
  module     TEXT    NOT NULL,
  actions    TEXT    DEFAULT '',            -- 授权动作逗号串；含 '*' 表示该模块全动作
  updated_at INTEGER NOT NULL,
  UNIQUE(owner, role_key, module)
);
CREATE INDEX IF NOT EXISTS idx_rp_owner ON rbac_perms(owner, role_key);

-- 13) 部门（树形，parent_id=0 顶级）
CREATE TABLE IF NOT EXISTS departments (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  owner      INTEGER NOT NULL,
  name       TEXT    NOT NULL,
  parent_id  INTEGER DEFAULT 0,
  leader_id  INTEGER,                       -- 部门负责人(员工id,可选)
  sort       INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE(owner, parent_id, name)
);
CREATE INDEX IF NOT EXISTS idx_dept_owner ON departments(owner);

-- 14) 岗位字典
CREATE TABLE IF NOT EXISTS positions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  owner      INTEGER NOT NULL,
  name       TEXT    NOT NULL,
  category   TEXT    DEFAULT '管理',        -- 管理/业务/技术/操作/其他(用于岗位体系)
  created_at INTEGER NOT NULL,
  UNIQUE(owner, name)
);
CREATE INDEX IF NOT EXISTS idx_pos_owner ON positions(owner);

-- 15) 员工档案（HR 花名册）。可与登录账号打通：
--   user_id 指向 users.id，同时该用户需是 workspace_members 成员才能登入本账套；
--   owner 是本账套。员工状态 employee_status: active在职 / leave停用 / resigned离职
CREATE TABLE IF NOT EXISTS employees (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  owner       INTEGER NOT NULL,
  emp_no      TEXT,                          -- 工号
  name        TEXT    NOT NULL,
  gender      TEXT    DEFAULT '',            -- 男/女/空
  phone       TEXT    DEFAULT '',
  email       TEXT    DEFAULT '',
  department_id INTEGER,                     -- -> departments.id
  position_id INTEGER,                       -- -> positions.id
  hire_date   INTEGER,                       -- 入职时间戳
  birthday    INTEGER,                       -- 生日(用于人事关怀,可选)
  id_number   TEXT    DEFAULT '',            -- 身份证(企业内,可选)
  address     TEXT    DEFAULT '',
  user_id     INTEGER,                       -- 关联登录账号 users.id（可空=仅建档不发账号）
  employee_status TEXT DEFAULT 'active',     -- active在职 / leave停用 / resigned离职
  remark      TEXT    DEFAULT '',
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_emp_owner   ON employees(owner);
CREATE INDEX IF NOT EXISTS idx_emp_dept    ON employees(owner, department_id);
CREATE INDEX IF NOT EXISTS idx_emp_status  ON employees(owner, employee_status);
CREATE INDEX IF NOT EXISTS idx_emp_user    ON employees(user_id);
