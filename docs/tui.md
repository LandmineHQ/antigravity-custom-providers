# 跨平台 TUI 安装与配置工具（Standalone Binary Guide）

本工具将 `antigravity-add-model` 的安装、预检、卸载还原、环境诊断与配置导入导出整合为一个**支持鼠标点击与键盘操作的终端界面（TUI）**，并通过 **Bun (`bun build --compile`)** 打包为各平台独立可执行文件（内置经过 SHA-256 校验的 `dist/` 补丁包与 `yaml` 运行时），终端用户无需安装 Node.js 或拉取源码仓库即可直接运行。

---

## 支持的平台与编译产物

运行 `npm run build:tui`（构建当前平台）或 `npm run build:tui:all`（交叉编译全部 7 个目标）后，产物按平台目录输出至 `release/<target>/`，每个目录包含单文件可执行程序与 `RUN-README.txt`（不生成 SHA256 清单）：

| 目标平台 | 编译目标（也支持 `bun-*` 前缀） | 输出路径 | Release 压缩包 |
| --- | --- | --- | --- |
| Windows (x64) | `windows-x64` | `release/windows-x64/antigravity-add-model.exe` | `antigravity-add-model-windows-x64.zip` |
| Linux (x64, glibc) | `linux-x64` | `release/linux-x64/antigravity-add-model` | `antigravity-add-model-linux-x64.tar.gz` |
| Linux (x64, musl) | `linux-x64-musl` | `release/linux-x64-musl/antigravity-add-model` | `antigravity-add-model-linux-x64-musl.tar.gz` |
| Linux (arm64, glibc) | `linux-arm64` | `release/linux-arm64/antigravity-add-model` | `antigravity-add-model-linux-arm64.tar.gz` |
| Linux (arm64, musl) | `linux-arm64-musl` | `release/linux-arm64-musl/antigravity-add-model` | `antigravity-add-model-linux-arm64-musl.tar.gz` |
| macOS (Intel x64) | `darwin-x64` | `release/darwin-x64/antigravity-add-model` | `antigravity-add-model-darwin-x64.tar.gz` |
| macOS (Apple Silicon arm64) | `darwin-arm64` | `release/darwin-arm64/antigravity-add-model` | `antigravity-add-model-darwin-arm64.tar.gz` |

也可以指定部分目标平台构建，或对产物执行离线端到端冒烟验证：

```sh
node scripts/build-tui.mjs --target=bun-windows-x64
node scripts/build-tui.mjs --target windows-x64,darwin-arm64,linux-x64
node scripts/verify-tui-binary.mjs --exe release/windows-x64/antigravity-add-model.exe
```

CI 与发布流水线：
- **CI（`.github/workflows/ci.yml`）**：`main` 分支 push、PR 和手动触发时运行。先由 `build` 任务编译一次 `dist/` 并计算 sha256 指纹，`test` 矩阵在 3 个平台复现编译、跑全量测试并校验 `dist/` 与源码一致，`binaries` 矩阵再消费同一份 `dist/` 产物原生构建 7 平台二进制、逐个冒烟测试并写入 `build-metadata.json`；任一阶段非 success 时汇总任务直接失败。
- **Release（`.github/workflows/release.yml`）**：推送 `v*` 标签或手动 `workflow_dispatch`（`version` 必填、`ci_run_id` 可选、`prerelease` 可选）时**不重新编译**，而是解析该提交上成功的 CI 运行、下载其 7 平台产物、逐项校验 commit/run/platform/version/sha256 后打包发布；已存在的 Release 会被拒绝覆盖。

开发调试时可直接运行源码（无需打包二进制）：

```sh
npm run tui
```

---

## 交互方式（鼠标点击 + 键盘）

- **鼠标操作**：支持 SGR / X10 鼠标协议的终端（Windows Terminal、macOS Terminal / iTerm2、VS Code 终端、GNOME Terminal、Alacritty、Kitty 等）可**直接点击**顶部选项卡、目录列表、复选框、单选框、输入框与所有按钮；支持滚轮滚动诊断与日志内容。
- **键盘操作**：
  - `1`–`5`：快速切换功能页面（非输入焦点时）
  - `Tab` / `Shift+Tab` / `↑` / `↓`：移动焦点
  - `Enter` / `Space`：确认或切换勾选项
  - `Esc`：取消输入焦点或返回上一级视图
  - `Ctrl+U`：清空当前输入框
  - `Q` / `Ctrl+C`：安全退出
- **拖拽路径粘贴**：支持括号粘贴（Bracketed Paste），可直接将 Antigravity 目录或 `.yaml`/`.json` 文件拖入终端窗口，工具会自动去除引号、`& ` 前缀及转义空格，并展开 `~`、`%LOCALAPPDATA%` 等环境变量。

---

## 五大核心功能模块

### 1. 目录检测与手动输入（`[1 目录检测]`）

工具启动时会自动扫描当前操作系统的默认安装路径；若未能自动识别到独立桌面版，会自动展开**手动输入路径**与**目录结构说明**：

- **Windows**：
  - 常见路径：`%LOCALAPPDATA%\Programs\antigravity` 或其 `resources` 子目录
  - 应包含文件：根目录有 `Antigravity.exe` 与 `resources\`；`resources\` 内必须有 `app.asar`（内含 `package.json`、`dist/main.js`、`dist/preload.js`），通常还有 `app.asar.unpacked\` 与 `bin\language_server.exe`
- **macOS**：
  - 常见路径：`/Applications/Antigravity.app` 或 `~/Applications/Antigravity.app`
  - 应包含文件：应用包内有 `Contents/Info.plist`、`Contents/MacOS/` 与 `Contents/Resources/app.asar`
- **Linux**：
  - 常见路径：`~/.local/share/Programs/antigravity`、`/opt/antigravity`、`/usr/lib/antigravity`
  - 应包含文件：根目录有可执行程序与 `resources/app.asar`

> **独立桌面版与 IDE 的区分**：若目录中出现的是 `resources/app/out/` 而非 `resources/app.asar`，表示该目录是 VS Code 架构的 **Antigravity IDE**，不适用独立桌面版补丁（IDE 请使用仓库中的 `ide:*` 适配脚本）。

### 2. 分步式安全安装向导（`[2 安装/更新]`）

将原命令行的预检、打包与写入流程调整为可视化四步向导：

1. **① 确认目标与选项**：
   - 只读检测运行中的 Antigravity / 语言服务器进程并提醒先关闭（**绝不强制结束进程**）。
   - **Windows 专属选项**：可选勾选修补 `language_server.exe` 模型目录端点（等效 `--patch-language-server`，需本地代理端口 `50999`，同样纳入 SHA-256 备份与事务回滚）。
   - **macOS 专属选项**：默认推荐**克隆到 `~/Applications/Antigravity (add-model).app` 并本地 Ad-hoc 重签名**，不改动官方原版 App；也可按需切换为原地修补（会破坏官方签名）。
2. **② 安全预检（等效 `--check`）**：不修改任何文件，校验内置补丁包 SHA-256、验证 `app.asar` 结构与三处官方安全钩子（`app.whenReady()`、`startLanguageServer`、`preload.js`）。
3. **③ 执行事务性安装**：独立进程解包/重打包 `app.asar`、校验完整性、保存原版 SHA-256 备份并原子替换（异常自动回滚）。
4. **④ 完成提示**：展示版本、备份位置与下一步配置指引。

### 3. 卸载与原版还原（`[3 卸载/还原]`）

- **标准安装还原**：双重点击确认后校验当前补丁指纹与原版备份 SHA-256，原子还原 `app.asar`、`app.asar.unpacked` 与 `bin/language_server.exe`，并清理部署备份。
- **macOS 克隆副本卸载**：严格校验 `Contents/Info.plist` 中的 `CFBundleIdentifier` 以 `.addmodel` 结尾后移除克隆 `.app`，绝不触碰官方原版 App。
- **官方升级保护**：若检测到 Antigravity 已在打补丁后官方升级，工具会拒绝用旧版备份覆盖新版，可选择直接重新安装或仅清理过期备份记录。
- **用户数据保留**：卸载过程**不会删除** `~/.gemini/antigravity` 中的自定义模型配置与凭据。

### 4. 数据导入与导出（`[4 数据导入导出]`）

支持查看并切换数据目录（默认 `~/.gemini/antigravity`），提供三种互补的数据迁移与备份能力：

1. **YAML 配置导出 / 导入（`providers.yaml`）**：
   - 导出全部 Provider 或单个指定 Provider（严格 YAML 1.2，**绝不包含 API Key 或私密请求头**）。
   - 导入支持 **合并导入（Merge by UUID）** 与 **覆盖替换（Replace）**，写入前展示新增/更新/删除与诊断预览，并在写入前自动备份原配置。
2. **完整可迁移数据包（`.json`）**：
   - 一次性打包 `providers.yaml`、`custom_model_identities.json`、`provider_legacy_aliases.json`、`native_model_redirects.json`（可选附带已清除所有密钥/请求头/OAuth 令牌的旧版 `custom_models.json`）。
   - 每个文件均附带 SHA-256 校验，**绝不包含密钥**，导入前校验完整性并自动备份当前目录。
3. **本机目录备份与恢复**：
   - 默认仅备份非密钥配置文件。
   - 需同机同账户完整快照时，可显式勾选包含本机加密凭据与会话（原样复制密文，**绝不解密也不输出明文**，请勿分享给他人）。

### 5. 只读环境诊断（`[5 环境诊断]`）

一键检查内置补丁包完整性、所选安装目录预检状态、Windows 语言服务器端点模式、`providers.yaml` 校验、旧版 `custom_models.json` 校验、加密凭据文件元数据以及本地代理 `127.0.0.1:50999/health`，并支持导出脱敏 JSON 诊断报告。

---

## 非交互式 CLI 参数（可选）

同一个独立二进制文件也支持命令行脚本调用：

```sh
./antigravity-add-model --help
./antigravity-add-model --detect --json
./antigravity-add-model --check --resources "/path/to/Antigravity"
./antigravity-add-model --install --resources "/path/to/Antigravity"
./antigravity-add-model --uninstall --resources "/path/to/Antigravity"
./antigravity-add-model --doctor --resources "/path/to/Antigravity" --json
./antigravity-add-model --export-yaml ./providers-backup.yaml
./antigravity-add-model --import-yaml ./providers-backup.yaml --mode merge
./antigravity-add-model --export-bundle ./antigravity-bundle.json
./antigravity-add-model --import-bundle ./antigravity-bundle.json
```
