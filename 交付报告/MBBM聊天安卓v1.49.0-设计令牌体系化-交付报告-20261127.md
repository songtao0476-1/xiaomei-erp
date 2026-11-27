# MBBM 聊天安卓 v1.49.0 — 设计令牌体系化交付报告

日期：2026-11-27
仓库：MBBM-P2P3/IM-GH（本地 `MBBM/mbbmchat`，分支 `mbbm-im-v139`）
版本：versionCode 226 / versionName 1.49.0（基线 3ff7fb1 / v1.48.0）
定位：响应用户「安卓端 UI 要提高设计」，方向选定**设计令牌体系化**（用户确认）

## 1. 审查结论（动手前，只读）

| 项 | 现状 | 问题 |
|---|---|---|
| 桌面设计卡 `~/Desktop/设计卡.html` | `@mbbm-tokens` 完整：surface / surface-2 / elevated / border / border-soft / muted / success / warn / danger / icon-tint / on-primary + 字号 fs-xs~3xl + 圆角 r-sm~xl + 间距 sp-1~6 | 单一真相源 |
| 安卓 `colors.xml` | 仅 9 色（bg_black/bg_dark/bg_card/accent_red 三阶/text 三阶） | 缺全部语义色 |
| 安卓 `dimens.xml` | 仅 3 项（pad/avatar/radius） | 无字号/圆角/间距阶梯 |
| 全仓硬编码 | **226 处 XML + 65 处 Java** | 同一红有 `#E53935`/`#FF6B6B`/`#59E53935` 多种写法，无法统一换色 |
| Web 端 | v1.46 已做浅色主题并消费完整令牌 | 安卓端落后 |

结论：**设计水准的根因不是某个控件不好看，而是没有语义令牌层**。品牌主色 `#C8102E` v1.42 已对齐，本轮不碰。

## 2. 改动（只改安卓端，17 资源 + 2 新文件 + 版本号）

### 2.1 补齐令牌体系（对齐设计卡 dark 令牌）
- `values/colors.xml` 纯新增 14 个语义色：surface `#16191E`、surface-2 `#15181D`、elevated `#23272D`、border `#3A4048`、border-soft `#24282E`、muted `#8C939C`、on-primary `#FFFFFF`、success `#3A9C61`、warn `#B07C1E`、danger `#E6304A`、link `#4FA3FF`、icon-tint `#C9CED6`、primary-strong `#A00D23`、primary-soft `#29C8102E`。旧 9 色保留不删（已接门禁断言与全仓引用）。
- `values/dimens.xml` 纯新增 17 项阶梯：字号 fs_xs~fs_3xl（11/12/13/15/18/22/30sp）、圆角 r_sm~r_xl（8/12/16/22dp）、间距 sp_1~sp_6（4/8/12/16/24/32dp）。旧 3 项保留。

### 2.2 核心页面硬编码收敛（21 处，视觉等值）
| 语义 | 旧硬编码 | 令牌 | 落点 |
|---|---|---|---|
| 错误红 | `#E53935`/`#FF6B6B` | `@color/danger` | @我 标记、多选删除、朋友圈删除/发布、频道发布、编写页删除、选择态角标 |
| 链接蓝 | `#4FA3FF` | `@color/link` | 气泡 textColorLink、频道搜索/订阅/上下翻、进入频道 |
| 在线绿 | `#39D353` | `@color/success` | 会话列表 / 联系人在线点 |
| 边框 | `#2A2D34`/`#33373F`/`#1A1C22` | `@color/border_soft`/`@color/border` | 输入框、日期胶囊、chip、抽屉项、标题栏分隔线 |
| 表面 | `#23262E` | `@color/elevated` | chip 底 |
| 圆角 | `12dp` | `@dimen/r_md` | chip |

### 2.3 门禁（新增 4 条单测 + 8 变异反证）
- `DesignTokensTest.java` T1~T4：
  - T1 语义色逐值对齐设计卡（14 项 `assertEquals`）；
  - T2 字号/圆角/间距阶梯完整且值正确（17 项）；
  - T3 核心页面语义色走令牌（@我→danger、删除→danger、气泡链接→link、在线点→success、输入框边框→border_soft、chip→elevated/border/r_md）；
  - T4 15 个核心页面/7 种旧硬编码清零（防回流）。
- `mut_design_tokens.sh` V1~V8：令牌值改错、字号/圆角/间距阶梯改错、各语义色退回硬编码 —— 8 个变异全部精确红在预期断言，逐字节还原后全绿。

### 2.4 真实断点（先红后绿）
XML 注释内出现设计卡令牌名 `--mbbm-*`，aapt `mergeDebugResources` 报错「注释中不允许出现字符串 `--`」。修复：注释体改写为「设计卡 surface」等无双横线表述（第一次用正则批量替换误伤了 `<!--`/`-->` 定界符，已重写文件修正）。`mergeDebugResources` 复跑通过。

## 3. 验证

| 门禁 | 结果 |
|---|---|
| 全量单测 `testDebugUnitTest --rerun-tasks` | **235/235 PASS**（231 基线 + T1~T4） |
| `mut_realtime_ui.sh` | 16 PASS / 0 FAIL |
| `mut_ui_reliability.sh` | 10 PASS / 0 FAIL |
| `mut_send_reliability.sh` | 14 PASS / 0 FAIL |
| `mut_schedule_e2ee.sh` | 14 PASS / 0 FAIL |
| `mut_ui_details.sh` | 11 PASS / 0 FAIL |
| `mut_ci_workflow.sh` | 4 PASS / 0 FAIL |
| **`mut_design_tokens.sh`（新增）** | **9 PASS / 0 FAIL** |
| 变异合计 | **78 PASS / 0 FAIL** |
| `assembleDebug --offline` | 成功，v1.49.0 / versionCode 226 |
| `git diff --check` / `bash -n` / shellstyle | 全过 |
| 85 个 XML 良构 | 全过 |

APK：`app/build/outputs/apk/debug/MBBM聊天_v1.49.0.apk`，35,039,625 B，
SHA256 `81c9ed28ab3e5709f4430780553b1bc14ed48eba6230b545f242d726fb218568`。

## 4. 边界与后续

- 本轮**未做**浅色主题（用户单独方向）：令牌已备齐，后续可在 `values-night` / 主题切换落地，无需再改色值。
- Java 侧 65 处 ARGB 硬编码（主要在 `MessageAdapter` / `ConversationAdapter`）**未收敛**：这些是 `setTextColor(0xFF…)` 调用，收敛需引入 typed array 或 `ContextCompat.getColor`，改动面大，留待后续单独一轮。
- `#E8E8E8` 等中性文字色（44 处）保留：它们语义上是 text_primary 的近似值，视觉等值，本轮聚焦语义色（错误/链接/成功/边框/表面）。
- 未做真机截图对比：本轮是结构性令牌化 + 单测/变异/编译一致性，不冒充实测视觉数字。

## 5. 复跑命令

```bash
cd MBBM/mbbmchat
bash gradlew testDebugUnitTest --offline --rerun-tasks
bash mut_design_tokens.sh          # 9/9
# 其余六套变异见第 3 节
bash gradlew assembleDebug --offline
```
