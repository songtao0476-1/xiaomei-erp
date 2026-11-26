# MBBM 聊天安卓 v1.44.0 —— 实时通道可靠性修复交付报告

日期：2026-11-26　｜　版本：v1.44.0（versionCode 221）　｜　真源仓：MBBM-P2P3/IM-GH（分支 mbbm-im-v139）

## 一、目标与结论

承接「优化」。v1.43.0 已把安卓实时通道改为 WS 优先 + SSE 回退，但只读审查发现该版本的结构性正确性仍缺关键闭环：WS 收到 hello 后没有上报 connected，断线重连后的补拉（catchUp）从不触发；`everOpened` 在 HTTP upgrade 时就置位，服务端只 upgrade 不发 hello 时将永远不回退 SSE；看门狗检测到半开连接后只调用 `onDown()`，旧 socket 未清空，重连任务被 `ws == null` 守卫永久挡掉。

本轮修复这三类会导致「App 在线但消息永久不到」的 P0/P1 缺口，并顺手补齐自定义服务器回退域名、单通道互斥、换号/退出清理与非 ASCII 凭据编码。**worker / Web / 密钥均未改动，协议保持兼容。**

## 二、根因与改动

### 1. hello 必须上报 connected（P0）
- 新增纯 Java `WsChannelState`：会话级 `everHelloed` 决定回退判定；连接级 `helloReportedForCurrentSocket` 保证每条连接只上报一次 connected。
- `WsClient.onMessage()` 在 hello 分支执行 `if (channelState.onHello()) postState(true);`。重连新 socket 会重置连接级标记，因此断线恢复会重新补拉当前会话与会话列表，而不是永久静默。

### 2. upgrade 成功不等于通道活（P0）
- `WsClient.onOpen()` 改为调用 `channelState.onOpen()`（明确 no-op）；`everOpened` 语义收紧为 `everHelloed`。
- 服务端只完成 upgrade 不发 hello 就关闭时，`shouldFallbackOnClose()` 返回 true，走 SSE 回退，不再无限 WS 退避。

### 3. 看门狗能真正收尾重连（P1）
- `check()` 对 `c != null && !c.isOpen()` 的半开 socket 调 `c.closeConnection(1006, "watchdog stale socket")`，并清空 `ws` 槽位后再 `onDown()`。
- `onClose()` 只认当前槽位，迟到的旧 socket 关闭事件不会重复触发退避。

### 4. 自定义服务器 SSE 回退不再连官方域名（P0）
- `SseClient` 新增带 baseUrl 的构造器，`streamUrl = base + "/api/stream"`；`ChatRepository.startSse()` 传 `client.getBaseUrl()`。
- 自定义服务器未部署 DO WS 时，回退流连的是同一服务器自己签发的 token，不会拿它去请求 `chat.mbbm.asia`。

### 5. 回退后单通道互斥（P1）
- 新增 `sseFallbackChosen`：WS 判定不可用时停掉并丢弃 WS 实例；后续 `startRealtime()` 只走 SSE，杜绝双通道同时分发导致重复气泡/重复震动。

### 6. 换号/退出立即清理旧通道（P1）
- `startRealtime()` 计算 `token|pin|baseUrl` 指纹，变化时先断开两通道再重建；`MeFragment` 退出登录先调用 `repo.stopRealtime()`，避免旧账号事件投递到新会话。

### 7. 非 ASCII 凭据按 UTF-8 编码（P2）
- `WsTransportLogic.pct()` 改为逐字节 UTF-8 编码。此前中文 pin 会生成 `%4E2D` 而非 `%E4%B8%AD`，导致服务端鉴权失败。

### 8. 并发健壮性
- `failures` 改为 `AtomicInteger`；`SseClient.disconnect()` 中断旧线程并防双 SSE 线程并存。

## 三、验证

- **单测 189/189 PASS**（基线 182，新增 W6、S1~S4、R8~R9；R7 按 v1.44.0 语义更新）。精确 XML 统计：`tests=189 failures=0 errors=0 skipped=0`。
- **变异自测 16/16 PASS**（原 8 + 新增 V8~V15）：hello 不上报、open 误置活、看门狗不清槽、SSE 回退官方域名、回退后再启 WS、换号不重建、非 ASCII 错编码、退出不断流均精确红；还原后 7 份源码逐字节一致并 189 全绿。
- 🔴 变异过程抓到两处判据假绿/错配：V7 首轮红在另一条断言（预期文本写错）；V13 把指纹判断改成 `if(false)` 后「出现过」判据仍绿，已改为断言真实条件 `if (!fp.equals(realtimeFingerprint))`，复跑精确红。
- `assembleDebug --offline` **BUILD SUCCESSFUL**；`aapt` 实测 `versionCode=221 / versionName=1.44.0 / minSdk=26 / targetSdk=34`。
- `git diff --check` 通过；`tools/check_shellstyle.py` 通过（无「变量紧跟非 ASCII 字符」哑弹）。
- APK `artifacts/MBBM聊天_v1.44.0.apk`，SHA256 `22f778eaee88b9620b44753f4fb2c251b33c6244d3517bdd6ce2c9c888933ac5`。
- 应用商店：`publish.py` 上架 `{"ok":true}`，`mtime=2026-11-26 22:03:30`，去重归档 1 个旧版本；`apps.json` 唯一「MBBM 聊天」条目 v1.44.0 / size 35036527 / changelog 每版一条（发布后发现自动补版本前缀造成首条重复，已用不带前缀的说明重新发布覆盖该条，versions 仍为 1）。分段下载线上 APK 重算 SHA256 与本地逐字节一致。

## 四、边界与遗留

- 本轮只改安卓客户端；worker / Web / 密钥未动。
- 没有真机端到端时延采样；本轮结论是状态机与接线正确性 + 编译/单测/变异/发布一致性，不冒充实测延迟数字。
- 仓库根历史 `mut_e2ee.log` / `mut_ux.log` / `mut_voice.log` / `restored_e2ee.log` 未触碰、未提交。
