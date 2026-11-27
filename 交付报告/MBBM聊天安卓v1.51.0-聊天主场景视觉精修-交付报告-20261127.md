# MBBM 聊天安卓 v1.51.0 — 聊天主场景视觉精修交付报告

日期：2026-11-27
分支：`mbbm-im-v139`（GitHub `MBBM/mbbmchat`）
基线：v1.50.0（浅色主题落地，242 单测 / 8 套变异）

## 一、本轮定位的问题

审查聊天主场景（`activity_chat.xml` / `item_message.xml` / `MessageAdapter`）发现 4 个具体问题，其中 1 个是真实对齐 bug：

1. **对齐 bug（核心）**：我方（自己发送）消息气泡靠右，但**时间戳、引用块、转发来源、表情回应、"有人@我"标记**都靠左。
   - 根因：`MessageAdapter` 只调了 `vh.metaRow.setGravity(...)`，而 `setGravity` 设置的是 `metaRow` **内部子元素**的对齐，对 `metaRow` 自身在父容器 `content` 中的位置无效。`content` 竖排容器从未按方向设置对齐，导致气泡（`bubbleWrap` 单独设了 gravity）靠右、其余附属元素仍停在左侧。
   - 这是"同一条消息内左右两半撕裂"的可见错位，不是风格偏好。

2. **气泡尾巴色差**：我方气泡尾巴硬编码 `0xFFE53935`（偏橙红），而气泡渐变底色是 `accent_red = #C8102E`，两者肉眼可辨色差；浅色主题下尾巴也不跟随（仍固定橙红）。

3. **头像尺寸不一致**：消息行头像 34dp，标题栏对方头像 36dp——同一个人两处大小不同。

4. **层次缺失**：消息列表与底部输入区之间只有 header 下方一条分隔线，输入区上沿无分界，消息区/操作区视觉粘连。

## 二、落地改动

| # | 文件 | 改动 |
|---|------|------|
| 1 | `MessageAdapter.java` | 新增 `vh.content.setGravity(mine ? Gravity.END : Gravity.START)`——一处修复气泡外全部附属元素的方向对齐 |
| 2 | `MessageAdapter.java` | 我方气泡尾巴改 `ThemeColors.brand(...)`（= `accent_red`，随深浅主题），去掉硬编码橙红 |
| 3 | `item_message.xml` | 消息行头像 34dp → 36dp，与标题栏一致 |
| 4 | `activity_chat.xml` | 新增 `divider_input` 分隔线（1px，`@color/border_soft` 令牌，深浅主题各自有值），分离消息区与操作区 |

**刻意保留**：对方气泡尾巴 `0xFF1A1D24`（气泡本体在浅色下仍是深底，刻意不反色，见 v1.50.0）；消息气泡本体深底/红底配浅字的设计不变。

改动均为结构性/令牌化，视觉等值或修复错位，未改实时通道、E2EE、发送可靠性等逻辑。

## 三、判据与变异反证

新增 `ChatVisualTest`（6 条 V1~V6），每条定位到具体文件 + 属性，防"出现过 setGravity 就算修了"的假绿：

- V1 content 容器按 mine 整体 END/START 对齐
- V2 不得只靠 metaRow 内部 gravity 冒充修复
- V3 我方尾巴走 `ThemeColors.brand` 令牌、无硬编码橙红
- V4 消息行头像 36dp 且与标题栏一致
- V5 `divider_input` 分隔线存在且用 `border_soft` 令牌（非硬编码色）
- V6 `border_soft` 在深浅两套主题都有定义

新增 `mut_chat_visual.sh`：6 个变异注入 → 逐个精确红 → 逐字节还原 → 全绿复核。

## 四、验收结果

- **单测：248 / 248 全绿**（242 基线 + 6 条聊天精修判据）
- **新变异：`mut_chat_visual.sh` 7 / 7**（6 变异精确红 + 还原后全绿 + 4 文件逐字节一致）
- **九套变异全量回归**：见下方提交前汇总
- `mergeDebugResources` + `compileDebugJavaWithJavac` 通过
- `git diff --check`、`bash -n`、shellstyle、XML 88 文件良构 全过

## 五、边界（诚实说明）

- 本轮是**静态结构判据 + 变异反证**，未在真机做像素级截图对比；对齐 bug 的根因（setGravity 作用域）与修复（content 级 gravity）是 Android 布局的确定语义，判据锁定到具体代码行。
- 未改浅色主题下气泡本体的深底设计（v1.50.0 刻意保留），仅尾巴随品牌令牌。
- 未读徽章、输入栏内部间距本轮未动，聚焦已定位的 4 个问题。
