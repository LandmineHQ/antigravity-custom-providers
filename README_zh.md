<h1 align="center">Antigravity Custom Model Enabler</h1>

<p align="center">
  <strong>属于你的服务商。属于你的本地模型。无缝集成于 Antigravity。</strong><br>
  适用于桌面端应用与 Antigravity IDE 的模型管理工具。
</p>

<p align="center">
  <a href="https://github.com/LandmineHQ/antigravity-custom-providers/actions/workflows/ci.yml"><img src="https://github.com/LandmineHQ/antigravity-custom-providers/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="#安装指南"><img src="https://img.shields.io/badge/Node.js-22.13%2B-339933?logo=nodedotjs&logoColor=white" alt="Node.js 22.13 or newer"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache--2.0-2563eb" alt="Apache License 2.0"></a>
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong> · <a href="README_es.md">Español</a> · <a href="README_tr.md">Türkçe</a> · <a href="README_ru.md">Русский</a> · <a href="README_hi.md">हिन्दी</a> · <a href="README_ar.md">العربية</a>
</p>

<p align="center">
  <a href="#安装指南"><strong>快速开始</strong></a> ·
  <a href="#快速链接">快速链接</a> ·
  <a href="#界面截图">界面截图</a> ·
  <a href="#文档指南">文档指南</a> ·
  <a href="https://github.com/LandmineHQ/antigravity-custom-providers/issues/new">提交问题 (Issue)</a>
</p>

---

在 Antigravity 内置模型的基础上，添加外部 API 服务商与本地模型。你可以在设置（Settings）中完成配置，并在对话模型选择器中切换模型。请求由本地代理直接发送到每个模型配置的服务商端点。

> [!IMPORTANT]
> **独立的 Electron 桌面端应用**请使用下方的增量安装程序。独立的**基于 VS Code 的 Antigravity IDE** 则使用专属的[设置适配器与本地 Web 管理器](docs/ide.md)。Windows 版 IDE **2.5.5** 的登录、原生模型选择及流式对话功能已通过本地 OpenAI 兼容服务商完成验证；详情请参阅[验证结果说明](docs/ide.md#validation-boundary)。自定义模型路由适用于本地会话，官方原有的 WSL 路由逻辑保持不变。安装前请先查阅[兼容性说明](docs/compatibility.md)。

## 快速链接

| 快速上手 | 配置与连接 | 帮助与项目信息 |
| --- | --- | --- |
| [安装指南](#安装指南) | [添加你的第一个模型](#添加你的第一个模型) | [故障排查与恢复](#更新诊断与恢复) |
| [添加你的第一个模型](#添加你的第一个模型) | [YAML 配置指南](#添加你的第一个模型) | [受支持的应用版本与目录结构](docs/compatibility.md) |
| [服务商与模型目录](docs/providers.md) | [旧 JSON 配置参考](docs/configuration.md) | [更新日志 (Changelog)](CHANGELOG.md) |
| [开发与贡献](#开发与贡献) | [Google 账号池设置](docs/configuration.md#google-cloud-code-account-pools) | [浏览现有 Issue](https://github.com/LandmineHQ/antigravity-custom-providers/issues) |
| [Antigravity IDE 配置指南](docs/ide.md) | [基于源码的功能特性对比](docs/feature-parity.md) | [IDE 状态检查与还原](docs/ide.md#status-and-recovery) |

## 核心功能

| 功能特性 | 包含内容 |
| --- | --- |
| **模型管理** | 按服务商分组、搜索、编辑、复制、启用/禁用以及模型自动发现。 |
| **连接主流与本地服务商** | 支持 OpenAI、Anthropic、Gemini、OpenRouter、[Cloudflare Workers AI](docs/providers.md#cloudflare-workers-ai) 等兼容 API；支持 Ollama、LM Studio、vLLM 等本地推理服务。 |
| **精细化请求调优** | 协议选择、推理/思考（Reasoning）参数设置、上下文/输出长度限制、自定义请求头、超时控制、同一模型重试及熔断器（Circuit Breaker）。 |
| **选择子代理模型** | 内置模型或自定义模型均可通过 `invoke_subagent` 将任务委派给已配置并启用的模型；并行子代理的路由相互独立，切换服务商时保留原始工具调用历史。[配置说明](docs/configuration.md#subagent-model-selection)。 |
| **Google 账号池支持** | 使用受识别的 IDE **2.5.5** 安装通过 **Antigravity account** 登录，或使用自己的 OAuth 客户端；支持项目准备、凭据加密存储、配额检查、自适应账号选择及模型级别的冷却时间。[真实登录、令牌刷新与生成验证结果](docs/configuration.md#verified-google-account-flow)。 |
| **账号卡片管理** | 可折叠面板支持启用/停用账号、修改标签、从池中移除及 Preferred/Automatic 切换。各池的项目与配额独立保留；套餐标识仅使用提供商返回的数据。Native fallback 开关仅使用模型精确匹配的 Cloud Code 池，不转向公开 Gemini API。[详情](docs/configuration.md#quota-panel-and-preferred-accounts)。 |
| **可见上下文估算** | 识别到原生模型选择器后，只读圆环以 `~` 标记估算、以 `?` 标记用量未知。隐藏提示词、工具定义和图片不计入。优先采用已配置的上下文上限；点击后可通过有时间和大小限制的公开 models.dev 目录查询缺失上限，不修改配置。[估算范围](docs/configuration.md#native-context-estimate)。 |
| **直连请求诊断** | 内置诊断工具，可查看近期请求、实测延迟/Token 消耗，并提供显式的轻量生成测试。 |
| **连接 Antigravity IDE** | 可逆的设置适配器、托管代理启动器与浏览器端模型管理器；已在 Windows IDE 2.5.5 上配合本地 OpenAI 兼容服务商验证原生模型选择器与流式对话。[查看配置指南](docs/ide.md)。 |
| **保持原生模型选择稳定** | 为模型别名和推理强度变体提供持久、无冲突的 ID，并支持明确的[原生选择器容量管理](docs/ide.md#native-model-identities-and-capacity)。 |
| **配置导入与分享** | YAML 完整配置或单 provider 导入预览与确认；按 UUID 合并，替换时列出删除项；默认不导出保存的秘密。 |

安装程序会完整保留已安装应用的原生运行时，仅注入经过校验的钩子（Hooks）。它会按版本保留独立备份，并在部署失败时自动回滚。有关实现细节与功能范围，请参阅[功能特性对比](docs/feature-parity.md)。

## 界面截图

### 模型管理器 — 历史版本截图

下图展示旧版 JSON 管理界面，仅供历史参考；当前 YAML 配置流程见[添加你的第一个模型](#添加你的第一个模型)。

<p align="center">
  <a href="assets/model_manager.jpg"><img src="assets/model_manager.jpg" width="1000" alt="旧版模型管理器，展示服务商分组、模型搜索、自动发现、导入和导出"></a>
</p>

*旧版管理器控件在隔离浏览器演示环境中的截图，模型配置仅为示例。点击图片可查看原图大小。*

### 模型编辑器 — 历史版本截图

旧版 JSON 管理器的编辑界面，仅作历史参考。

<p align="center">
  <a href="assets/model_editor.jpg"><img src="assets/model_editor.jpg" width="1000" alt="包含服务商、API 格式、模型 ID、模型发现及高级设置的模型编辑器"></a>
</p>

<details>
<summary><strong>桌面端对话模型选择器 — 早期版本预览</strong></summary>

<p align="center">
  <img src="assets/chat_model_dropdown.png" width="720" alt="在 Antigravity 对话选择器中与内置模型并列显示的自定义模型">
</p>

*早期桌面版本示例。实际显示的模型名称与可用性取决于你配置的服务商。*

</details>

## 安装指南

### 1. 获取项目并构建

你需要安装**独立的 Antigravity 桌面端应用**、Git 以及 **Node.js 22.13 或更高版本**。

```sh
git clone https://github.com/LandmineHQ/antigravity-custom-providers.git
cd antigravity-add-model
npm ci --ignore-scripts
npm run build
```

已经克隆过仓库？请先拉取最新代码（`git pull`），然后重新运行依赖安装与构建命令。

正在使用 **Antigravity IDE**？请前往阅读 [IDE 配置指南](docs/ide.md)，而无需运行下方的独立版安装命令。IDE 版的基本流程如下：

```sh
npm run ide:check -- --resources "/path/to/Antigravity IDE/resources"
npm run ide:apply -- --resources "/path/to/Antigravity IDE/resources"
npm run proxy:start -- --open
npm run ide:launch -- --resources "/path/to/Antigravity IDE/resources"
```

### 2. 检查并为已安装的应用打补丁

请先完全关闭 Antigravity 及其语言服务器（Language Server）进程。在仓库根目录下运行：

```sh
node scripts/deploy.mjs --check
node scripts/deploy.mjs
```

第一条命令仅检查兼容性，不会修改已安装的文件；第二条命令正式应用插件补丁。部署成功后重新打开 Antigravity 即可。

如果自动检测未能找到你的应用安装位置，请为两条命令指定相同的显式路径：

```sh
node scripts/deploy.mjs --check --resources "/path/to/Antigravity/resources"
node scripts/deploy.mjs --resources "/path/to/Antigravity/resources"
```

`--resources` 参数支持传入 `resources` 目录、应用安装根目录或 macOS 的 `.app` 包路径。在替换任何应用文件之前，安装程序会自动拒绝未知或不兼容的目录结构。

<details>
<summary><strong>各平台封装脚本与可选的 Windows 端点补丁</strong></summary>

各平台封装脚本底层调用同一个安装程序，并支持完全相同的命令行参数。

| 平台 | 封装脚本 |
| --- | --- |
| Windows / PowerShell | `./deploy.ps1` |
| macOS 独立桌面版 | `bash deploy.sh` |
| Linux | `bash deploy_linux.sh` |

部分已识别的 Windows 语言服务器（Language Server）二进制文件会绕过可配置的模型列表端点。针对此类版本，可以检查并应用可选的二进制补丁：

```powershell
.\deploy.ps1 --check --patch-language-server
.\deploy.ps1 --patch-language-server
```

该选项固定占用端口 **50999**，并同样纳入备份与回滚机制中，仅适用于受识别的 Windows 二进制文件。详情请参阅 [Windows 端点补丁说明](docs/compatibility.md#optional-windows-language-server-endpoint-patch)。

</details>

## 添加你的第一个模型

本次重构在 **Settings → Models & Usage** 中使用内嵌的 provider 卡片。旧截图和下文 Google 账号池说明对应旧 JSON 模式；迁移预览会列出不能无损转换的功能，不会静默丢弃后自动启用。

1. 已有旧配置时，先选择“生成旧配置迁移预览”，核对分组、协议、身份和警告。确认后才备份原文件并启用 YAML；打开页面不会自动迁移。
2. 新配置添加 provider，填写可编辑的 Provider ID、连接地址和四种协议之一：`openai-completions`、`openai-responses`、`anthropic-messages`、`google-generative-ai`。
3. API key 只写入独立加密凭据库；也可配置 `apiKeyEnv`。已保存的 key 优先，每次新请求取最新值，界面不回显秘密值。
4. 手动添加模型，或从服务商目录中搜索并勾选模型。发现结果仅修改当前草稿，未返回的手工记录保留；点击该 provider 的保存按钮后才生效。

Provider 和模型各有稳定 UUID。Provider ID、上游模型 ID、显示名可修改；同一 provider 内允许多个记录使用相同的上游模型 ID。普通模型默认不加入 Orchestrator/Executor，需要按角色显式勾选。

每条模型记录可声明 `reasoningEfforts` 与默认档位；档位键用于选择器，值是协议实际发送的拼写。一个记录在原生选择器中形成一个 effort family，无需复制多条模型。`off: null` 表示不发送 effort 参数，不代表上游一定关闭推理。

内部请求映射可选择动态 `default`、`origin` 或具体 provider/model/effort，修改立即保存。provider 卡片使用独立保存/取消；并发修改同一字段会报告冲突并保留草稿。

完整配置和单 provider 均支持 YAML 导入/导出。导入必须先预览再确认，默认按 UUID 合并，可明确选择替换并检查删除列表；导出不含保存的密钥和秘密请求头。原生刷新会报告确认状态或失败重试，不能把保存成功等同于目录已更新。

**实施与验证边界：**Remote Control 同页管理尚未接入；普通 worker／battle／fork 子会话尚无可信角色绑定，无法确认角色的自定义模型请求会在调用上游前拒绝。主动目录刷新、角色更新及 SIDE_QUESTION 接线尚未实机验收。自动化测试与静态检查不等于已部署验证；详见[实施状态与验收缺口](docs/model-refactor-implementation.zh.md#仓库实施状态2026-12-02)。

> [!NOTE]
> 连接测试成功仅代表模型列表拉取或身份认证通过，并不会实际发起对话生成，也无法证明账户拥有充足的生成配额。对于不提供模型列表查询接口的服务商，依然可以通过手动输入模型 ID 的方式完成配置。

### 支持的服务商与高级选项

| 连接类型 | 预设目录中包含的服务商示例 |
| --- | --- |
| 多模型聚合平台 | OpenRouter、Together AI、Hugging Face Inference Providers、Fireworks AI、SiliconFlow（硅基流动）、Novita AI |
| 官方直连 API | OpenAI、Anthropic、Google Gemini、DeepSeek、Groq、Mistral、xAI、Cerebras、SambaNova、Alibaba Cloud Model Studio（阿里云百炼 / DashScope）、NVIDIA NIM |
| 本地推理服务 | Ollama、LM Studio、llama.cpp、vLLM、LocalAI、TabbyAPI、Text Generation WebUI |
| 其他自定义端点 | LiteLLM、兼容的自定义端点（Custom Endpoint）或带身份认证的模型网关 |

预设项（Presets）会自动填充默认参数；**API format**（API 格式）决定了请求协议的转换方式。具体的模型 ID 与访问权限取决于对应服务商。完整列表可查看[服务商预设目录源码](src/providers.ts)。

**需要接入数百种模型选择？** OpenRouter 等多模型聚合平台支持通过 **Fetch provider models** 实时获取在线模型目录。你可以搜索并勾选所需模型；插件会自动导入可用的上下文/输出长度限制以及视觉（Image）/推理（Reasoning）元数据，同时保留你手动设置的覆盖项。模型目录会随时间动态更新，列出的模型仍需你的账户具备相应访问权限及任务所需能力。详情请参阅[服务商配置与模型发现](docs/providers.md)。

**使用视觉（识图）模型？** 桌面端代理支持将图片输入原生转发至兼容 OpenAI 和 Anthropic 协议的端点（包括支持多模态视觉的 DeepSeek 模型）。关于能力覆盖开关、支持的图片格式与端点要求，请参阅[图片输入配置指南](docs/configuration.md#image-inputs)。

展开 **Advanced settings**（高级设置）可配置请求限制、推理思考参数、自定义请求头、同一模型重试及其他选项。Google 账号池的原生 failover 是独立机制，仅使用模型精确匹配的 Cloud Code 账号池。各字段定义与导入示例请参阅[配置参考文档](docs/configuration.md)。

如需使用 Google 账号池，请选择 **Google Cloud Code account pool** 并按照[账号池配置指南](docs/configuration.md#google-cloud-code-account-pools)操作。可通过受识别的 IDE **2.5.5** 安装使用 **Antigravity account** 登录，也可选择 **My Desktop OAuth client** 使用自己的客户端；账号与服务的可用资格仍由服务商控制。

## 架构与工作流原理

```mermaid
flowchart LR
    Desktop["Antigravity 桌面端"] --> Proxy["本地模型代理 (Local Proxy)"]
    Proxy --> Builtin["内置 Google 模型"]
    Proxy --> Providers["外部 API / 本地模型"]
```

本插件在保留官方原生运行时的前提下增量注入设置界面控件。本地代理将请求直接发送到各模型配置的服务商端点。

## 更新、诊断与恢复

每当 Antigravity 客户端升级后，请先重新构建插件并再次运行兼容性检查，确认无误后再重新部署。

| 需求场景 | 执行命令 |
| --- | --- |
| 检查构建产物、模型配置与本地服务状态 | `npm run doctor` |
| 以 JSON 格式输出诊断结果 | `npm run doctor -- --json` |
| 检查指定路径下的安装兼容性 | `npm run patch:check -- --resources "/path/to/Resources"` |
| 向受支持的安装目录重新应用插件 | `npm run doctor:repair -- --resources "/path/to/Resources"` |
| 还原此安装程序创建的备份 | `npm run patch:restore -- --resources "/path/to/Resources"` |

执行修复（`repair`）或还原（`restore`）前请先关闭应用。如使用 Windows 语言服务器二进制补丁，请附带相应的端点补丁参数。若检测到应用文件已被后续的官方更新覆盖修改，还原程序会拒绝覆盖以保护新版本文件。

| 常见问题现象 | 排查起点 |
| --- | --- |
| 安装程序报告 `NOT_SUPPORTED` 或 `UNSUPPORTED_RUNTIME` | 确认你安装的是独立桌面版应用，并核对[受支持的目录结构与版本](docs/compatibility.md)。 |
| 应用更新后出现黑屏 | 请按照[启动恢复指南](docs/compatibility.md#black-screen-after-an-update)操作；切勿随意还原旧版本的备份归档。 |
| 模型未显示在列表中 | 检查该模型是否已启用、已保存，并确认填写的 Provider model ID 准确无误。 |
| 服务商返回 401、403 或 404 错误 | 检查 API 密钥凭据、账户权限/所在地区限制、API URL 格式以及模型名称是否可用。 |
| 端口 50999 被占用 | 应用了二进制补丁的 Windows 版本需要固定占用该端口；未打二进制补丁的常规模式可自由选用其他端口。 |
| TLS 连接失败 | 检查目标端点的 SSL 证书有效性以及系统的受信任根证书（CA）配置。 |

更多详情请参阅：[兼容性与故障恢复](docs/compatibility.md) · [模型配置参考](docs/configuration.md)

## 凭据与数据安全

| 组件 | 存储位置与安全机制 |
| --- | --- |
| 桌面端插件（旧 JSON 模式） | 模型配置保存在 `~/.gemini/antigravity/custom_models.json`。已保存的 API 密钥、自定义请求头及 Google 凭据均经过加密存储，并在编辑器中脱敏显示。 |
| 加密回退机制 | 当操作系统级安全存储不可用时，将回退使用本地 AES-256-GCM 加密，密钥保存在 `~/.gemini/antigravity/.model-credentials-key`。进行私人备份时请妥善保管该密钥文件。 |
| 模型配置导出 | 导出时会自动剔除已保存的 API 密钥、自定义请求头以及 Google 令牌/客户端密钥，仅保留常规模型配置字段。 |

请使用 **Export** 功能安全地分享模型配置。在直接复制本地配置文件夹之前，请先阅读[数据处理说明](docs/configuration.md#credentials-and-data)。

## 文档指南

| 文档名称 | 涵盖内容 |
| --- | --- |
| [旧 JSON 配置参考](docs/configuration.md) | 模型字段、旧配置迁移、Google 账号池及凭据管理；当前 YAML 流程见[添加你的第一个模型](#添加你的第一个模型) |
| [服务商与模型目录 (Providers and model catalogs)](docs/providers.md) | 主流服务商、API 端点地址、大型目录自动发现及账户要求 |
| [兼容性与恢复 (Compatibility and recovery)](docs/compatibility.md) | 受支持的目录结构、版本更新、备份机制与故障排查 |
| [功能特性对比 (Feature comparison)](docs/feature-parity.md) | 参考仓库对比、已实现特性及差异说明 |
| [更新日志 (Changelog)](CHANGELOG.md) | 最新改动与历史版本发布记录 |

## 开发与贡献

桌面端插件采用 TypeScript 编写（位于 `src/` 目录），并编译输出至纳入版本控制的 `dist/` 目录。

```sh
npm ci --ignore-scripts
npm run build
npm test
npm run lint
```

CI 自动化测试基于本地模拟服务商数据（Fixtures）和隔离安装包在 Windows、macOS 和 Linux 三大平台上运行。CI 不会验证真实服务商的在线凭据，也无法预验证未来发布的每一个 Antigravity 新版本。

如需新增服务商预设，请从[桌面端服务商预设目录](src/providers.ts)和[协议注册表](src/proxy/registry.ts)入手。提交更改时请附带相应的单元测试并重新构建桌面端产物（`dist/`）。非常欢迎提交 Pull Request；如遇可复现的 Bug，请附带你的应用类型/版本号、操作系统及诊断信息[提交 Issue](https://github.com/LandmineHQ/antigravity-custom-providers/issues)。

## 开源许可与致谢

本项目基于 [Apache License 2.0](LICENSE) 开源。

Antigravity 徽标来自 [Google 官方媒体资源库](https://antigravity.google/press)。

由 **[vahapogut](https://github.com/vahapogut)** 维护 · [LinkedIn](https://www.linkedin.com/in/abdulvahap-ogut-343992398/)

<p align="center"><a href="#快速链接">↑ 返回快速链接</a></p>
