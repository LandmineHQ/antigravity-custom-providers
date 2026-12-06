# 可点击 TUI 工具指南

<ThemedSvg
  name="feature-tui-installer"
  alt="跨平台可点击 TUI 安装与数据管理工具界面结构示意图"
  caption="一个独立二进制覆盖目录检测、安全安装、卸载还原、数据迁移与环境诊断五大模块"
/>

## 交互方式

- **鼠标操作**：在 Windows Terminal、macOS Terminal / iTerm2、VS Code 终端、GNOME Terminal、Alacritty、Kitty 等支持 SGR/X10 鼠标协议的终端中，所有顶部选项卡、目录列表、单选框、复选框、输入框和按钮均**可直接点击**，滚轮可滚动日志与诊断结果。
- **键盘导航**：
  - `1`–`5`：快速切换 5 个功能页（非输入框焦点时）
  - `Tab` / `Shift+Tab` / `↑` / `↓`：移动焦点
  - `Enter` / `Space`：确认操作或切换勾选项
  - `Esc`：退出当前输入焦点或返回上一层
  - `Ctrl+U`：清空当前输入框
  - `Q` / `Ctrl+C`：安全退出
- **拖拽路径粘贴**：支持 Bracketed Paste，直接把文件夹或 `.yaml`/`.json` 文件拖入终端窗口即可，工具自动清理引号、`& ` 前缀和转义空格并展开 `~`、`%LOCALAPPDATA%` 等变量。

## 五大功能页说明

### 1. 目录检测（`[1 目录检测]`）

- 自动扫描当前系统的默认安装目录并去重。
- 针对每个目录只读检测产品类型（独立桌面版 / macOS `.addmodel` 克隆 / Antigravity IDE）、版本号、补丁状态与 Windows `language_server.exe` 端点模式。
- 未检测到安装时会自动展开**手动输入目录**与**平台目录文件清单说明**，输入后实时验证并反馈缺失文件或当前目录实际内容。

### 2. 安装 / 更新（`[2 安装/更新]`）

1. **① 目标与选项**：只读检测运行中的 Antigravity / 语言服务器进程并提示先关闭；提供 Windows `language_server.exe` 端点修补开关与 macOS 克隆重签名 / 原地修补切换。
2. **② 安全预检**：提取并校验内置补丁包（SHA-256），在不改动文件的前提下用 TypeScript AST 与 `vm.Script` 校验 `dist/main.js`、`dist/languageServer.js`、`dist/preload.js` 三处官方锚点。
3. **③ 事务性安装**：独立子进程重打包 `app.asar`，校验完整性后保存原版备份并原子替换（任一步骤异常自动回滚）。
4. **④ 完成**：展示版本、备份路径与后续配置入口。

### 3. 卸载 / 还原（`[3 卸载/还原]`）

- **原地安装还原**：二次确认后比对当前补丁指纹与原版 SHA-256 备份，原子还原 `app.asar`、`app.asar.unpacked` 和 `bin/language_server.exe` 并清理部署状态。
- **macOS 克隆副本卸载**：严格核验 `Info.plist` 中 `CFBundleIdentifier` 以 `.addmodel` 结尾后移除克隆副本，官方原版 App 保持不动。
- **用户数据安全**：卸载过程**绝不删除** `~/.gemini/antigravity` 中的模型配置与凭据。

### 4. 数据导入导出（`[4 数据导入导出]`）

支持查看和切换任意数据目录（默认 `~/.gemini/antigravity`），详见 [数据导入导出与备份](/guide/data-exchange)。

### 5. 环境诊断（`[5 环境诊断]`）

只读检查内置补丁包完整性、所选安装目录预检状态、Windows 语言服务器端点模式、`providers.yaml` 与旧版 `custom_models.json` 校验、加密凭据文件元数据以及本地代理 `127.0.0.1:50999/health`，可一键导出脱敏 JSON 诊断报告。

## 非交互式 CLI 模式（可选）

同一个单文件二进制也支持在自动化脚本中以命令行参数运行：

```bash
./antigravity-add-model --help
./antigravity-add-model --version --json
./antigravity-add-model --detect --json
./antigravity-add-model --check --resources "/path/to/Antigravity"
./antigravity-add-model --install --resources "/path/to/Antigravity" [--patch-language-server]
./antigravity-add-model --uninstall --resources "/path/to/Antigravity"
./antigravity-add-model --doctor --resources "/path/to/Antigravity" --json
./antigravity-add-model --export-yaml ./providers.yaml
./antigravity-add-model --import-yaml ./providers.yaml --mode merge
./antigravity-add-model --export-bundle ./antigravity-bundle.json
./antigravity-add-model --import-bundle ./antigravity-bundle.json
```
