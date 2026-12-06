# CI、发版与文档部署

本仓库包含三条相互独立的 GitHub Actions 流水线（无 Docker / GHCR，不输出独立 `SHA256SUMS.txt`）：

## 1. CI 流水线（`.github/workflows/ci.yml`）

在所有分支 `push`、`pull_request` 和手动 `workflow_dispatch` 时运行：

- **`test` 矩阵**（`ubuntu-latest` / `macos-latest` / `windows-latest`，Node 24）：
  - `npm ci --ignore-scripts`
  - `npm run build`（编译插件 `src/` → `dist/`）与 `git diff --exit-code -- dist`
  - `npx tsc -p tui/tsconfig.json` 与 `node --check` 运维脚本语法检查
  - 断网代理环境下的 `npx vitest run --maxWorkers=2`、`npm run lint`、`npm run test:integration`
  - 输出每个系统的 **Test & Lint Step Summary**
- **`build-binaries` 矩阵**（7 平台原生 runner，Bun `1.4.4`）：
  - `windows-x64`（`windows-latest`）
  - `linux-x64` / `linux-x64-musl`（`ubuntu-latest`）
  - `linux-arm64` / `linux-arm64-musl`（`ubuntu-24.04-arm`）
  - `darwin-x64`（`macos-15-intel`）
  - `darwin-arm64`（`macos-15`）
  - 非 musl 目标原生运行 `node scripts/verify-tui-binary.mjs` 做端到端离线冒烟测试，并上传 Artifact（保留 30 天）与输出 **Binary Step Summary**。
- **`summary` 汇总任务**：写入整条 CI 的状态汇总表。

## 2. Release CI 流水线（`.github/workflows/release.yml`）

支持两种方式发布新版本到 GitHub Releases：

1. **推送标签**：`git tag v2.0.1 && git push origin v2.0.1`（含 `-` 后缀如 `v2.0.1-beta.1` 自动标记为 Pre-release）。
2. **手动触发**：在 GitHub Actions 中运行 **Release** workflow，填写 `version`、`prerelease`、`draft` 参数。

流水线会在 7 个原生 runner 上完成编译、离线冒烟测试与压缩打包（Windows 为 `.zip`，Linux/macOS 为 `.tar.gz`，内含单文件二进制与 `RUN-README.txt`），随后自动生成带下载表格与使用引导的 GitHub Release 页面，并在 workflow 中输出 **Release Published Summary**。

## 3. VitePress 文档部署（`.github/workflows/deploy-docs.yml`）

当 `main` 分支中 `docs-site/**` 或 `.github/workflows/deploy-docs.yml` 发生变更（或手动触发）时自动执行：

1. 安装 `docs-site/` 独立依赖（`npm ci --prefix docs-site`）并运行 `npm run build --prefix docs-site`。
2. 默认构建 `base` 为 `/antigravity-custom-providers/`，对应 GitHub Pages 地址：
   `https://landminehq.github.io/antigravity-custom-providers/`
3. 通过官方 `actions/configure-pages` + `actions/upload-pages-artifact` + `actions/deploy-pages` 发布，并在 Summary 中输出线上地址。

::: tip 首次启用 GitHub Pages
在 GitHub 仓库的 **Settings → Pages → Build and deployment → Source** 中选择 **GitHub Actions**，随后推送到 `main` 或手动触发一次 `Deploy docs` 即可上线。
:::

## 本地预览文档站

```bash
npm ci --prefix docs-site
npm run docs:dev     # 本地热重载预览
npm run docs:build   # 验证生产构建（输出至 docs-site/.vitepress/dist）
```
