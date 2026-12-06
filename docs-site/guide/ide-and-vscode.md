# Antigravity IDE 与 VS Code 扩展

Antigravity 存在三种不同形态，接入方式各不相同。在安装前请先确认你使用的是哪一种：

| 产品形态 | 安装目录特征 | 对应方式 |
| --- | --- | --- |
| **独立 Electron 桌面版** | `resources/app.asar` | 使用 [可点击 TUI 工具](/guide/tui) 或 `node scripts/deploy.mjs` |
| **Antigravity IDE（基于 VS Code）** | `resources/app/out/` | 使用下方 `ide:*` 可逆设置适配器 + 独立托管代理 |
| **VS Code 官方扩展** | VS Code 扩展目录 | 无需修改文件，通过 `CLOUD_CODE_URL` 环境变量启动 VS Code |

::: warning 不要混用独立版补丁与 IDE
切勿把独立桌面版的 `dist/` 文件复制到 Antigravity IDE 中；TUI 与 `deploy.mjs` 检测到 `resources/app/out/` 时会自动拒绝操作并给出提示。
:::

## Antigravity IDE 接入步骤

从源码仓库运行（需 Node.js `>= 22.12`）：

```bash
npm ci --ignore-scripts
npm run build

# 1. 只读检查 IDE 布局是否受识别
npm run ide:check -- --resources "/path/to/Antigravity IDE/resources"

# 2. 写入经校验的 jetski.cloudCodeUrl 设置（可逆）
npm run ide:apply -- --resources "/path/to/Antigravity IDE/resources"

# 3. 启动独立本地代理（默认端口 50999）并打开认证浏览器管理页
npm run proxy:start -- --open

# 4. 启动 IDE
npm run ide:launch -- --resources "/path/to/Antigravity IDE/resources"
```

- 还原 IDE 配置与停止代理：
  ```bash
  npm run ide:restore -- --resources "/path/to/Antigravity IDE/resources"
  npm run proxy:stop
  ```
- 如果使用 `--data-dir` 指定自定义数据目录，请在 `proxy:start`、`ide:launch`、`proxy:status` 与 MCP 服务中传入同一个路径。
- 由 Electron 桌面版通过 OS `safeStorage` 加密的凭据无法被纯 Node IDE 服务直接解密，请为 IDE 使用独立数据目录或在浏览器管理页重新录入密钥。

## VS Code 扩展路由

官方 Google Antigravity VS Code 扩展不需要修改任何应用文件：

1. 启动本地代理：`npm run proxy:start -- --open`（默认 `http://127.0.0.1:50999`）。
2. 在环境变量中设置 `CLOUD_CODE_URL=http://127.0.0.1:50999` 后启动 VS Code，后端进程会继承该地址。
3. 远程 SSH / WSL 窗口仍沿用官方原有路由路径，自定义模型路由仅作用于本地会话。
