# MBBM 聊天 Android v1.42.0 — 实时同步响应与 UI 精修

- 日期：2026-11-26
- 版本：`versionCode 219` / `versionName 1.42.0`
- 产物：`MBBM/MBBM-P2P3/artifacts/MBBM聊天_v1.42.0.apk`
- SHA256：`825827475da10eb3934c3f346e5b3ae36ff2e63850409c440bdd2a07bfa3efe7`

## 一、目标

承接「继续推进安卓端优化，提高实时同步信息响应，UI 优化」。不改后端协议、不动密钥，只改 Android 客户端的同步链路与可读样式。

## 二、实时同步响应

### 1. SSE 静默掉线不再「挂着不动」
- 旧 `SseClient` 的 `setReadTimeout(0)` 依赖服务端 `: ping` 保活：若网络静默断开（无 FIN），流会永远挂住，消息再也不来且没有重连。
- 现按设计卡常量 `READ_TIMEOUT_MS=15000`（服务端约 2s 一发 ping）设读超时，15s 无字节即抛超时并进入退避重连；服务端 events 缓冲负责补推。

### 2. 重连更快、且不会永久停流
- 旧实现固定 2.5s 退避，且 40 次失败计数在整个进程生命周期内**只增不减**：App 不杀进程就可能累计到上限后再也不重连。
- 新增 `RealtimeLogic.nextBackoffMs()`：500ms → 1s → 2s → 4s → 8s 封顶；**成功连接即清零连续失败次数**，弱网闪断首连恢复比旧版快 5 倍，长时间掉线也不会高频空转。

### 3. 消息接收离开主线程
- 旧 `ChatRepository.handleIncoming()` 由 SSE 主线程回调直接进入：E2EE 解密 + SQLite 写入 + 全列表通知都压在 UI 线程，突发消息会卡住气泡动画和滚动。
- 现用 `sse-incoming` 单线程池**按序**处理解密/落库/标已读；只有 `chatListener.onNewMessage()` 回抛主线程，因此消息顺序不变、主线程不再等 IO。
- 消息/回执/撤回/表情/在线状态等高频事件把会话列表刷新合并到 100ms 一帧（`notifyListenersSoon()`），突发 N 条只重排一次列表。

## 三、UI 优化

- 品牌色与桌面设计卡 `@mbbm-tokens` 对齐：主色 `#E53935` → **`#C8102E`**，浅红 `#FF5252` → `#E6304A`，深红 `#C62828` → `#A00D23`。
- 次级文字提亮：`text_dim #888888 → #A8AEB7`（卡片上对比度 5.14→**8.16**）；`text_faint #555555 → #7C848F`（底色上 2.57→**5.07**，旧值低于 WCAG 4.5）。
- 消息行距 2dp→3dp；消息时间/转发来源/已编辑、会话时间与未读角标 11sp→12sp；气泡组里写死的灰色改为 `@color/text_dim`，后续改令牌可统一生效。

## 四、验证

- **单测 176/176 PASS**（基线 170，本轮新增 6 条）：
  - `RealtimeLogicTest` R1~R2：退避序列夹逼、读超时/合并窗口边界。
  - `AndroidRealtimeUiTest` R3~R6：退避/读超时/失败清零接线、消息离主线程与 UI 回抛、品牌色与对比度、布局字号——静态断言全部定位到方法体，避免「类里出现过就算接上」的假绿。
- **变异自测 5/5 PASS**（`mut_realtime_ui.sh`）：
  - V1 退避退回固定 2.5s → 精确红 R3；V2 读超时改回 0 → 精确红 R3；V3 消息回主线程 → 精确红 R4；V4 品牌色退回旧红 → 精确红 R5；还原后 176 全绿且三个源文件逐字节一致。
- `./gradlew assembleDebug --offline` **BUILD SUCCESSFUL**；`aapt dump badging` 实测 `versionCode=219 / versionName=1.42.0 / minSdk=26 / targetSdk=34`。

## 五、说明与遗留

- 本轮只改 Android 客户端；worker/Web/密钥均未动，协议保持兼容（仍走 `/api/stream` SSE）。
- 未接真实 Android 真机做端到端时延采样；本报告中的响应提升是**结构性可证**（首次重连 2.5s→0.5s、静默掉线从无限等待→≤15s 检测、主线程不再做解密/落库），不冒充实测延迟数字。
- 仓库根目录遗留的 `mut_*.log` / `restored_*.log` 是上一轮变异产物，本轮未触碰、未提交。
