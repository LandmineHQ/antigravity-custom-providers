# Antigravity Desktop 2.42.0：Remote Control 模型过滤与目录适配记录

本记录基于 Windows 独立桌面版 **2.42.0** 的静态分析（`app.asar`、`language_server.exe` 反汇编与内置前端 `main.js` 源码提取）以及对本机运行中 2.42.0 语言服务器与日志的只读观测。

## 观测现象与根因拆分

升级至 2.42.0 后，本地桌面端正常，但 Remote Control（UA `AgyRemoteWeb`）出现两项相互独立的异常表现：

1. **现象 A（编排行分裂、失去二级角色菜单）**：Remote 模型列表中并列出现 `Orchestrator (Neon)`（`gemini-pro-orchestrator-neon` / `MODEL_PLACEHOLDER_M537`）与 `Orchestrator (Carbon)`（`gemini-pro-orchestrator` / `MODEL_PLACEHOLDER_M667`），不再折叠为单一 `Orchestrator` 行并在二级菜单中选择其他模型。
2. **现象 B（Remote 自定义模型缺失）**：本地桌面可见的全部 10 条自定义模型变体在 Remote 模型列表中消失。

### 现象 A：Remote Control 托管前端的静态能力门控（静态证据）

- Remote Control 页面由 Google 托管（`GetRemoteControlInfo.companionOrigin = "https://antigravity.google.com"`）；语言服务器远程隧道仅放行 Connect RPC，不向远端分发本地前端脚本。
- 在内置前端中，主机识别将 `Web.Desktop.RemoteControl`、`Mobile`、`Pwa` 均映射至 `wMc(...)`。`wMc` 仅声明 `remoteConversationCapabilities: { feature: { extensions: false } }`，未启用 `orchestratorModels`；合并基础托管远程能力配置后，`B_(qk())` 恒为 `false`（对比 `hMc` 为 RemoteAgents 显式设置 `orchestratorModels`）。
- 当 `B_(qk()) === false` 时，Composer 传入模型选择器 `ice` 的 `orchestratorPickable`（`dd`）为 `false`，导致 `ice` 将 `orchestratorPick`（`E`）置为 `undefined`。下游 `zvd` 因此跳过 `DYc` 折叠逻辑，且不渲染 `Avd` 二级角色子菜单，两条编排行原样并列展示。
- 实测本机 `GetMendelFlags` 已返回未禁用的 `enable-orchestrator-model-selection` 以及包含自定义模型 ID 的 `orchestrator-model-roles`（共 830 条实验项，`use-aicode-mendel` 已禁用），排除了 Mendel 门控或角色数据缺失导致的可能。
- **边界**：该行为由 Google 托管的 2.42 Remote Control 前端能力配置决定。本插件不修改远端页面，也不改写语言服务器二进制，因此本地补丁无法在 Remote 页面恢复单行折叠与二级角色菜单，需等待厂商前端启用对应能力。

### 现象 B：语言服务器远端模型白名单过滤（实测 + 静态证据）

- **实测证据**：查询运行中 2.42.0 语言服务器的 `GetUserStatus`（无论是否携带 `X-Jetski-Via-Remote-Control: true`），`cascadeModelConfigData` 中的 33 条模型（官方 23 条 + 2 条编排行 + 10 条自定义）全部启用；但 `remoteCascadeModelConfigOverride` 中的 10 条自定义模型全部被标记为 `disabled: true`、`tagDescription: "not available for remote agents"`。
- **静态证据**：
  - `GetRemoteCascadeModelConfigData` 先获取本地 `cascadeModelConfigData`，再经 `ListRemoteAgentModels` -> `fetchRemoteAgentModels` -> `getRemoteAgentProtoValuesWithTransport` 发起 HTTP `GET` 请求至 `{AICODE_ENDPOINT_URL 或 https://aicode.googleapis.com}/v1alpha/remote:listAvailableModels`，使用 `protojson.Unmarshal` 解析为 `ListAvailableModelsResponse`。
  - `filterRemoteCascadeModelConfigData` 读取响应顶层 `models[]` 中所有非零 `model` 枚举值组成白名单集合；遍历本地 `clientModelConfigs`，凡 `modelOrAlias.model` 不在白名单中的条目一律置 `disabled = true`、清空配额信息并写入 `tagDescription = "not available for remote agents"`。
  - Remote Control 前端通过 `Jfb` / `iAa` 读取 `remoteCascadeModelConfigOverride` 并过滤 `disabled` 条目，导致全部自定义模型不可见。

## 本次修复方案

### 1. 路径隔离的 `AICODE_ENDPOINT_URL` 注入

静态反汇编 `isAICodeRequestURL` 与 `matchesEndpointBaseURL` 表明，`CodeAssistClient.setHeaders` 与 `setAccountTrackAndQuotaProjectHeaders` 依据 `AICODE_ENDPOINT_URL` 的 scheme、host 及路径前缀判断请求是否归属 AICode 通道。如果将 `AICODE_ENDPOINT_URL` 设为根地址 `http://localhost:<port>`，同一本地代理端口上的 Cloud Code（`/v1internal:*`）请求会被误判为 AICode 请求。

为此，`scripts/runtime-patch.mjs` 在 `startLanguageServer` 入口处执行路径隔离注入：

- 本地会话：等待 `startProxy()` 成功后设置 `process.env.AICODE_ENDPOINT_URL = 'http://localhost:<port>/__aicode'`。
- WSL 会话：不启动本地代理，且在供应商调用 `resolveWslServerEnvironment({ hostEnv: process.env })` 之前执行 `delete process.env.AICODE_ENDPOINT_URL`，避免前一次本地启动的环境变量泄漏至 WSL。
- `startProxy()` 失败时直接抛错，不修改 `process.env`。

实测确认 `resolveAICodeBaseURL`、`remoteAgentBaseURL`、`getRemoteAgentURL` 及 `aicodeRemoteAgentTransport.scottyStartURL` 均完整保留 `AICODE_ENDPOINT_URL` 中的 `/__aicode` 路径前缀，而 `matchesEndpointBaseURL` 仅匹配 `/__aicode` 与 `/__aicode/...`，不会影响同端口的 Cloud Code 与 Gemini 请求。

### 2. 本地代理 `/__aicode` 路由与 `remote:listAvailableModels` 枚举注入

- `src/proxy.ts` 在主请求分发中优先匹配 `/__aicode` 与 `/__aicode/...`，剥离 `/__aicode` 前缀并校验非协议相对路径且解析后 origin 严格等于 `https://aicode.googleapis.com`（异常路径直接返回 HTTP 400）。
- 对于 `GET` / `POST /__aicode/v1*/remote:listAvailableModels`：
  - 若存在已启用的自定义模型（同时支持 YAML `providers.yaml` 运行时与旧版 `custom_models.json`），代理移除上游请求的 `accept-encoding`，缓冲响应（上限 8 MB），在 2xx 且未压缩且 JSON 合法时调用 `mergeRemoteAgentModelOptions` 向顶层 `models[]` 去重追加每个自定义变体的 `MODEL_PLACEHOLDER_M*` 枚举项（附 `displayName`、`description`、`modelId`、`isDefault: false`），保留所有原有官方条目、顺序与 `modelTiers`/`groupedModels`/`defaultAgentModelId` 等字段，并更新 `content-length`。
  - 未配置自定义模型时直接透传，不触发身份分配或文件锁；非 2xx、压缩响应或非 JSON 响应均原样透传。
- 其余所有 `/__aicode/*` 请求（如 `/v1alpha/fetchConfig`、`/v1alpha/streamGenerateContent`、`/upload/v1alpha/...`）保持原始方法、路径、查询串、请求头与响应编码，直接流式透传至 `https://aicode.googleapis.com`。

### 3. 2.42 目录与角色兼容更新

- **角色后缀归一化**：2.42 前端 `yYc` 扩展为 `/-(none|low|medium|high|xhigh|max)(?:-effort)?$/`（新增 `none` 与 `-effort` 后缀）。已更新 `nativeRoleCatalogId` 及相关碰撞隔离、角色资格测试。
- **保留编排名称**：2.42 语言服务器 `synthesizeOrchestratorModels` 与 `aliasOrchestratorModel` 新增保留名 `gemini-flash-worker-agy`（及枚举 `M667`/`M669`）。`src/providerNativeCatalog.ts` 的 `isNativeOrchestratorId` 已加入 `gemini-flash-worker-agy` 避让（涵盖自由 effort 拼接出该名称的情况）；自定义占位符池上限仍为 `M0..M650`，不与官方新增枚举冲突。

## 已知权衡与限制

- **AICode gRPC 语音听写**：静态反汇编显示 `AICodeGRPCEndpoint`（由 `DoWithAICodeDictationConn`、`StartAICodeDictation`、`voiceTranscriberOptions` 等音频听写路径调用）通过 `resolveAICodeBaseURL` 推导 `host:port`。设置 `AICODE_ENDPOINT_URL` 后该 gRPC 拨号会指向本地 HTTP/1.1 代理端口，当前代理不承载 HTTP/2 gRPC，因此在启用本地补丁时基于 AICode gRPC 的语音听写不可用。
- **Remote Control 编排行折叠**：见上文现象 A；补丁恢复 Remote 自定义模型后，Remote 列表中仍将并列显示 `Orchestrator (Neon)` 与 `Orchestrator (Carbon)` 且不具备二级角色子菜单，直至厂商托管前端放开 `orchestratorModels`。

## 验证范围

- **已验证（本地自动化与只读预检）**：
  - TypeScript 编译（`npm run build`）、ESLint（`npm run lint`）、全量 Vitest 单元测试与集成测试（含新增 `src/__tests__/remote-agent-models.test.ts` 与更新后的 `runtime-patch` / `orchestrator-roles` / `provider-native-catalog` / `provider-proxy-integration` 回归）、本地 mock 集成冒烟测试（`npm run test:integration`）。
  - 针对本机已安装 Windows standalone **2.42.0** 执行只读部署预检 `node scripts/deploy.mjs --check`，确认三个运行时入口全部通过。
- **尚未实机验证**：
  - 因本机 Antigravity 2.42.0 正在运行，本次未执行写入式 `deploy.mjs`，也未重启语言服务器在真实 Remote Control 会话中端到端验证 `AICODE_ENDPOINT_URL` 生效与远端模型下拉展示。需关闭 Antigravity 后执行部署并重启，再于真实 Remote Control 页面复测。
