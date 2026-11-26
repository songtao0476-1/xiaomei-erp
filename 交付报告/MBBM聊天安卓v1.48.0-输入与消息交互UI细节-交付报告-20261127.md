# MBBM 聊天安卓 v1.48.0 — 输入与消息交互 UI 细节交付报告

日期：2026-11-27
仓库：MBBM-P2P3/IM-GH（分支 mbbm-im-v139）
版本：versionCode 225 / versionName 1.48.0

## 本轮定位

v1.42~v1.47 已解决实时通道、列表可靠性、发送可靠性与定时 E2EE。本轮聚焦**输入栏与消息交互的细节缺口**——这些都是此前门禁完全未覆盖、但用户每天都会碰到的小问题。经只读审查（两个独立视角：消息/输入栏交互、资源/无障碍）确认 6 项真实缺口，本轮落地其中 5 项低风险改动，worker / Web / 密钥均未触碰。

## 修复内容（只改安卓端）

### 1. 撤回成功后本端气泡不收敛（S1）
- 现象：长按撤回自己的消息，Toast 提示「已撤回」，但气泡仍是原文，需退出重进才变灰条；用户会误判失败而重复操作。
- 根因：`ChatRepository.revoke()` 只改 store，Activity 的 `onResult` 仅 Toast，没有局部刷新（对比 `burnMessage()` 主动 refresh）。即便 SSE 回投也有一次网络往返。
- 修复：`onLongClick` 撤回分支的成功回调里，仅当 `Boolean.TRUE.equals(ok)` 时调用 `adapter.markRecalledLocal(m.id)`（该方法已存在，局部刷新不跳动）；失败不误撤回。

### 2. 图片发送失败后引用串味（S2）
- 现象：先设引用再发图，上传失败后引用条残留；随后发下一条文字会隐式带上过期引用。上传期间新设的引用还会被旧请求成功回调误清。
- 根因：`onActivityResult` 只在 `onResult` 里 `clearReply()`，失败路径遗漏；且发送时直接读 `pendingReply` 而非快照。
- 修复：与文本/语音路径一致——发送前把引用三元组快照到 final 局部变量并立即 `clearReply()`，成功回调不再清理。

### 3. 空/纯空格输入时发送键无反馈（S7）
- 现象：发送按钮恒高亮，空内容点击后毫无变化，用户怀疑触屏或网络故障。
- 修复：抽出纯逻辑 `InputUiLogic.canSend(CharSequence)`；输入框 `afterTextChanged` 同步 `btnSend.setEnabled` + `setAlpha(0.45)`；进入会话时按当前草稿初始化状态；新增 `bg_send.xml` selector（disabled 灰 / pressed 深红 / 常态品牌红）。`doSend()` 的 trim 判空保留作第二道防线。

### 4. 第三方输入法发送键无效（S8）
- 现象：多行输入框的发送键被某些输入法上报为 `IME_ACTION_DONE` 或 `IME_NULL + KEYCODE_ENTER`，原代码只认 `IME_ACTION_SEND`。项目里已有 `InputPolicy.isSendAction` 能覆盖，却从未接线（死代码）。
- 修复：`OnEditorActionListener` 改走 `InputPolicy.isSendAction(actionId, 0)`；刻意传 0 作 keyCode，保留多行输入时硬回车换行。

### 5. 聊天页无障碍标注与窄屏标题（资源细节）
- 聊天页 `btn_back / img_avatar / btn_search / btn_more / btn_image / btn_send` 六个核心控件补 `contentDescription`（此前全仓 35 个 ImageView 无标注，且 Java 侧 setContentDescription 出现 0 次），TalkBack 下可朗读动作。
- `tv_name / tv_sub` 补 `maxLines=1 + ellipsize=end`，320dp 窄屏或大字体下长群名不再撑破 56dp 标题栏。

## 验证

- 单测 **231/231 PASS**（新增 I1~I3、C1~C2 之外的 D1~D6 共 9 条）
- 新增 `mut_ui_details.sh` **11/11 PASS**：V1~V10 共 10 个变异全部精确红在预期断言，还原后 4 份源码逐字节一致、231 单测全绿
- 回归五套既有变异门禁：`mut_send_reliability.sh` 14/14、`mut_ui_reliability.sh` 10/10、`mut_realtime_ui.sh` 16/16、`mut_schedule_e2ee.sh` 14/14、`mut_ci_workflow.sh` 4/4
- `assembleDebug --offline` 成功；aapt 确认 versionCode 225 / versionName 1.48.0
- `git diff --check`、`bash -n`、shellstyle 门禁全通过
- APK SHA256：`c801c1b0c3ee8f232a79057b0725a0ca902f7ba7f406480523739f102d1821a4`
- 线上分段下载重算 SHA 与本地逐字节一致

### 变异过程中的判据校正
- V7 用 `android:contentDescription="@null"` 顶替真实描述，初版判据只查属性名存在导致假绿；已收紧为排除 `@null`/空串，V7 重新精确红。
- V3 初版变异把「发送前清理」整段删掉，先命中 D2 的「必须存在清理」而非排序断言；改为把清理挪到成功回调后，精确命中「引用必须在发图之前清理」。
- 变异脚本统一 `--rerun-tasks`：本轮判据读取 XML/drawable 等外部资源，gradle 增量会复用旧测试 XML 造成假绿（上一轮 CI 变异踩过的坑）。

## 发布与留痕

- 应用商店已上架 v1.48.0（条目唯一、versions=1）
- GitHub：待推送（见下方提交信息）
- Gitea：报告归档
- worker / Web / 密钥：未改动；仓库根 4 个历史变异日志未触碰

## 边界

- 本轮未做草稿结构化（@提及/引用随会话恢复）、聊天页空态与断网提示条、多选全选、滚动锚点保持——这些改动面更大，属于后续可选优化，本轮不混进来以控制风险。
- 无障碍仅补聊天页核心控件，其余 29 处 ImageView 标注、动态图片替代文本未纳入本轮。
- 无真机 TalkBack / 窄屏截图实测，结论是结构性修复 + 单测/变异/编译/发布一致性，不冒充实测可得性数字。
