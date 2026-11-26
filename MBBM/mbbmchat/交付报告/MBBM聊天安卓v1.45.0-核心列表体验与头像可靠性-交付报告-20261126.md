# MBBM 聊天安卓 v1.45.0 —— 核心列表体验与头像可靠性交付报告

日期：2026-11-26　｜　版本：v1.45.0（versionCode 222）　｜　真源仓：MBBM-P2P3/IM-GH（分支 mbbm-im-v139）

## 一、目标与结论

承接「优化高价值功能」。从既有 UI 审查中选出三个直接影响核心使用体验、且当前门禁未覆盖的真实缺口：

1. 快速滚动时头像可能错位，且每次绑定都新建线程；
2. 频道消息乱序/补拉插入到时间线中部时，RecyclerView 收的是 `notifyItemRangeChanged`，Adapter 已是 N+1 而 RV 仍认为 N，新消息不会立即显示；
3. 突发消息每 100ms 合并后仍对会话列表整表 `notifyDataSetChanged`，未读/时间/头像反复重绑。

本轮修复这三点，并从 v1.44.0 的实时通道可靠性基线继续发布。**worker / Web / 密钥均未改动。**

## 二、改动

### 1. 头像加载防错位 + 有界并发
- 新增纯 Java `AvatarLoadLogic`：`tagFor(pin)` 使用独立 keyed tag，异步结果回写前用 `shouldApply(requestPin, currentTag)` 比对 View 当前期望的 PIN。
- `AvatarLoader` 用 `R.id.tag_avatar_pin`（与 `ImageLoader` 的 `tag_image_url` 不冲突）登记当前 PIN；有界双线程池替代每次绑定 `new Thread`；`noAvatar` 改并发集合；新增代际号，`invalidate(pin)` 后迟到的旧响应作废，不会写回陈旧头像。

### 2. 频道时间线插入通知正确
- `ChannelMsgListLogic` 新增 `diffForInsert()`：计算公共前后缀，区分「纯插入」与「结构变化」。
- `ChannelMsgAdapter.add()` 对尾部与中部插入统一发 `notifyItemRangeInserted(position, count)`；跨天分组文案变化等非纯插入场景安全回退 `notifyDataSetChanged()`。不再用 rangeChanged 顶替插入。

### 3. 会话列表 DiffUtil 局部刷新
- 新增纯 Java `ConversationDiffLogic`：header 按文案、会话按非空稳定 key 判定同一项；只比较 `bindConv` 真正读取的字段（标题、摘要、草稿、对方 PIN、颜色、时间、未读、置顶、免打扰、在线）。
- `ConversationAdapter.setItems()` 改用 `DiffUtil.calculateDiff` + `dispatchUpdatesTo`，移除整表 `notifyDataSetChanged()`。突发消息的 100ms 合并窗口保留，但刷新范围收敛为真正变化的行。

## 三、验证

- **单测 198/198 PASS**（基线 189，新增 A1~A2、D1~D2、U10~U12 及 2 条频道列表变化用例）。精确 XML 统计：`tests=198 failures=0 errors=0 skipped=0`。
- **UI 可靠性变异 10/10 PASS**（`mut_ui_reliability.sh`，U1~U9）：去掉 tag 校验、退回裸线程、去掉代际号、错 PIN 回写、rangeChanged 顶替插入、纯插入判定恒假、DiffUtil 忽略未读/PIN 均精确红；6 份源码逐字节还原后 198 全绿。
- **实时通道回归 16/16 PASS**（`mut_realtime_ui.sh`，v1.44.0 基线不受影响）。
- 🔴 判据自纠：U2 首轮实际触发「禁止每次绑定都 new Thread」而非脚本里写的另一条预期文案；已修正预期并重跑精确红。
- `assembleDebug --offline` **BUILD SUCCESSFUL**；`aapt` 实测 `versionCode=222 / versionName=1.45.0 / minSdk=26 / targetSdk=34`。
- `git diff --check`、两个变异脚本 `bash -n` 与 shellstyle 门禁通过。
- APK `artifacts/MBBM聊天_v1.45.0.apk`，SHA256 `d4c8cd960ee76e1dd5d251dfebf741b9a96001da8884015569611dcd5f2be8b2`。
- 应用商店：`publish.py` 上架 `{"ok":true}`，`mtime=2026-11-26 22:40:14`，归档 1 个旧版本；`apps.json` 唯一「MBBM 聊天」条目 v1.45.0 / size 35036567 / versions=1。线上 APK 分段下载重算 SHA 与本地逐字节一致。

## 四、边界与遗留

- 本轮只改安卓客户端；worker / Web / 密钥未动。
- 没有真机滚动帧率采样：本轮结论是「错位/缺消息/全表重绑」三个根因的结构性修复 + 单测/变异/编译/发布一致性，不冒充实测 FPS 数字。
- 仓库根历史 `mut_e2ee.log` / `mut_ux.log` / `mut_voice.log` / `restored_e2ee.log` 未触碰、未提交。
