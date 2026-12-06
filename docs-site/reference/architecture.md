# 架构与安全边界

<ThemedSvg
  name="hero-overview"
  alt="Antigravity Custom Providers 整体架构与数据流示意图"
/>

## 三处安全扩展点（零前端补丁）

对独立桌面版进行增量部署时，安装程序绝不执行任何官方 JavaScript，仅通过 TypeScript AST 与 `node:vm` 语法检查定位并修改以下三处官方扩展点：

1. **`dist/main.js` → `app.whenReady()`**：在应用启动阶段注册插件专属 IPC 通道并启动本地回环模型代理。
2. **`dist/languageServer.js` → `startLanguageServer` 参数**：将推理端点参数指向本地回环代理地址，保持官方认证与 WSL/远程启动路径不变。
3. **`dist/preload.js` 末尾追加**：注入传输中立的设置面板挂载脚本，不改动原有 `contextBridge` 暴露的官方 API。

所有扩展模块均放入独立的 `dist/modelPatch/` 目录，伴随经过闭包校验的私有 `yaml` 2.x CommonJS 运行时一起打包进 `app.asar`。每次部署均先在临时目录打包、逐文件校验 SHA-256 完整性，再执行可回滚的原子替换。

## 宿主侧密钥隔离

| 数据文件（`~/.gemini/antigravity/`） | 内容 | 安全边界 |
| --- | --- | --- |
| `providers.yaml` | Provider 卡片、模型列表与路由规则 | 严格 YAML 1.2，拒绝包含明文密钥字段，支持安全导出分享。 |
| `provider_credentials.json` | 按 Provider UUID 索引的加密 API Key 与私密请求头 | 仅限宿主进程读取；优先 OS `safeStorage`，不可用时退回本地 AES-256-GCM。 |
| `.model-credentials-key` | 本地 AES-256-GCM 32 字节密钥 | 权限 `0600`，切勿上传或共享。 |
| `custom_model_identities.json`、`provider_legacy_aliases.json` | 原生模型选择器占位 ID 与已退役别名映射 | 非密钥元数据，跨设备迁移时随 `providers.yaml` 一同打包。 |
| `session_models/` | 会话模型选择快照（仅存 Provider UUID、Model UUID 与推理档位） | 不复制端点和密钥；每次请求实时从当前配置读取。 |
| `custom_models.json` | 旧版 JSON 模型配置 | 保留用于兼容 IDE 适配器与显式迁移预览。 |

## 独立 TUI 二进制安全模型

- **离线内置载荷**：编译时将 `dist/` 全部必需模块与 `yaml` 运行时压缩打包并附带逐文件 SHA-256 清单；运行时先校验全部哈希再解压至私有临时目录，结束后立即删除。
- **隔离打包子进程**：通过自启动 `--internal-pack-asar` 子进程隔离 `@electron/asar` 工作目录，无需宿主机安装 Node.js。
- **拒绝不安全路径**：拒绝安装目录、备份目录与导入路径中的符号链接或路径穿越，且绝不强制终止运行中的 Antigravity 进程。
