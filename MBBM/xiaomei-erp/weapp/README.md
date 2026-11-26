# 小莓ERP 微信小程序（weapp）

进销存 · 财务一体化移动端。对接自托管的 **`erp.mbbm.asia`** 云端（与 Web 端、Android 端同源同账号），实现基础开单、查货、库存、账套切换能力。

> 红黑主题与 Web / Android 端一致；数据完全自托管，不外泄任何第三方平台。

## 目录结构

```
weapp/
├── app.js / app.json / app.wxss      # 全局入口、页面注册、主题
├── project.config.json              # 开发者工具工程配置
├── sitemap.json
├── utils/
│   ├── request.js                   # API 客户端（Bearer 鉴权，镜像安卓 Api.java 契约）
│   ├── util.js                      # 通用工具（金额格式化、toast、登录守卫）
│   ├── format.wxs                   # WXML 内金额/数字格式化（WXS）
│   └── dict.wxs                     # WXML 内状态/方向中文标签映射（WXS）
└── pages/
    ├── login/                       # 登录（对接 /api/auth/login）
    ├── home/                        # 工作台（库存概览 KPI + 快捷入口）
    ├── products/                    # 查货（搜索 + 摄像头扫码 + 详情）
    ├── order/                       # 开单（选仓库/客户 → 扫码加货 → 提交并出库）
    ├── inventory/                   # 实时库存（分仓筛选 + 偏低预警）
    ├── mine/                        # 我的（账套切换 / 退出 / 业务功能入口）
    ├── serials/                     # 序列号追溯（全链路档案 + 质保看板 + 状态跃迁）
    ├── invoices/                    # 发票核销（核销看板 + 单张核销/反核销 + 逾期催收）
    ├── reports/                     # 经营报表（概览 / 销量 / 热销 / 低库存 / 同环比）
    ├── approvals/                   # 单据审批（待审批 + 通过/驳回 + 审批记录）
    ├── messages/                    # 消息中心（未读数 / 单条已读 / 全部已读）
    ├── todos/                       # 待办事项（经营待办清单）
    ├── purchase/                    # 采购入库（开单 + 序列号逐件登记）
    ├── returns/                     # 退货（销售退货 / 采购退货 + 选件）
    ├── transfers/                   # 调拨（开单 + 序列号随货换仓）
    ├── services/                    # 维修服务工单
    └── assemble/                    # 组装 / 拆卸单（整机件联动）
```

> `app.json` 当前注册 **17 个页面**（4 个 tabBar + 13 个业务页），上表与注册清单保持同步。

## 运行 / 调试

1. 用 **微信开发者工具**（稳定版）「导入项目」，目录选 `weapp/`。
2. AppID：当前 `project.config.json` 填的是 `touristappid`（游客模式，可直接预览）。
   正式发布前改为你自己的小程序 AppID。
3. 本地调试若未配置合法域名，请打开开发者工具右上角「详情 → 本地设置 → 不校验合法域名」（本项目 `urlCheck:false` 已默认关闭校验）。

## 发布前的必要配置（重要）

微信小程序要求网络请求域名必须加入 **request 合法域名** 白名单，且必须 HTTPS：

- 登录微信公众平台 → 开发管理 → 开发设置 → 服务器域名
- 在 **request 合法域名** 中添加：`https://erp.mbbm.asia`
- `erp.mbbm.asia` 已通过 Cloudflare 提供 HTTPS，满足要求（国内 DNS 不被投毒，自有域名）。
- 发布前将 `project.config.json` 的 `urlCheck` 改为 `true`，并把 `appid` 换成真实 AppID。

> 说明：本小程序只是 **自托管 ERP 的移动客户端**，后端仍是你自己的 `erp.mbbm.asia`，不向任何第三方上传数据，符合 MBBM「数据自主」红线。

## 已实现的 ERP 基础功能

| 模块 | 功能 | 对接接口 |
|------|------|----------|
| 登录 | 用户名+密码登录、记住账套、过期自动重登 | `/api/auth/login`、`/api/auth/logout` |
| 工作台 | 库存种类/总件数/偏低预警 KPI、快捷入口 | `/api/inventory` |
| 查货 | 关键字搜索、摄像头扫码查商品、详情抽屉 | `/api/products`、`/api/products/by-code` |
| 开单 | 选仓库/客户 → 扫码或输码加明细 → 改单价/数量 → 提交并出库；**选客户后自动按该客户价目带出单价**（档价 + 专属价覆盖，手动改价不被覆盖，切回散客自动恢复默认售价） | `/api/warehouses`、`/api/customers`、`/api/customers/:id`（`prices.map`）、`/api/customer-prices/by-customer`、`/api/sales`、`/api/sales/:id/confirm` |
| 实时库存 | 分仓筛选、关键字搜索、偏低/缺货高亮 | `/api/inventory` |
| 我的 | 多账套切换、退出登录、业务功能入口 | `/api/workspaces`、`/api/workspaces/switch` |
| 序列号追溯 | 按序列号/编码搜索、状态分布 KPI、单件全链路档案(事件流水+同批兄弟件)、质保临期/过期看板 | `/api/serials`、`/api/serials/stats`、`/api/serials/trace`、`/api/serials/warranty` |
| 发票核销 | 核销看板(净应收/销项待核/进项待收/逾期)、按方向+状态筛选、单张全额核销、逾期 Top 催收 | `/api/invoices/summary`、`/api/invoices`、`/api/invoices/:id/settle` |
| 经营报表 | 概览 KPI、近 14 日销量、热销 TOP、低库存、近 30 天同环比(环比/同比) | `/api/reports/overview`、`/api/reports/sales`、`/api/reports/top`、`/api/reports/low`、`/api/reports/compare` |
| 单据审批 | 待审批 / 已通过 / 已驳回筛选、通过、驳回（原因必填）、审批记录 | `/api/approvals`、`/api/approvals/review`、`/api/approvals/logs` |
| 现场开单族 | 采购入库 / 调拨 / 退货 / 组装拆卸 / 维修工单，均支持移动端提交并确认、序列号选件 | `/api/purchases`、`/api/transfers`、`/api/returns`、`/api/purchase-returns`、`/api/assemble-orders`、`/api/service-orders` |
| 消息与待办 | 消息列表 / 未读数 / 单条与全部已读、经营待办清单 | `/api/messages`、`/api/messages/unread`、`/api/reports/todos` |

## 登录页推广语

网页端、小程序端与 Android 端统一使用同一套价值主张（不出现任何云厂商 / 技术栈品牌名，不写死单一行业）：

- 标语：**进销存 · 财务一体化，一部手机全搞定**
- 特性行：**网页 / 手机 / 平板 多端同步 · 数据云端一体**

（网页端位于 `web/index.html` 登录卡片；小程序端位于 `pages/login/login.wxml` 品牌区；Android 端位于 `android/app/src/main/java/com/xiaomei/erp/ScreenAuth.java` 登录头图区。）

## 已知边界 / 后续可扩展

- 序列号追溯、发票核销、经营报表三大深度模块**已接入**，与 Web 端同源；后续又补齐单据审批、消息、待办与移动端开单族（采购 / 调拨 / 退货 / 组装拆卸 / 维修工单），页面数已增至 17。
  - 发票核销支持单张全额核销与**反核销**（置 `voided` 留痕、待核余额回滚）；接口已支持 `amount` 任意值，部分核销可在详情页补输入金额。
  - 序列号批量登记 `POST /api/serials` 与状态跃迁 `POST /api/serials/transit`（出库 / 装机 / 报废）均已在小程序端接入，不再是只读追溯。
- 注册开通需发邮件到 info@mbbm.asia 申请注册码（与 MBBM-OS 安装序列号同一申请邮箱），小程序端暂未做注册流程（引导至 Web / 官方邮箱）。
- tabBar 暂用纯文字（无图标），如需图标可在 `app.json` 的 `tabBar.list` 每项补 `iconPath`/`selectedIconPath`（PNG，81×81px）。
