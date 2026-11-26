# MBBM 聊天安卓 v1.47.0 — 定时发送 E2EE 闭环交付报告

- 日期：2026-11-27 00:14:42
- 范围：仅安卓端（`IM-GH` 分支 `mbbm-im-v139`，基线 `93da780` / v1.46.0）
- 版本：versionCode **224**、versionName **1.47.0**
- 结论：修复了 🔒 会话里定时消息以明文落 D1 并进每日备份的机密性破口；worker 与 Web 均无需改动。

## 一、发现的真实缺口

v1.46.0 实现了「加密失败不降级明文」，但**定时发送是另一条独立路径**：

- `ChatActivity.scheduleSendInternal()` 直接把输入框明文交给 `ApiClient.scheduleSend()` → `/api/schedule`，完全绕过会话密钥与 fail-closed。
- worker 把 `payload` 原文写入 `scheduled_messages`（`src/worker.js:2076/2091`），该表被纳入每日 R2 全量备份；`messages` 表至少有 `srvEncrypt`，定时表没有。
- 到期投递与 `/api/send` 共用 `sendMessage/msgToPublic`；`enc=false` 时服务端透明加密后又能解回明文，SSE 与 Web Push 都会带明文下发。
- 结果：标题显示 🔒 的会话，定时消息实际以明文落库、备份、跨端下发。
- 交付报告 v1.46.0 里写的「后端需透传 enc」**与代码不符**：worker 从首次纳入版本控制起就接受 `b.enc`（`worker.js:2077`）。真正缺口只在安卓入口。

## 二、实现口径（只改安卓）

1. 新增纯逻辑 `ScheduleE2EELogic`：`seal(plain, cipher, convEncrypted)` 在 E2EE 会话必须拿到密文，否则抛异常（fail-closed），绝不退回明文；`looksSealed()/displayText()` 识别 `base64(IV).base64(CT+tag)` 信封供列表脱敏。
2. `ChatRepository.sealForSchedule()` 复用 `getConvKey()` 与 `E2EE.aesEncrypt()`；加密异常向上传播，由调用方取消排期。新增 `consumeBurnTtl()` 取用即清零。
3. `ApiClient.scheduleSend()` 新增重载透传 `enc` 与按秒计的 `burnAfter`；旧重载委托新重载（false/0），协议兼容。
4. `ChatActivity.scheduleSendInternal()`：在 UI 线程捕获会话上下文防串号 → 密封 → 排期；加密失败明确 Toast「E2EE 会话加密失败，已取消定时发送（禁止明文落库）」，输入框不清空。
5. `ScheduledActivity` 把密文预览显示为 `[加密消息]`；`ScheduledMessage` 增加 `enc` 兼容字段。

## 三、验证

| 项目 | 结果 |
| --- | --- |
| 全量单测 | **219/219 PASS**（原 207，新增 12 条 E1~E12） |
| 定时 E2EE 变异 `mut_schedule_e2ee.sh` | **14/14 PASS**（13 变异全部精确红 + 还原后全绿；6 份源码逐字节一致） |
| 发送可靠性变异回归 | 14/14 PASS |
| UI 可靠性变异回归 | 10/10 PASS |
| 实时通道变异回归 | 16/16 PASS |
| `assembleDebug --offline` | BUILD SUCCESSFUL；aapt：versionCode 224 / versionName 1.47.0 |
| `git diff --check` / `bash -n` / shellstyle | 全通过 |
| APK SHA256 | `3191f94aad87f29a1e371b40c95bab4fd3e01674c8160fdd0921dae589eb4ca1` |
| 线上一致性 | 分段下载 8 片重算 SHA 与本地逐字节一致 |

变异过程中发现并修正一处判据假绿：V5 把传参处 `sealed.enc` 改成 `false` 后仍全绿，因为 Toast 提示也用了 `sealed.enc`；已收紧为折叠空白后精确匹配 `group, sealed.enc,` 实参序列，重新 14/14 通过。

## 四、发布与留痕

- MBBM 应用商店：`v1.47.0`，条目唯一，`versions=1`，changelog 每版一条；线上 APK 哈希核验通过。
- APK 归档：`MBBM-P2P3/artifacts/MBBM聊天_v1.47.0.apk`
- 源码：精确 `git add` 指定文件；仓库根 4 个历史变异日志（`mut_e2ee.log`/`mut_ux.log`/`mut_voice.log`/`restored_e2ee.log`）未触碰。
- 报告归档：`MBBM-source/交付报告/`（Gitea）。
- worker / Web / 密钥均未改动；无 CF 部署。

## 五、边界与未做

- 存量 pending 定时记录（旧排期无 `enc`）仍是明文，服务端无会话密钥无法事后重加密；建议取消后重设。上线后新排期均为密文。
- worker 的 `/api/scheduled` 不返回 `enc`；安卓以密文形态识别做列表脱敏，语义等价但非服务端标志位。
- Web 端文件定时强制 `enc=false`（`app.js:1799`）属另一条独立路径，本轮未动 Web。
- 安卓定时仍不带 `clientId` 幂等键、不支持附件；本轮只闭环机密性。
- 无真机端到端采样；结论是状态机、协议字段与产物一致性的可证结论，不冒充实测延迟或成功率。
