# MBBM monorepo

统一源码树：两个项目分别位于 `MBBM/` 下。

```text
MBBM/
├── mbbmchat/       # MBBM 聊天安卓端（原 mbbm-im-v139 分支）
└── xiaomei-erp/    # 小莓 ERP（原 main 分支根目录）
```

`.github/workflows/` 保留在仓库根目录，这是 GitHub Actions 的强制约定：

- `android.yml`：构建 `MBBM/xiaomei-erp/android`
- `android-build.yml`：构建并单测 `MBBM/mbbmchat`

原有的 `main` 与 `mbbm-im-v139` 分支保持不变；本目录结构在 `mbbm-monorepo` 分支上提供。
