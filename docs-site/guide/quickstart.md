# 快速下载与安装

本页帮助你用最快的方式下载跨平台独立 TUI 二进制文件、完成 Antigravity 安装并配置第一个自定义模型。

::: tip 无需 Node.js 或拉取源码
预编译的 TUI 单文件二进制已内置经过 SHA-256 校验的补丁包与 YAML 运行时，解压即可运行。
:::

## 1. 下载预编译二进制

前往 **[GitHub Releases 最新版本](https://github.com/LandmineHQ/antigravity-custom-providers/releases/latest)**，选择你的系统压缩包（内含 `antigravity-add-model` / `antigravity-add-model.exe` 与 `RUN-README.txt`）：

| 操作系统与架构 | 压缩包文件名 | 适用场景 |
| --- | --- | --- |
| Windows x64 | `antigravity-add-model-windows-x64.zip` | Windows 10 / 11（64 位） |
| macOS Apple Silicon | `antigravity-add-model-darwin-arm64.tar.gz` | M1 / M2 / M3 / M4 Mac |
| macOS Intel | `antigravity-add-model-darwin-x64.tar.gz` | Intel Mac |
| Linux x64 (glibc) | `antigravity-add-model-linux-x64.tar.gz` | Ubuntu / Debian / Fedora / Arch |
| Linux x64 (musl) | `antigravity-add-model-linux-x64-musl.tar.gz` | Alpine Linux 等 musl 发行版 |
| Linux arm64 (glibc) | `antigravity-add-model-linux-arm64.tar.gz` | ARM64 Linux（glibc） |
| Linux arm64 (musl) | `antigravity-add-model-linux-arm64-musl.tar.gz` | ARM64 Alpine Linux |

## 2. 启动 TUI 安装工具

::: code-group
```powershell [Windows]
# 解压 antigravity-add-model-windows-x64.zip 后直接双击 antigravity-add-model.exe
# 或在 Windows Terminal / PowerShell 中运行：
.\antigravity-add-model.exe
```

```bash [macOS]
tar -xzf antigravity-add-model-darwin-arm64.tar.gz   # Intel 请改为 darwin-x64
chmod +x antigravity-add-model
# 如遇 Gatekeeper 提示，先移除隔离属性：
xattr -dr com.apple.quarantine ./antigravity-add-model
./antigravity-add-model
```

```bash [Linux]
tar -xzf antigravity-add-model-linux-x64.tar.gz
chmod +x antigravity-add-model
./antigravity-add-model
```
:::

::: warning 未签名提示
二进制文件未进行商业代码签名：Windows SmartScreen 提示时选择“更多信息 → 仍要运行”；macOS 请按上方命令移除隔离属性或右键打开。
:::

## 3. 点击完成四步安装

安装前请**先手动完全退出 Antigravity 客户端**（本工具不会强制结束正在运行的进程）。

1. **`[1 目录检测]`**：启动后自动扫描默认安装位置。如果未能自动识别，可点击 `[ 手动输入目录 ]` 并输入或直接将 Antigravity 文件夹拖入终端窗口：
   - **Windows**：安装根目录（通常在 `%LOCALAPPDATA%\Programs\antigravity`，含 `Antigravity.exe` 和 `resources\`）或 `resources` 目录（必须包含 `app.asar`）。
   - **macOS**：`/Applications/Antigravity.app`（含 `Contents/Info.plist` 与 `Contents/Resources/app.asar`）。
   - **Linux**：安装根目录（如 `~/.local/share/Programs/antigravity`、`/opt/antigravity`）或 `resources` 目录（必须包含 `app.asar`）。
   - 如果目录内出现的是 `resources/app/out/` 而没有 `app.asar`，说明那是 **Antigravity IDE**，请查看 [IDE 与 VS Code 扩展](/guide/ide-and-vscode)。
2. **`[2 安装/更新]`**：
   - **Windows 用户**：如果原生模型列表缺少自定义模型，可勾选 **同时修补 `language_server.exe` 模型目录端点**（需占用本地 `50999` 端口）。
   - **macOS 用户**：默认推荐 **克隆到 `~/Applications/Antigravity (add-model).app` 并本地 Ad-hoc 重签名**，不会修改官方原版 App，避免代码签名失效。
   - 点击 **`开始安装前安全预检`**（只读检查，不修改文件），全部通过后点击 **`确认并开始安装`**。
3. **重启 Antigravity**：手动重新打开 Antigravity（macOS 克隆模式请打开 `~/Applications/Antigravity (add-model).app`）。
4. **添加第一个自定义模型**：
   - 进入 **Settings → Models & Usage → Custom Models**。
   - 点击 **Add Provider**，填写 Provider ID、Base URL 与协议（如 `openai-completions`）。
   - 输入 API Key（仅加密存储在本机）或填写 `apiKeyEnv` 环境变量名。
   - 手动添加模型或点击模型发现勾选所需模型，然后保存 Provider 卡片。

## 4. 源码安装（开发者可选）

需要自行修改源码或使用 IDE 适配器时（需 Node.js `>= 22.12`，编译 TUI 需 Bun `1.4.4`）：

```bash
git clone https://github.com/LandmineHQ/antigravity-custom-providers.git
cd antigravity-custom-providers
npm ci --ignore-scripts
npm run build

# 启动源码版 TUI（需 Bun）
npm run tui

# 或直接使用 Node CLI 预检与安装
node scripts/deploy.mjs --check
node scripts/deploy.mjs
```
