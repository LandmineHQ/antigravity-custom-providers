# CI、发版与文档部署

本仓库包含三条相互独立的 GitHub Actions 流水线（无 Docker / GHCR，不输出独立 `SHA256SUMS.txt`）。设计原则是**一次构建、处处复用**：CI 只编译一次 `dist/` 与 7 平台二进制，发布流水线只下载并校验这些产物，任何环节都不重复编译。

## 1. CI 流水线（`.github/workflows/ci.yml`）

在 `main` 分支 `push`、`pull_request` 和手动 `workflow_dispatch` 时运行；版本标签由发布流水线接管，CI 不识别 tag。四个角色明确分工：

- **`build`**（`ubuntu-latest`，Node 24）：`npm run build` 编译一次插件 `dist/`，typecheck TUI 源码，对 `scripts/*.mjs` 与 `.github/scripts/*.mjs` 执行 `node --check`，随后按「相对路径 + 文件 sha256」计算 `dist/` 指纹并以 `addon-dist` artifact 上传（保留 1 天）。
- **`test` 矩阵**（`ubuntu-latest` / `macos-latest` / `windows-latest`）：
  - `npm ci --ignore-scripts`、`npm run build`、`npx tsc -p tui/tsconfig.json`、脚本语法检查；
  - 断网代理环境下的 `npx vitest run --maxWorkers=2`、`npm run lint`、`npm run test:integration`；
  - `git diff --exit-code -- dist` 防止编译产物与源码漂移；
  - 输出每个系统的 **Test & Lint Step Summary**。
- **`binaries` 矩阵**（7 平台原生 runner，Bun `1.4.4`，`needs: [build, test]`）：
  - `windows-x64`（`windows-latest`）
  - `linux-x64` / `linux-x64-musl`（`ubuntu-latest`）
  - `linux-arm64` / `linux-arm64-musl`（`ubuntu-24.04-arm`）
  - `darwin-x64`（`macos-15-intel`）
  - `darwin-arm64`（`macos-15`）
  - 下载 `addon-dist` 后以 `--skip-dist-build` 编译，校验文件大小与 magic header；非 musl 目标原生运行 `node scripts/verify-tui-binary.mjs` 做端到端离线冒烟测试。
  - 每个目标写入 `build-metadata.json`（含 `binary_sha256`、`dist_sha256`、`commit`、`run_id`、`platform`、`version: ci-<sha>`），与二进制一起上传为 `antigravity-add-model-<platform>` artifact（保留 90 天）。
- **`summary`**：汇总三个阶段结果；任一阶段不是 `success` 时以非零退出让整个 workflow 失败，避免「矩阵部分失败但流水线显示绿色」。

## 2. 发布流水线（`.github/workflows/release.yml`）

**只发布，不编译。** 支持两种触发方式：

1. **推送标签**：`git tag v2.0.1 && git push origin v2.0.1`。
2. **手动触发**：填写 `version`（必须是已存在的 tag）、可选 `ci_run_id`、可选 `prerelease`。

执行流程：

1. **拒绝覆盖**：先查 `/releases/tags/<version>`，已存在则立即失败（发布前会再查一次，防止并发）。
2. **解析 CI 运行**：`.github/scripts/resolve-ci-run.mjs` 将标签解引用到提交，只查询一次该提交上 `event=push`、`head_branch=main`、`workflow=.github/workflows/ci.yml` 的运行；仍在运行、失败或属于其他提交时立即报错，绝不轮询或改用其他运行。手动触发传入 `ci_run_id` 时同样校验它属于该提交。
3. **下载并校验产物**：按 `run-id` 下载 7 个 artifact，逐项用 `build-metadata.json` 校验 `commit`、`run_id`、`platform`、`version`（`ci-<sha>`）、`binary_sha256`，并要求 7 个平台的 `dist_sha256` 一致。
4. **打包**：Windows 为 `.zip`，其余为 `.tar.gz`，均含单文件二进制与 `RUN-README.txt`；不生成聚合校验文件（GitHub 为每个资产公布 sha256，单文件哈希已写入元数据并在上传前校验）。
5. **创建 Release**：`gh release create --verify-tag`，正文包含产物来源（CI run 与提交）、下载表格与安装引导；标签推送默认创建正式 Release，含 `-` 的标签不会自动成为 pre-release，需要时手动勾选。

::: warning 发布前置条件
标签必须指向一个**已有成功 CI 运行**的 `main` 提交。CI 未跑完或失败时，发布流水线会直接失败并说明原因，不会自行编译或等待。
:::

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
