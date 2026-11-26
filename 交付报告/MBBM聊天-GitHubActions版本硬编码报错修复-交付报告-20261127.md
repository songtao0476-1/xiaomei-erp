# MBBM 聊天 — GitHub Actions 版本硬编码报错修复交付报告

- 日期：2026-11-27 06:07
- 仓库：`IM-GH` 分支 `mbbm-im-v139`
- 问题类型：CI 配置错误（非源码 bug），导致 v1.43.0 起每次 push 的 GitHub Actions 必然变红

## 一、报错诊断

`gh auth status` 未登录、SSH 认证正常（`Hi songtao0476-1!`）、本地 HEAD 与 `origin/mbbm-im-v139` 一致——所以不是 push/认证失败。

真正原因在 `.github/workflows/android-build.yml` 的 `Verify artifact` 步骤：

```yaml
grep -q 'v1.42.0' app/build.gradle
```

这行在 v1.42.0 提交时写入，之后版本升到 v1.43~v1.47，`grep` 返回 1，配合 `set -e` 让 job 失败。同时 workflow 的 `name` 与 artifact 名称也写死了 `v1.42.0`。

## 二、修复口径

不是把 `1.42.0` 改成 `1.47.0`（那下次发版又会坏），而是让 CI 永远自洽：

1. workflow 名称去掉版本字样，改为 `MBBM IM Android Build`。
2. 新增 `Read version from build.gradle` 步骤：从 `versionName`/`versionCode` 动态提取，写入 `GITHUB_OUTPUT`。
3. `Verify artifact` 通过环境变量拿到动态 `VER`/`CODE`，用 `case "$APK" in *"v${VER}.apk")` 校验文件名（用 case 而非 grep，避免正则歧义）。
4. artifact 名称改为 `mbbm-im-v${{ steps.version.outputs.ver }}-debug`。
5. 注释明确「版本号唯一真相源是 build.gradle，CI 不得硬编码历史版本」。

## 三、验证

| 项目 | 结果 |
| --- | --- |
| workflow YAML 合法性 | `yaml.safe_load` 通过 |
| 本地复现版本提取 | `VER=1.47.0 CODE=224`，APK `MBBM聊天_v1.47.0.apk`，`case` 匹配成功 |
| 全量单测 | **222/222 PASS**（新增 C1~C3） |
| CI 判据变异 `mut_ci_workflow.sh` | **4/4 PASS**（3 变异全部精确红 + 还原后全绿，workflow 逐字节一致） |
| 本地完整复现 CI 步骤 | `testDebugUnitTest + assembleDebug --rerun-tasks` BUILD SUCCESSFUL，`VERIFY_OK=1.47.0` |
| `bash -n` / shellstyle | 全通过 |

变异过程中抓到一处**变异脚本自身假绿**：C1~C3 注入后 gradle 增量编译认为 Java 测试类没变（只改了 workflow 资源），复用旧 XML 结果导致全绿。已给变异脚本的 `run_tests()` 加 `--rerun-tasks` 强制重跑，重新 4/4 通过。这是「没有真跑就当绿灯」的又一实例。

## 四、发布与留痕

- 源码：精确 `git add` 仅 workflow、CI 测试、变异脚本与本报告；仓库根 4 个历史变异日志未触碰。
- 推送到 GitHub 后触发 CI，验证后续 push 不再因版本硬编码变红。
- 应用商店 APK **未重新发布**：本次只改 CI 配置与测试，源码逻辑未变；`--rerun-tasks` 强制重编译导致本地 APK 哈希变化（`ed173abb…`），但线上已上架的 v1.47.0 APK（`3191f94a…`）仍是同一份源码的正常产物，无需替换。

## 五、边界

- `gh` CLI 未登录（SSH push 正常），本次未通过 gh/API 读取远端 Actions 运行详情；远端 CI 以推送触发 + 本地完整复现为验证口径。
- 若后续需要 gh 管理 PR/Checks，需先 `gh auth login`。
