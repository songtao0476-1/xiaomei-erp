# MBBM 聊天安卓 v1.46.0 交付报告：发送可靠性与隐私闭环

- 日期：2026-11-26 23:35
- 仓库：`MBBM-P2P3/IM-GH`，分支 `mbbm-im-v139`
- 版本：versionCode 223 / versionName 1.46.0
- 范围：仅安卓端；worker / Web / 密钥 / D1 未改

## 一、本轮解决的问题（均有代码与后端协议依据）

1. **失败即永久丢消息**：5 条发送路径的 catch 全部 `store.deleteMsg(tmpId)`；`ChatActivity.doSend()` 先清空输入框，`onMessageFailed()` 又移除气泡，用户无任何重试入口。弱网/5xx/超时后消息彻底消失。
2. **幂等键从未发送**：后端 `/api/send` 已支持 `(from_pin, clientId)` 去重（worker.js:1898-1903），但安卓端全仓无 `clientId`；一旦加重试就会变成重复消息。
3. **E2EE 加密失败 fail-open**：`aesEncrypt` 抛异常时 `enc=false`，把已显示 🔒 会话的明文发给服务端。
4. **阅后即焚单位错配**：安卓把毫秒直接写入 `burnAfter`，后端按秒解释并 `*1000`；「10 秒焚」实际约 2.78 小时，「1 小时」被封顶到 7 天。
5. **自身回显双气泡**：WS 直推使回显常早于 HTTP 回调；`add(real)` 后再 `replaceById(tmp, real)` 产生两条相同气泡（重进会话后因 DB 去重才消失）。
6. **空响应被当成功**：HTTP 200 但 `message` 为空时先删 tmp、real 因空 id 不入 DB，消息凭空消失。
7. **退出会话不解绑**：仅返回按钮调用 `closeChat()`，系统返回键路径会让 A 会话的发送回调投进 B 会话。
8. **阅后即焚时长跨会话污染**：`pendingTtl` 取用后不清零，下一条消息意外继承焚毁时长。

## 二、实现口径

- 新增纯逻辑 `SendReliabilityLogic`：`newTmpId()` 用 UUID（同毫秒连发不碰撞）并兼作幂等键；`toServerBurnSeconds()` 毫秒→秒（0 保持 0，非零至少 1 秒）；`isUsableResult()` 拒绝空响应；`alreadyHasReal()` 识别自身回显重复。
- `MbbmClient`：单聊/群聊/附件三条请求体均携带 `clientId`，并在请求边界换算 `burnAfter`；旧重载保留并委托新方法，协议兼容。
- `ChatRepository`：文本发送统一到 `sendText()`；加密 fail-closed；失败保留 tmp 并标 `STATUS_FAILED`；新增 `resendFailed()` 复用原 tmpId（即幂等键）重发，附件因原始字节未持久化给出明确提示而非静默失败。
- `Message` 新增 `STATUS_FAILED=3`；`MessageAdapter` 失败态显示「发送失败 · 点击重发」并注入 `OnRetry`，`replaceById` 在 real 已存在时只删 tmp 不加第二遍；VH 复用时清旧点击监听。
- `ChatActivity`：失败保留气泡并局部标红；重发走 `repo.resendFailed(key, id, …)`；`onDestroy()` 统一 `repo.closeChat()`。
- 阅后即焚时长取用后立即清零。

## 三、验证

| 项目 | 结果 |
| --- | --- |
| 全量单测 | **207/207 PASS**（原 198，新增 9 条：S1~S9） |
| 发送可靠性变异 `mut_send_reliability.sh` | **14/14 PASS**（13 变异全部精确红 + 还原后全绿；5 份源码逐字节一致） |
| 实时通道变异回归 `mut_realtime_ui.sh` | **16/16 PASS** |
| UI 可靠性变异回归 `mut_ui_reliability.sh` | **10/10 PASS** |
| `assembleDebug --offline` | BUILD SUCCESSFUL；aapt：versionCode 223 / versionName 1.46.0 |
| `git diff --check` / shellstyle / `bash -n` | 全通过 |
| APK SHA256 | `1f5578cedb2a56b8fc63f6aac77fce0cbd6eb3acccecf95ddb247d39badbcbac` |
| 线上一致性 | 分段下载 8 片重算 SHA 与本地逐字节一致 |

变异覆盖：UUID 幂等键、burn 单位、空响应、回显去重、失败保留、加密 fail-closed、重发复用键、三处 clientId/burn 请求体接线、双气泡、失败 UI、TTL 清零、销毁解绑。

## 四、发布与留痕

- MBBM 应用商店：`v1.46.0`，条目唯一，`versions=1`，changelog 每版一条；线上 APK 哈希核验通过。
- APK 归档：`MBBM-P2P3/artifacts/MBBM聊天_v1.46.0.apk`
- 源码：精确 `git add` 指定文件；仓库根 4 个历史变异日志（`mut_e2ee.log`/`mut_ux.log`/`mut_voice.log`/`restored_e2ee.log`）未触碰。
- 报告归档：`MBBM-source/交付报告/`（Gitea）。

## 五、边界与未做

- 无真机端到端弱网采样；「不再丢消息」是状态机与幂等协议层面的可证结论，不冒充实测成功率。
- 附件失败保留 FAILED 但不支持一键重发（原始字节未持久化），提示用户删除后重发；文本支持原键重发。
- 定时发送在 E2EE 会话仍走明文排期（后端 `scheduled_messages` 需透传 `enc` 才能闭环），本轮未改协议。
- 服务端 events 24h 重放导致已焚消息可能复现的问题属于 worker 侧 tombstone 设计，本轮未动 worker。
