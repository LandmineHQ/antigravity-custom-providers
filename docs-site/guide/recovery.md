# 卸载、升级与故障排查

## 安全卸载与还原官方原版

### 使用 TUI（推荐）

1. 先完全退出 Antigravity 客户端。
2. 打开 TUI 工具，进入 **`[3 卸载/还原]`**。
3. 点击 **`卸载补丁并还原官方原版`** → 再次点击确认按钮。
   - **标准原地安装**：自动校验当前补丁指纹与已保存原版备份的 SHA-256，原子还原 `app.asar`、`app.asar.unpacked` 和 `bin/language_server.exe`，并清理部署备份。
   - **macOS 克隆副本**：严格验证 `CFBundleIdentifier` 以 `.addmodel` 结尾后安全移除克隆 `.app`，官方 `/Applications/Antigravity.app` 未受任何改动。
4. 卸载过程**不会删除** `~/.gemini/antigravity` 中的 `providers.yaml`、`provider_credentials.json` 等用户配置。

### 使用 CLI

```bash
# 独立二进制
./antigravity-add-model --uninstall --resources "/path/to/Antigravity"

# 或源码脚本
node scripts/deploy.mjs --restore --resources "/path/to/Antigravity"
```

## Antigravity 官方升级时的正确流程

- **推荐在官方升级前先卸载还原**：Windows 用户也可以运行 `node scripts/update-preflight.mjs check --resources "..." --json` 检查进程与互斥锁。
- **若官方已先升级**：工具检测到当前 `app.asar` 版本已变化时，会**拒绝还原旧版本备份**（防止把新版覆盖回旧版）。此时请直接进入 TUI **`[2 安装/更新]`** 重新执行预检与安装，或先在 **`[3 卸载/还原]`** 中仅清理过期旧备份。
- **macOS 克隆用户**：官方 App 升级后，只需重新在 TUI 中选择 `/Applications/Antigravity.app` 并执行一次克隆安装，即可重建最新版本的签名副本。

## 常见问题排查

| 现象 | 排查方向 |
| --- | --- |
| 提示 `NOT_SUPPORTED` | 所选目录包含 `resources/app/out/`，属于 Antigravity IDE 而非独立桌面版；请改用 [IDE 适配器](/guide/ide-and-vscode) 或选择独立桌面版目录。 |
| 提示 `UNSUPPORTED_RUNTIME` | 官方新版改动了启动或语言服务器签名；工具已中止写入且未修改任何文件，请等待新版本适配。 |
| Windows 原生选择器看不到自定义模型 | 确认 Provider 与模型均为启用状态；若仍缺失，可在 TUI 安装向导中勾选修补 `language_server.exe`（需确保 `50999` 端口未被占用）。 |
| 上游返回 `401` / `403` / `404` | 检查 API Key（或 `apiKeyEnv`）、账号区域权限、`baseURL` 路径前缀与精确的上游模型 ID。 |
| 端口 `50999` 被占用 | 关闭占用该端口的旧托管代理（`npm run proxy:stop`）或检查冲突程序；本工具不会强制结束外部进程。 |
| 证书 / TLS 握手失败 | 检查上游服务端证书或系统信任根证书；本插件绝不会跳过 TLS 证书校验。 |
| 希望提交 Issue 排错 | 在 TUI **`[5 环境诊断]`** 中点击导出脱敏 JSON 报告，附带操作系统、Antigravity 版本与首条相关错误日志（切勿粘贴 API Key 或私密请求头）。 |
