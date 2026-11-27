# MBBM 聊天安卓 v1.50.0 — 浅色主题落地

日期：2026-11-27
分支：`mbbm-im-v139`
版本：`1.50.0`（versionCode `227`）

## 目标与结论

在 v1.49.0 已备齐设计令牌的基础上，把浅色主题真正落地到安卓端。做法与 Web 端 v1.46 的 `localStorage.mbbm_theme` 口径一致：**默认深色，用户显式切换，偏好持久化**。

关键架构选择：**深色真源 `values/colors.xml` 一个字节都不改**，浅色值全部放在 Android 标准 `values-notnight/` 覆盖层。这样 v1.49.0 既有的品牌/令牌判据（以及更早的 231 条单测）完全不受影响，避免「修主题把老判据带跑偏」。

## 落地内容

### 1. 资源层

| 文件 | 作用 |
| --- | --- |
| `values-notnight/colors.xml` | 浅色令牌覆盖层，逐项对齐桌面设计卡 `@mbbm-tokens light` |
| `values/bools.xml` / `values-notnight/bools.xml` | 状态栏图标 `light_status_bar`：深 false / 浅 true |
| `values/themes.xml` | `android:windowLightStatusBar` 从写死 `false` 改为 `@bool/light_status_bar` |

浅色关键值：bg `#E8EAED`、surface `#FFFFFF`、surface-2 `#DDE0E4`、elevated `#D6DAE0`、primary `#B00D24`、text `#14171A`、text-dim `#4C525A`、border `#D2D6DB`、border-soft `#E3E6E9`、muted `#5C636B`、success `#2A7448`、warn `#85600F`、danger `#B00D24`、icon-tint `#3A4048`、link `#0B57D0`（白底链接需 ≥4.5 对比度）。

`ic_launcher_background` 两套资源恒为 `#0A0B0E`——桌面图标不随主题变色。

### 2. 运行时接线

- `Pref.K_THEME = "mbbm_theme"`：`"dark"`（默认）/`"light"`。
- 新增纯逻辑 `ThemeLogic`：normalize / next / nightMode / label + WCAG 对比度计算，零 Android runtime 依赖，便于 JVM 精确判据。
- `MBBMImApp.onCreate()` 在任何 Activity 创建前调用 `AppCompatDelegate.setDefaultNightMode(...)`。
- 设置页新增「外观：深色/浅色（点击切换）」，点击后写偏好、切模式、`recreate()` 即时生效。

### 3. 浅色陷阱修复

浅色主题最容易出现「白底白字 / 白图标」，本轮逐一排除：

- **13 个图标 drawable、35 处** `#E8E8E8`（描边/填充）→ `@color/icon_tint`。深色视觉近似不变，浅色下变深墨色。
- **14 处布局硬编码深底** → 主题化令牌：会话/频道/朋友圈页的 `#0A0B0E`/`#0E0F13`/`#0E0E0E`/`#15181F`/`#1B1E26`/`#1A1D24`。新增 4 个专用 token 保留深色原值，深色视觉零变化。
- **6 个局部底色**（引用块、日期药丸、发送禁用态、多选未选态）→ 主题化 token，深色值即原硬编码。
- **7 个 Java 文件的动态色** 统一走新增 `ThemeColors`：登录结果、频道订阅/管理、阅后即焚角标、会话草稿、消息状态与发送者名、设置页文字。红底按钮文字恒走 `on_primary`，不随主题反转。
- 刻意保留：消息气泡本体跨主题保持深底/红底配浅字（对方气泡不变浅，避免白字不可见）；用户显式选择的「霓虹渐变/深空蓝」聊天背景保持深色；图片查看器半透明蒙层保持原样。

## 验证

| 项目 | 结果 |
| --- | --- |
| 全量单测 | **242 / 242**（231 基线 + 4 设计令牌 + 7 浅色主题） |
| 新增 `mut_light_theme.sh` | **9 PASS / 0 FAIL**（8 个变异精确红 + 逐字节还原后全绿） |
| 既有 7 套变异 | 全绿（realtime_ui / ui_reliability / send_reliability / schedule_e2ee / ui_details / ci_workflow / design_tokens） |
| 资源合并 + Java 编译 | 通过 |
| `assembleDebug --offline` | 通过 |
| XML 良构 | 88 文件全通过 |
| `git diff --check` / bash -n / shellstyle | 全通过 |

新增判据 `LightThemeTest` T1~T7 分别锁：浅色值对齐设计卡、覆盖完整且深色真源未被污染、两套配色 WCAG 对比度（正文 ≥4.5 / 图标 ≥3）、状态栏标志、主题纯逻辑、运行时接线、图标与动态色无浅底白字。

## 变更文件

- 新增：`ThemeLogic.java`、`ThemeColors.java`、`LightThemeTest.java`、`mut_light_theme.sh`、`values-notnight/colors.xml`、`values-notnight/bools.xml`、`values/bools.xml`。
- 修改：版本、主题/颜色/布局/图标资源共 30 余处，7 个 Java 文件的动态色接线。
- 深色真源 `values/colors.xml` 仅**追加** 10 个主题化局部底色 token，既有颜色值零改动。

## 边界

- 未做真机截图对比；结论是资源层 + 令牌一致性 + WCAG 对比度 + 变异反证，不冒充实测视觉数字。
- 浅色切换由应用内显式控制，不跟随系统深色模式（与 Web 端口径一致）。
- 聊天背景两种深色主题（霓虹/深空蓝）与浅色 App 主题并存，属于用户显式选择，未做自动反色。
