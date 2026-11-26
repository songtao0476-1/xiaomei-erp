# MBBM 聊天安卓 v1.43.0 —— WS 实时通道（毫秒级直推）交付报告

日期：2026-11-26　｜　版本：v1.43.0（versionCode 220）　｜　真源仓：MBBM-P2P3/IM-GH（分支 mbbm-im-v139）

## 一、目标与结论

承接「优化」与「提高实时同步信息响应」主题。此前安卓端消息实时通道只有 SSE（`/api/stream`，
后端 events 表轮询约 POLL_MS 一拍），而 Web 端早已用 WS（`/api/ws`，Cloudflare Durable Object
毫秒级直推）并保留 SSE 回退。本轮把安卓对齐到 **WS 优先 + SSE 回退**，把消息送达从「轮询间隔」
降到「写库即推」。worker/Web/密钥均未改，协议向后兼容。

后端事实（`src/worker.js`，已核实）：`pushEvent()` 双通道——写 events 表（SSE 轮询兜底）后
`notifyHub()` 直推接收方 DO 的 WebSocket 网关；DO 升级端点为 `/api/ws?pin=&token=`，
帧格式与 SSE 完全相同 `event: <type>\ndata: <json>\n\n`。因此安卓只需换传输层，上层事件分发可复用。

## 二、改动

### 1. 新增 `WsTransportLogic`（纯 Java，可 JVM 单测）
- `parseFrame()`：解析 `event:/data:` 帧，容错 CRLF、data 前导空格、多 data 行、缺 data；
  心跳/ retry 指令帧返回 null 忽略。
- `wsUrl()`：https→wss 换协议，pin/token 走 URL 编码，沿用 `client.getBaseUrl()` 自定义端点。
- `shouldFallbackToSse(everOpened)`：握手阶段就失败（从未 open）→回退 SSE；运行中断线留在 WS 退避。

### 2. 新增 `WsClient`（Java-WebSocket，依赖已在 build.gradle）
- 语义对齐 Web 端已验证的 `StreamClient`：只有收到 `hello` 才算通道真活并清零失败计数；
  运行中断线走 `RealtimeLogic.nextBackoffMs` 退避；2s 看门狗查 `isOpen()` 防 close 握手卡死；
  握手失败回调 `onFallback()` 交上层切 SSE，不误报为运行中断线。
- 事件经主线程回抛，与 SSE 共用一个 `dispatchRealtimeEvent`。

### 3. `ChatRepository` 双通道重构
- `startRealtime()`：WS 优先（有 pin 即建 WS），无 pin / 握手失败回退 SSE；幂等。
- 抽出 `dispatchRealtimeEvent` + `onRealtimeState`：WS/SSE 共用同一份事件分发与重连补拉，
  杜绝两通道各写一套造成行为漂移（v1.42.0 的 message 离主线程、100ms 合并刷新全部保留）。

## 三、验证

- **单测 182/182 PASS**（基线 176，新增 6 条）：
  - `WsTransportLogicTest` W1~W5：帧解析（含 hello/多 data/CRLF/噪声帧）、wss URL + 编码、回退判定。
  - `AndroidRealtimeUiTest` R7：WS 优先 + baseUrl + 回退接线、两通道共用分发、hello 门控、退避/看门狗。
  - R4 判据随方法改名同步迁移到 `dispatchRealtimeEvent` 方法体（仍防「类里出现过即算接上」）。
- **变异自测 8/8 PASS**（`mut_realtime_ui.sh`，原 5 + 新增 3）：
  - V5 把 wss 改回 https → 精确红 W4；V6 抹掉 onFallback 里的 startSse → 精确红 R7；
    V7 把握手失败误当运行中断线 → 精确红 R7。还原后 182 全绿，5 份源码逐字节一致。
- 🔴 **变异自测抓到一次判据假绿**：V6 初版 R7 只断言 `onFallback()` 字符串「出现过」，
  注入后仍全绿；改为定位 `onFallback()` 方法体并断言含 `startSse(tk);` 后精确红。
- `assembleDebug --offline` **BUILD SUCCESSFUL**；`aapt` 实测 `versionCode=220 / versionName=1.43.0 /
  minSdk=26 / targetSdk=34`；dex 中确认含 `org.java_websocket` 类。
- APK `artifacts/MBBM聊天_v1.43.0.apk`，SHA256 `f9648aba699d670e80f24efc2ae991504464cdb317e09f806c8996da7db3f35e`。

## 四、说明与遗留

- 本轮只改安卓客户端；worker/Web/密钥未动，仍走 `/api/stream` + `/api/ws` 双端点协议。
- 无真机端到端时延采样：本轮「毫秒直推」是**结构性可证**（后端 pushEvent 直推 DO + 安卓已接 WS
  优先通道），不冒充实测延迟数字。如需真机抓包对比，下一步可接真机跑一轮。
- 仓库根遗留的 `mut_*.log` / `restored_*.log` 是历史变异产物，本轮未触碰、未提交。
