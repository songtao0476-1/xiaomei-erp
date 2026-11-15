# 小莓 ERP（xiaomei-erp）

面向小微企业的**进销存 + 财务一体化**系统。

一套后端、三端同源：Web 单页应用、微信小程序、Android 原生客户端，共用同一个 Cloudflare Worker API 与同一份 D1 数据库。一个账号可管理多个账套，开箱即用，无需自建服务器。

- 线上入口：<https://erp.mbbm.asia>
- 后端形态：Cloudflare Workers + D1 + R2 + KV + Workers AI（Serverless，无固定服务器成本）
- 客户端：Android 原生（Java，自绘 UI 组件）+ Web SPA + 微信小程序

---

## 一、功能概览

| 业务域 | 能力 |
| --- | --- |
| 采购 | 采购单、采购退货、供应商报价、采购申请单（审批流转） |
| 销售 | 销售单、销售退货、销售报价、价格来源追溯、批次/序列号 |
| 库存 | 出入库、调拨、盘点、货架位管理、库存预警、智能补货建议 |
| 财务 | 会计科目、凭证、总账、报表、应收应付账龄、发票、试算平衡、期初开账 |
| 客户与营销 | 客户档案（CRM）、会员、优惠券、积分 |
| 组织与权限 | 多账套（workspace）、成员、RBAC 角色权限、审批流、模块开关 |
| 人资与目标 | 员工档案、考勤、目标（OKR 式）管理 |
| 智能能力 | Workers AI：自然语言查数、一句话开单、销售洞察、智能补货 |
| 平台能力 | 实时消息、二维码/单据分享渲染、单据打印渲染、回收站、操作审计 |

> 详细接口分组见 `worker/src/index.js`（`/api/*` 路由），业务数据层集中在 `worker/src/store.js`。

## 二、技术栈

| 层 | 选型 |
| --- | --- |
| 后端运行时 | Cloudflare Workers（ES Module，纯 Web Crypto，无 Node 兼容层依赖） |
| 数据库 | Cloudflare D1（SQLite），47 个顺序迁移脚本 |
| 对象存储 | Cloudflare R2（商品图片、单据附件） |
| 缓存 / 实时 | Cloudflare KV（`REALTIME` 绑定） |
| AI | Workers AI（`AI` 绑定，模型在边缘直跑，不经第三方） |
| 前端 | 单文件 SPA（`web/index.html`），与 API 同域部署，免跨域 |
| 小程序 | 微信小程序原生框架（`weapp/`） |
| 安卓 | Java + AndroidX，自绘 UI 组件，AGP 8.5 / Gradle 8.9 / JDK 17 |
| 部署 | wrangler（`worker/wrangler.toml`） |

## 三、目录结构

```
xiaomei-erp/
├── android/              # Android 原生客户端（Gradle 工程）
│   └── app/src/main/java/com/xiaomei/erp/
├── worker/               # Cloudflare Worker 后端
│   ├── src/
│   │   ├── index.js          # 路由与接口实现
│   │   ├── store.js          # 业务数据层（单据 / 库存 / 财务流水）
│   │   ├── accounting.js     # 会计科目、凭证、报表
│   │   ├── aiorder.js        # 一句话开单：解析 → 匹配 → 落库
│   │   ├── ai.js             # Workers AI 调用封装
│   │   ├── shareRender.js    # 单据分享页渲染
│   │   ├── statementRender.js# 对账单渲染
│   │   ├── qrcode.js         # 二维码生成
│   │   └── realtime.js       # 实时消息
│   ├── schema_migrations/    # D1 迁移脚本（按序号叠加，勿改历史）
│   └── wrangler.toml         # 生产配置（erp.mbbm.asia）
├── web/                  # 前端 SPA（index.html / pay.html / vendor）
├── weapp/                # 微信小程序
├── test/                 # 契约测试与冒烟测试（node / part1* / helpers）
├── tools/                # 开发与运维脚本（本地联调、截图、构建守护等）
└── .github/workflows/    # CI（Android 构建）
```

## 四、本地开发

前置：Node.js 18+、Python 3、JDK 17、Android SDK（仅构建安卓端需要）。

```bash
# 1) 安装后端依赖
cd worker && npm install

# 2) 本地联调（wrangler dev --local，不触碰生产域名与生产库）
bash tools/dev_local.sh start        # 默认 127.0.0.1:8788，可用 PORT 覆盖

# 3) 前端静态资源由 Worker 的 assets 绑定直接托管，无需另起服务
```

## 五、部署（三段式：迁移 → 部署 → 验证）

```bash
# ① 数据库迁移（有 schema 改动才执行，按序号叠加）
cd worker
npx wrangler d1 execute xiaomei-erp-d1 --remote --file=schema_migrations/0XX_xxx.sql

# ② 部署 Worker（必须带 --config，否则 assets 目录会被误解析到仓库根）
npx wrangler deploy --config wrangler.toml

# ③ 线上验证
curl -s -A "Mozilla/5.0" https://erp.mbbm.asia | head        # 首页特征串
curl -s -o /dev/null -w "%{http_code}\n" https://erp.mbbm.asia/api/reports/xxx  # 期望 401
```

前端随 Worker 的 `assets` 一起发布，部署后三端即时同源生效。云端预览环境使用独立配置 `worker/wrangler.preview.toml`（`workers.dev` 域名 + 预览库，不绑自定义域名、不触碰生产）。

## 六、Android 构建

```bash
cd android
./gradlew assembleDebug      # 调试包，无需签名材料
./gradlew assembleRelease    # 签名包，需要签名材料（见下）
```

签名相关文件**不入库**（`.gitignore` 已排除 `*.keystore`、`local.properties`、`*.apk`）：

- `android/mbbm-release.keystore`
- `android/local.properties` 中的 `MBBM_RELEASE_STORE_PASSWORD`、`MBBM_RELEASE_KEY_PASSWORD`

### CI（GitHub Actions）

`.github/workflows/android.yml`：push / PR 到 `main` 或手动触发，Temurin JDK 17 + Gradle 缓存。

- **未配置 Secrets** → 自动回退构建 `assembleDebug`
- **已配置 Secrets** → 构建签名 `assembleRelease`

需要的仓库 Secrets：

| Secret | 说明 |
| --- | --- |
| `ANDROID_KEYSTORE_B64` | 签名证书的 Base64：`base64 -i android/mbbm-release.keystore \| pbcopy` |
| `MBBM_RELEASE_STORE_PASSWORD` | keystore 密码 |
| `MBBM_RELEASE_KEY_PASSWORD` | key 密码 |

产物以 artifact `xiaomei-erp-apk` 上传，保留 30 天。

## 七、开发约定

1. **迁移只增不改**：`schema_migrations/` 历史文件禁止修改，新增一律取下一个序号。
2. **二进制资源零入库**：APK、keystore、`local.properties`、构建产物一律不入库。
3. **前后端同域**：前端通过 Worker `assets` 托管，接口走相对路径 `/api/*`，不写死绝对域名。
4. **测试先行**：涉及单据链路的改动需同步补 `test/node/` 下的契约测试。
5. **提交信息**：中文，遵循 `类型(范围): 说明`，如 `fix(erp): 修复采购申请卡片变量重名导致的编译失败`。

## 八、说明

本仓库为私有项目快照，源码与数据结构仅限授权成员访问。仓库内的账号、密码、令牌均为测试假值。
