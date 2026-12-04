# Antigravity Desktop 模型集成现状与重构审阅稿

> 状态：**架构调研／待审阅，尚未实施重构**。  
> 整理日期：2026-12-02（America/New_York）。  
> 仓库基线：`0c5a962`，加当前工作树中已有的可配置原生模型重定向及编辑界面。  
> Antigravity 对照版本：2.37.0，来自此前安装与只读排查；DSH 参考版本：本机已安装的 `0.2.2-rc.5`。仓库 manifest 的 `2.0.1` 是项目自身版本，不是宿主 Desktop 版本。

本阶段阅读仓库和本机 DSH 文档／源码，只创建本说明文档。没有修改业务代码、运行配置或凭据，没有删除 gateway，没有构建、部署、停止或重启 Antigravity。本文区分**当前代码行为**、**此前实机观测**和**拟议方案**；拟议配置不是当前版本已经支持的格式。

## 1. 先给结论

当前项目并不是一个完整的 provider 管理系统，而是向官方 Electron Desktop 添加模型管理 UI 与本机代理的补丁：

1. 在官方主进程、语言服务器启动和 preload 中安装少量集成入口。
2. 将本机 Language Server（下称 LS）的可配置模型服务端点指向本机 proxy。
3. proxy 读取平铺模型配置，生成原生目录可识别的模型 ID 和枚举 ID。
4. 为指定自定义模型补充 Orchestrator／Executor 角色白名单。
5. 收到生成请求后，将模型 ID 反查为保存的模型配置，调用第三方协议转换和传输。

有三个核心限制：

- **思考档位仍是固定模型属性**。现有 Effort variants 是复制多个保存条目，并非 Neon 那种同一个模型下的档位菜单。
- **原生列表存在无需重启的延迟刷新，触发链路尚待定位**。用户确认原版添加模型后，等待一段时间，原生选择列表会变化。当前已读源码能确认自有 UI 重绘、局部缓存失效及尝试点击宿主 Refresh 按钮；尚未完整追踪 LS 轮询、缓存更新和客户端通知。后续应定位并复用现有自动刷新链路，明确延迟并补齐保存后的主动刷新。
- **目录、角色、路由和前端补充层各自读取或加工数据**。某一层成功，不能保证其他层一致；远程控制最终需要本机 LS 输出一致的数据。

建议后续围绕统一的、带版本的 provider／model 快照重构，UI、原生目录、角色名单、effort 和生成路由都从同一份已验证快照派生。单纯改 UI 或给配置增加 `reasoningEfforts` 字段，无法完成你的目标。

## 2. 模块地图：谁负责什么

| 层 | 主要实现 | 当前职责 |
| --- | --- | --- |
| 构建与事务部署 | [deploy.mjs](../scripts/deploy.mjs#L20)、[runtime-patch.mjs](../scripts/runtime-patch.mjs#L89) | 编译模块打包到 `dist/modelPatch/`，保留原始应用备份，安装经过识别的入口 |
| Electron 集成 | [desktop.ts](../src/desktop.ts#L8)、[customIpc.ts](../src/customIpc.ts#L8) | 注册管理 IPC、当前 LS 端口解析器、限定于本机会话的请求拦截 |
| 当前设置 UI | [customPreload.ts](../src/customPreload.ts#L108) | 在 Models 设置页追加管理区；模型编辑、导入、重定向等主要通过自建 modal 完成 |
| 管理动作 | [modelActions.ts](../src/modelActions.ts#L10)、[modelManagement.ts](../src/modelManagement.ts#L608) | 保存模型、发现目录、生成测试、effort 复制、账号和 gateway 操作 |
| 模型存储与校验 | [modelStore.ts](../src/modelStore.ts#L31)、[schemaValidator.ts](../src/schemaValidator.ts#L86)、[cryptoStore.ts](../src/cryptoStore.ts#L21) | JSON 规范化、加密、脱敏、原子保存、导入／导出 |
| 原生身份与目录 | [modelIdentity.ts](../src/modelIdentity.ts#L85)、[modelCatalog.ts](../src/proxy/modelCatalog.ts#L8)、[proxy.ts](../src/proxy.ts#L282) | 分配原生枚举，构建目录和排序分组，扩展角色名单 |
| 请求路由 | [proxy.ts](../src/proxy.ts#L1375)、[nativeModelRedirects.ts](../src/nativeModelRedirects.ts#L1) | 匹配自定义模型、子代理覆盖、精确重定向、原生透传 |
| 协议与可靠性 | [customRequest.ts](../src/proxy/customRequest.ts#L204)、[registry.ts](../src/proxy/registry.ts#L17)、[requestOptions.ts](../src/proxy/requestOptions.ts#L235) | 翻译、第三方认证、流响应、重试、fallback、取消和时间预算 |
| 独立管理服务 | [standaloneService.ts](../src/standaloneService.ts#L77) | 为 IDE 等场景提供本机模型管理 HTTP 接口；它不是可选 gateway 产品 |
| 可选 gateway | [gateway 包](../gateway/package.json#L1)、[gateway 启动器](../scripts/gateway.mjs#L7) | 独立 Node 服务、独立配置与数据库、Web dashboard、自己的路由和协议适配器 |

## 3. 补丁启动链路

```mermaid
flowchart TD
    A[官方 Electron 主进程] --> B[追加 desktop.install]
    B --> C[注册管理 IPC 与本机会话拦截]
    A --> D[本机 LS 启动包装]
    D --> E[本机 proxy]
    E --> F[Google 目录与实验响应合并]
    E --> G[自定义模型生成翻译与传输]
    E --> H[未匹配请求按原逻辑转发]
    A --> I[官方 preload 后追加自定义 preload]
    I --> J[Custom Models 设置区及兼容补充层]
```

### 3.1 官方运行时的三个集成位置

- 主进程：在官方 `app.whenReady()` 启动语句之前装入 `desktop.install()`，同时传入官方 LS 端口 getter。见 [主进程补丁](../scripts/runtime-patch.mjs#L89)。
- LS 启动：仅本机路径把 `--api_server_url`、`--cloud_code_endpoint` 和 `--inference_api_server_url` 指向本机 proxy。共享启动参数的结构先静态检查，避免误改不支持的版本；WSL 路径明确保留官方端点。见 [LS 补丁](../scripts/runtime-patch.mjs#L297)。
- preload：在官方 preload 后追加自定义管理 UI 与上下文估算脚本，保留原有 bridge。见 [preload 补丁](../scripts/runtime-patch.mjs#L414)。

不能将“安装目录里存在某个模块”当作它已经在所有本机／WSL／SSH／远程控制路径执行的证据。

### 3.2 Electron 的限定拦截

[desktop.ts](../src/desktop.ts#L16) 只对 `defaultSession` 中当前本机 LS 的 loopback HTTP(S) URL 操作：

- `SetCloudCodeURL`：取消请求，避免页面通过这条路径改回模型端点。
- `GetAvailableModels`：重定向到本机 proxy 的专用转发入口。
- 生成等其他请求：不在这一层重定向，依赖 LS 的模型端点配置。

外部浏览器不会执行这个 Electron `webRequest` listener；但是**这不能推出远程模型目录一定不含自定义模型**。目录也能已经进入本机 LS 的缓存，并由本机 LS 原生接口对外返回，详见第 8 节。

## 4. 当前存储与模型身份

### 4.1 现有配置是平铺模型，不是持久化的 provider 树

实际保存结构如下：

```json
{
  "models": [
    {
      "name": "models/openai/DeepSeek-V4.1-Flash",
      "displayName": "DeepSeek-V4.1-Flash",
      "provider": "openai",
      "apiFormat": "openai",
      "apiUrl": "https://gateway.example/v1",
      "externalModelName": "DeepSeek-V4.1-Flash",
      "reasoningEffort": "max",
      "nativeRoles": ["orchestrator", "executor"]
    }
  ]
}
```

这是结构示例，省略认证信息。连接配置通常重复存在每个模型对象中。导入器虽然接受 `providers[]` 分组，但导入后会将默认值展开成平铺记录；不代表已经存在可持续编辑的 provider 实体。见 [规范化逻辑](../src/modelStore.ts#L31)。

| 数据 | 当前存放位置／意义 |
| --- | --- |
| 模型及加密凭据 | `~/.gemini/antigravity/custom_models.json` |
| 原生模型身份注册表 | `~/.gemini/antigravity/custom_model_identities.json` |
| 原生生成精确重定向 | `~/.gemini/antigravity/native_model_redirects.json` |
| 本地加密后备密钥 | `~/.gemini/antigravity/.model-credentials-key`，仅后备模式使用 |
| 独立 gateway 数据 | `~/.gemini/antigravity/gateway/`，不属于 Desktop 模型存储 |

API key、headers、Google 账号秘密经过主进程加密；管理 DTO 脱敏，导出剥离秘密。新格式不能通过从 UI 收到的脱敏字符串重建完整配置而覆盖真实凭据。见 [存储与凭据处理](../src/modelStore.ts#L104)。

### 4.2 必须分清五个字段

| 字段 | 示例 | 用途 |
| --- | --- | --- |
| 保存的 `name` | `models/openai/DeepSeek-V4.1-Flash` | 本地持久身份；fallback 和 redirect 引用它 |
| `externalModelName` | `DeepSeek-V4.1-Flash` | 最终发给第三方的模型 ID |
| `displayName` | `DeepSeek-V4.1-Flash` | 用户看见的显示名，不适合作为路由键 |
| `catalogId` | `custom-deepseek-v4-1-flash` | 原生目录 map 和排序分组中的 key，以及角色名单引用 |
| `placeholderId`／数值 | `MODEL_PLACEHOLDER_M254`／`1254` | 官方 protobuf 模型枚举可承载的身份 |

示例枚举来自此前实机分配，只用于解释，不能写死到新实现。

[目录别名算法](../src/proxy/modelCatalog.ts#L8) 在上游模型名唯一时优先使用可读 slug；冲突时改用包含保存名哈希的别名。[身份分配器](../src/modelIdentity.ts#L133) 按保存名持久分配枚举；当前支持池依据 IDE 2.5.5 的 `M0..M650`，不能无条件认为未来官方版本的可用枚举池不变。

删除模型会保留其旧 assignment，避免旧会话缓存选中新模型；上游目录开始占用原枚举时，分配器会让出该枚举。改 provider／model 存储结构时需要迁移引用和旧身份，不能直接删注册表重新编号。

### 4.3 读取并非完全无副作用

[loadCustomModels](../src/proxy.ts#L369) 不只是 JSON read：

- 文件缺失时会创建三个示例模型。
- 发现明文或历史加密形式时会尝试迁移写回，并清理旧明文备份。
- 解密失败的模型在当前加载结果中被禁用，校验失败的模型跳过。
- 文件整体解析失败会返回空模型列表。

[身份分配](../src/modelIdentity.ts#L90) 也会创建锁，必要时写注册表。管理列表、模型目录和角色生成并不是全部纯读操作。

**重构含义：**应把初始化／迁移与普通读取分离；配置损坏需要显示明确诊断。不能让一次读取失败悄悄生成空目录，再触发原生默认模型回退。

## 5. 怎样向原生模型列表和 Orchestrator 增加模型

### 5.1 Cloud Code JSON 目录：让 LS 真正认识模型

LS 请求 `/v1internal:fetchAvailableModels` → proxy 按账号端点转发 → 合并自定义目录 → 返回 LS。主要实现为 [目录入口](../src/proxy.ts#L1468)、[目录转发](../src/proxy.ts#L578) 和 [目录构建](../src/proxy.ts#L282)。

每个条目包含：

- 目录 key／模型 ID：`catalogId`。
- 原生枚举：`model: placeholderId`。
- 唯一显示名、输入／输出限制、媒体能力。
- 必要时附带 checkpoint 的 `modelExperiments`。
- 将模型 ID 加入 `agentModelSorts`，避免目录有模型、picker 分组却没有入口。

只为得到可用 placeholder 的启用模型生成这条原生目录路径。上游目录失败时，目前会返回保存模型构成的目录作为后备。见 [合并与分组](../src/proxy/modelCatalog.ts#L169)。

### 5.2 GetAvailableModels protobuf 补充路径

Electron 将当前 LS 的 `GetAvailableModels` 请求重定向到 proxy。proxy 回连同一个 LS，并在识别出的 gRPC-web protobuf frame 中追加模型条目。回连地址被限制为当前 LS、特定路径和 loopback。见 [protobuf 补充](../src/proxy.ts#L1259) 与 [回连校验](../src/proxy/loopbackSecurity.ts#L34)。

这是与 JSON catalog 并存的兼容路径。重构时应先明确哪些宿主版本仍依赖它，再决定保留或收敛，不能仅因新 UI 不再 modal 就一并移除。

### 5.3 preload 的 JSON 补缺层

[preload 网络补充层](../src/customPreload.ts#L2628) 通过管理 IPC 获取权威 `nativeCatalogId` 和 `nativeModelId`，对安全的普通 JSON 模型响应补缺，不覆盖 proxy 已有的条目；它明确跳过内部 `LanguageServerService` 的协议响应。

该补充层存在 30 秒缓存，并不管理官方 React store。它也不是远程控制的目录上报实现。

### 5.4 Orchestrator／Executor 是另一道门

模型出现在普通列表后，还必须进入角色白名单：

```text
保存模型的 nativeRoles
    ↓ loadCustomModels（有效且启用）
    ↓ modelIdentities（有 placeholder 与 catalogId）
optedInOrchestratorRoleIds
    ↓
/v1internal:listExperiments 响应
    ↓ mergeOrchestratorModelRoles
orchestrator-model-roles = { orchestrators: [...], executors: [...] }
    ↓
LS 最终角色配置 + 原生模型目录
    ↓
原生候选模型与发送时校验
```

实现见 [角色 ID 收集](../src/proxy.ts#L647)、[实验响应处理](../src/proxy.ts#L676)、[名单合并](../src/proxy/modelCatalog.ts#L92)。

当前合并只在上游已有、结构正确且可解析的字符串 flag 中追加 ID，不创建任意缺失／损坏 flag；未选择角色的模型不进入名单。

**`nativeRoles` 仅赋予候选资格，不会选中模型、不会改默认模型、不会自动替换所有原生 Executor。** 角色选择、普通会话选择和生成重定向必须分别理解。

关键限制：这段逻辑只处理 Cloud Code 的 `listExperiments`。账号的实验配置可以转向 AICode，或最终由 LS 输出另一份缓存；目前没有覆盖所有最终实验数据源的一致性机制。已有[角色测试](../src/__tests__/orchestrator-roles.test.ts#L345)证明入口合并行为，不等于最终 UI 一定获得名单。

> **2026-12-03 更新：** 上述缺口已在本机修复。代理在确实新增自定义角色时把 `use-aicode-mendel` 置为 `false`，将 Mendel 来源固定回可改写的 Cloud Code；本机与 Remote Control 的 Orchestrator 菜单均已实机确认显示自定义模型。见[远程角色同步调查](remote-role-sync-investigation.zh.md)。

## 6. 当前 proxy 路由怎样工作

### 6.1 两个主要生成入口

| 入口 | 从哪里获取模型选择 |
| --- | --- |
| Cloud Code `/v1internal:generateContent` 与 `streamGenerateContent` | 顶层 `model`、`modelId`／`model_id`；实际内容可在 `request` 中 |
| 标准 Gemini `/v1[beta]/models/<id>:generateContent` 与 `streamGenerateContent` | URL 中解码后的模型 ID |

见 [Cloud Code 生成分支](../src/proxy.ts#L1628) 与 [标准生成分支](../src/proxy.ts#L1704)。

### 6.2 实际优先级

```text
解析请求及保存模型
    ↓
子代理桥识别显式／已绑定的自定义模型选择
    ├─ 有选择 → 使用该自定义模型
    ↓ 无覆盖
请求 selector 匹配已保存模型 name／catalog alias／placeholder／数值枚举
    ├─ 命中 → 使用该自定义模型
    ↓ 未命中
读取 native_model_redirects.json，按 sourceModel 精确匹配
    ├─ 命中且目标有效 → 使用目标保存模型
    ├─ 命中但目标失效 → 503
    ├─ 文件损坏 → 未匹配自定义模型的该类生成请求 503
    ↓ 没有规则
保留原生 Google 转发
```

模型匹配见 [matchCustomModel](../src/proxy.ts#L224)，重定向见 [matchNativeGenerationRedirect](../src/proxy.ts#L256)。重定向不会递归调用另一个原生规则，只会解析到保存模型；移除或禁用规则会恢复旧路径。显式 Kimi 等自定义模型选择优先，不能被普通兜底规则抢走。

[子代理桥](../src/proxy/subagentRouting.ts#L292) 针对 `invoke_subagent` 及其路由标记工作。`inherit` 与显式原生档位的行为不同，不能把所有 Orchestrator／Executor 工作都等同于普通子代理。

### 6.3 目标配置与第三方传输

路由到自定义模型后进入 [runCustomModelRequest](../src/proxy/customRequest.ts#L204)：

1. 使用目标模型的 endpoint、认证、上游模型 ID 和 request options。
2. 保留并翻译系统指令、历史、工具、图片及工具返回。
3. 根据格式生成请求，解析 JSON 或 SSE，再转回原生 Gemini／Cloud Code 格式。
4. 在同一处处理取消、超时、重试、断路器和显式配置的 fallback。
5. 已开始输出后不再切换模型，避免重复生成。

第三方错误不会无条件自动转成原生 Hydrogen。自定义 fallback 只使用显式配置的保存模型链；原生 Google 账号池 failover 是另一条机制。见 [fallback 链](../src/proxy/customRequest.ts#L191) 和 [请求执行](../src/proxy/customRequest.ts#L269)。

**后续设计更新：用户已决定移除跨模型 fallback／备用链。** 本节保留的是调研时的现有源码行为；重构将删除相关配置、界面和执行逻辑，同一模型重试耗尽后直接报错。内部请求按 `default`／`origin`／指定目标映射的规则保持不变，它在请求执行前选择目标，不是调用失败后的备用模型机制。

当前一次请求还可能在路由与执行之间再次读取模型配置，不是从头到尾固定同一个版本快照。后续应借鉴 DSH 的请求级不可变快照。

### 6.4 协议支持的真实边界

| 协议 | 当前 Desktop proxy |
| --- | --- |
| OpenAI Chat Completions | 有请求、响应及流式转换 |
| OpenAI Responses | **没有独立完整适配**；把地址改为 `/responses` 或设置 `rawUrl` 不会改变 Chat 请求体／响应解码器 |
| Anthropic Messages | 有独立转换 |
| Gemini API | 有独立转换 |

[registry](../src/proxy/registry.ts#L17) 只分派 `openai`、`anthropic`、`google`；其[默认 URL 生成](../src/proxy/registry.ts#L98)为 Chat 或 Messages，OpenAI 转换器处理 `messages`／`choices`。独立 gateway 中已有其他协议代码，并不能证明 Desktop 支持 Responses。

### 6.5 为什么精确 redirect 总可能遗漏

目前只对**已经进入本机 proxy、并且落入已识别生成入口**的完整模型 ID 应用规则。新的 `tiered` ID、新 effort 后缀、新模型族或绕过端点的请求，不会自动继承旧规则。目录／认证／额度／实验请求不属于生成重定向。

后续应重新设计明确、可见的“未匹配生成请求策略”，而不是无限增加模型名字；同时仍需确认所有原生生成流量是否经过可控边界，不能宣称一条 default 可以捕获完全绕过 proxy 的请求。

## 7. Reasoning effort：当前与目标不是同一种配置

### 7.1 当前固定值

每个保存模型只配置一个 `reasoningEffort`。对常规 OpenAI 格式请求，它被写成 `reasoning_effort`；Anthropic／Gemini 的思考设置主要由 `thinkingBudget` 转换。见 [applyRequestOptions](../src/proxy/requestOptions.ts#L235)。

单个模型支持的档位集合、用户本次选中的档位、最终 API 参数值，在当前结构中没有独立完整表达。

### 7.2 当前 Effort variants

[createEffortVariants](../src/modelManagement.ts#L613) 生成 `low`、`medium`、`high` 三条保存记录，每条有自己的 `name`、显示名和原生身份，上游模型 ID 相同。非 OpenAI 变体额外设置 token 思考预算。

因此，当前是“多个模型记录之间切换”，不是“同一个模型内部选择 low／high／max”。因为别名还可能带哈希，不能仅凭记录名带 `-high` 就认为官方会把它归为一个原生模型族。

### 7.3 后续必须打通的四件事

1. **能力声明**：每个模型声明支持哪些 effort，以及各档 API wire value。
2. **原生列表呈现**：提供官方 picker 能识别的 family／effort 信息，同一模型下展示档位。
3. **选择与持久化**：保存选择的是哪个 provider、model、effort；切换会话、角色和远程界面后仍能还原。
4. **请求路由**：从原生请求或稳定别名还原 effort，再按协议映射。不能继续用配置固定值覆盖用户选择。

原生枚举／目录可能需要为档位生成内部兼容条目，但它们不应成为用户必须维护的重复模型配置。具体采用原生 capability 字段，还是生成内部 effort catalog 条目并让官方 family 分组，需先在 2.37.0 验证实际契约；本文不把这一步当作现成功能。

`compactionReasoningEffort` 是摘要请求专用的覆盖项，和常规 effort 菜单分开。迁移时不能把原来设置的 `max` 擅自解释为模型支持全部档位。

## 8. 本机目录、远程控制与角色回退

### 8.1 正确的数据方向

你使用的是本机向远程提供本机模型信息的 Remote Control 场景，不应与 Desktop 通过 SSH 启动另一台主机的 LS 混为一谈。

此前对 2.37.0 原生实现的只读追踪发现：远程请求经 `executeProxyRequest` 交给本机处理，再由 response framer／transport 通道回传。注册信息主要是实例名称、版本和通道能力，不能把注册 metadata 当作完整模型目录。

### 8.2 沿用此前观测，未在本阶段复测

2026-12-01 晚间的只读排查中：

- 本地模型文件保留 summary、DS Flash、Kimi。
- 直接调用本机 LS 的 `GetAvailableModels`、`GetCascadeModelConfigData`、`GetUserStatus`，均能返回三个模型。
- LS 的 `GetMendelFlags` 最终角色字符串只有官方模型，没有 DS Flash 和 Kimi。
- 用当时官方 UI 的角色校验函数做隔离复现，缺少角色资格的两项被解析为 `UNSPECIFIED`。

这证明当时存在“目录有模型、角色名单不一致”的现象，可解释角色显示／使用默认值；**没有证明远程端自动删除本地模型，也没有证明默认值已经写回偏好存储**。普通 picker 中 summary／Kimi 曾暂时消失的具体触发点仍未完成归因。

### 8.3 重构要解决什么

目录、排序、角色名单与有效默认选择需要在本机 LS 的最终输出层保持一致，并服务于本机及远程路径。需要区分：

- 模型文件被写坏或删项；
- 身份分配／解密／校验暂时失败导致模型未发布；
- 目录发布完整，但角色或分组不完整；
- UI 暂时展示 fallback；
- 某个偏好写接口真正持久化了 fallback。

这些应有不同的诊断和测试。不能通过反复把 UI 设置写回目标值掩盖根因，也不能先认定远程数据流方向后再据此改路由。

## 9. “无需重启刷新”目前到了哪一层

| 变更 | 当前行为 | 是否等于原生列表即时刷新 |
| --- | --- | --- |
| 保存 API 地址、key、固定 effort 等 | 后续请求重新读取模型配置 | 否，后端路由生效与 picker 是两件事 |
| 保存精确 redirect | 后续未匹配生成读取重定向文件 | 否，但重定向本身可不重启生效 |
| 保存／添加模型 | 重绘管理器、失效 preload 缓存、尝试点击宿主刷新按钮；用户观察到原生列表随后自动更新 | 已有延迟刷新现象，完整触发链路与延迟待定位 |
| 修改角色资格或 checkpoint 实验 | 在相关目录／实验请求到达后重新构建 | 仍受 LS 与原生客户端缓存影响 |

最值得替换的实现是 [modelsChanged](../src/customPreload.ts#L763)：它通过查找文字为 `Refresh` 或 quota refresh 的按钮来触发宿主动作。**刷新额度不等于刷新模型目录**，按按钮文案查找也不是稳定 API。

后续建议用明确的提交／刷新结果区分：`配置已保存 → 目录版本已发布 → LS 已读取 → 原生列表已确认`。缺少某一步时保留配置并显示诊断，不把“保存成功”伪装成“宿主已更新”。刷新不得停止 LS、重开窗口或打断已在运行的生成。

## 10. 本机 DSH 哪些设计可参考

本次确认安装包版本为 `0.2.2-rc.5`，参考的是安装版源码，不是其他 checkout，也没有读取你的 DSH 个人凭据。**根据 2026-12-02 的需求更正，本项目改用与 DSH 相同的 YAML 格式，并尽量复用 provider／model 字段语义。** 是否连同 DSH 的外层 `id: llm-pi-ai → config → providers` 包装一并保持一致，将在需求访谈中确认；协议适配仍由本项目实现。

### 10.1 Provider 与模型目录

DSH 的自定义 API 声明以 provider route 为实体：

- provider：ID、显示名、base URL、API 协议、credential reference、models。
- model：`id`、`name`、`contextWindow`、`maxTokens`、`input`、`reasoningEfforts`，以及可选 `compat`。
- 新建 provider 要求明确 endpoint、协议及至少一个模型。
- provider ID 是稳定身份，显示名可以改；API key 在 UI 只写，保存在独立凭据服务。
- 发现目录只返回候选项，用户确认保存之前不持久化；保留端点未返回的已配置模型。

依据：[DSH 模型指南](<C:/Users/z1216/AppData/Local/Programs/DeepSeek Harness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/docs/user/guide/providers.zh.md#L27>)、[provider 类型](<C:/Users/z1216/AppData/Local/Programs/DeepSeek Harness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-llm-pi-ai/src/config.ts#L104>)、[model 类型](<C:/Users/z1216/AppData/Local/Programs/DeepSeek Harness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-llm-pi-ai/src/catalog.ts#L603>)、[新建卡片](<C:/Users/z1216/AppData/Local/Programs/DeepSeek Harness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-client-ui-settings-models/src/client/CustomProviderCard.tsx#L1>)。

### 10.2 你要求的四种自定义协议

| UI 名称 | DSH 配置标识 | 本项目后续需要做的事 |
| --- | --- | --- |
| OpenAI Chat Completions | `openai-completions` | 将现有 Chat 转换器纳入明确协议接口 |
| OpenAI Responses | `openai-responses` | 增加完整请求、非流响应、流事件、工具及 reasoning 往返适配 |
| Anthropic Messages | `anthropic-messages` | 迁移现有适配，保留工具和思考兼容行为 |
| Gemini API | `google-generative-ai` | 迁移现有适配，区分公共 API 与原生 Cloud Code 控制面 |

协议取名可以沿用 DSH，但不能只增加下拉框选项就声称协议完成。基础 URL 的拼接、鉴权和 effort 都要按协议测试。见 [DSH 四协议说明](<C:/Users/z1216/AppData/Local/Programs/DeepSeek Harness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/docs/user/guide/providers.zh.md#L27>)。

### 10.3 Effort 是映射，不是一个开关

```text
reasoningEfforts = { low: low, high: high, max: xhigh }
                         │                     │
                    菜单等级                  实际参数值
```

没有声明的等级不应出现在菜单中；采用 YAML 后，可以沿用 DSH 的 `off: null`（或空值）表达“该档位不发送 effort 参数”，其他声明等级必须提供非空参数值。此处的 `null` 与空字符串不同；是否真正关闭思考，还取决于协议及模型的 thinking 兼容配置。

协议限制也必须保留：DSH 的 Gemini UI 只允许 `minimal/low/medium/high`，并要求等级和值相同，不提供任意 `max` 或 Off；不能把所有协议的 effort 都原样发成顶层 `reasoning_effort`。

依据：[effort 类型与解析](<C:/Users/z1216/AppData/Local/Programs/DeepSeek Harness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-llm-pi-ai/src/catalog.ts#L720>)、[effort 编辑组件](<C:/Users/z1216/AppData/Local/Programs/DeepSeek Harness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-client-ui-settings-models/src/client/ModelReasoningEfforts.tsx#L91>)、[Gemini UI 规则](<C:/Users/z1216/AppData/Local/Programs/DeepSeek Harness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-client-ui-settings-models/src/client/protocol-rules.ts#L32>)。

### 10.4 不丢字段与请求快照

DSH 现有 provider 编辑使用最小路径变更，避免用部分 UI descriptor 重建整个设置树；写入带 revision，发现其他页面已经修改时拒绝覆盖。请求执行则捕获不可变配置快照：运行中的请求用旧快照完成，下一次请求取新快照。

依据：[最小路径更新](<C:/Users/z1216/AppData/Local/Programs/DeepSeek Harness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-client-ui-settings-models/src/client/ProviderEditor.tsx#L130>)、[新建 revision](<C:/Users/z1216/AppData/Local/Programs/DeepSeek Harness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-client-ui-settings-models/src/client/CustomProviderCard.tsx#L84>)、[请求快照](<C:/Users/z1216/AppData/Local/Programs/DeepSeek Harness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-llm-pi-ai/src/adapter.ts#L395>)。

这些是可借鉴的设计，不意味着把 DSH 的 Cordis、整套前端运行时或其所有内置 provider 搬进 Antigravity。

## 11. 按你目标整理的后续设计草案

**本节供审阅，尚未创建这些模块，也未修改运行配置。**

### 11.1 内嵌 UI

在 `Settings → Models & Usage → Custom Models` 内直接展示：

- provider 卡片列表，每张有编辑、删除与状态。
- 添加／编辑为设置页内联区域，不打开 modal。
- provider 字段：Provider ID、显示名、API 地址、四协议、只写 API key／凭据状态。
- 模型目录：获取目录、搜索选择、手动新增、修改／删除模型。
- 模型行：ID、显示名、上下文、最大输出、输入类型、可声明的 effort 映射。
- 保存／取消及刷新结果都在同一区域反馈；删除使用内联确认。

主题跟随 Antigravity 的浅／深色、字体、边框、间距、焦点和错误状态。采用同主题的自有组件，不预设能从官方压缩包直接 import 其私有 React 组件。现有 [preload 样式](../src/customPreload.ts#L253) 大量固定深色值，需要系统性替换。

### 11.2 建议的层次

```text
YAML + 独立凭据存储
    ↓ 解析／校验／原子提交／revision
ProviderRegistry 与不可变 ModelSnapshot
    ├─ 设置 UI 的脱敏 DTO
    ├─ NativeCatalog：模型、分组、effort family、身份注册
    ├─ NativeRoles：与目录同 revision 的角色名单
    ├─ RefreshCoordinator：发布、请求宿主刷新、核验结果
    └─ GenerationRouter：显式选择、精确覆盖、未匹配策略
            ↓
       四协议 Adapter + 统一取消／超时／重试／诊断
```

provider 管理和目录解析不应继续堆进单个 preload 或 proxy 大文件。原生 identity registry 可以继续作为内部 JSON 数据保留；“用户配置改为 YAML”不要求所有内部运行元数据也变为 YAML。

### 11.3 YAML 结构示例

以下是**拟议格式**，数值沿用你的目标示例，仅说明字段，不代表本次探测确认上游限制。示例选择 redirect 只是演示未匹配策略的表达，不是已替你设置新默认值。

```yaml
schemaVersion: 1
providers:
  custom-api:
    displayName: 自定义模型 API
    api: openai-responses
    baseURL: https://gateway.example/v1
    apiKeyEnv: CUSTOM_PROVIDER_API_KEY
    models:
      - id: DeepSeek-V4.1-Flash
        name: DeepSeek-V4.1-Flash
        contextWindow: 1000000
        maxTokens: 384000
        input: [text]
        reasoningEfforts:
          low: low
          high: high
          max: max
      - id: summary
        name: 工具批次摘要
        contextWindow: 128000
        maxTokens: 512
        input: [text]
      - id: kimi-k3.1-pro
        name: Kimi K3.1 Pro
        contextWindow: 1000000
        maxTokens: 128000
        input: [text, image]
        reasoningEfforts:
          low: low
          high: high
          max: max

# Antigravity 专有扩展草案，默认策略尚待访谈确认。
routing:
  unmatchedGeneration:
    mode: redirect # 或 block；原生透传应是明确选择的策略
    provider: custom-api
    model: DeepSeek-V4.1-Flash
    effort: low
  rules:
    - sourceModel: gemini-3.5-flash-lite
      provider: custom-api
      model: summary
      enabled: true
```

provider ID 和上游 model ID 分开存；内部引用应使用结构化 `{provider, model, effort}`，避免显示名和字符串路径拆分歧义。角色声明、摘要默认值等 Antigravity 专有字段另设扩展区域，保持核心模型字段与 DSH 接近。

凭据保留独立加密存储，并按 reference 解析；YAML 不写明文 key。配置 `apiKeyEnv` 与 UI 写入的凭据引用如何共存、谁优先，需要在 schema 中写清楚。DSH 的 YAML 凭据文件实现无需原样复制。

### 11.4 更完整的路由策略

建议顺序为：显式自定义子代理／会话选择 → 用户配置的精确原生覆盖 → 未匹配生成策略。已选中的第三方 Kimi 不应被兜底改成 DS；精确 Flash Lite → summary 可优先于默认未匹配 → DS。

未匹配策略提供 `block` 或用户选定的 provider／model；如果保留原生 Google 透传，必须在 UI 中明确说明并由配置显式表达。目标失效、未知 effort、坏配置和新生成协议应产生可诊断错误，不能静默丢回官方模型。

这解决“每个新模型 ID 都需要单独补规则”的默认策略问题，**仍不等于已覆盖绕过本机 proxy 的原生流量**。需要单独验证 AICode、Remote Control、本机 LS 及其他受支持执行路径。

### 11.5 热刷新需要先做兼容性验证

在开始完整 UI 重写前，先做小规模验证：

1. 明确 2.37.0 原生 effort family 的目录契约和发送时 selector。
2. 追踪已存在的延迟自动刷新：定位触发方、轮询／事件、LS 缓存失效和客户端列表更新，优先复用实际链路。
3. 确认同一 revision 的模型与角色能到达本机和远程。
4. 保存一次配置，新增／删去一个测试模型与 effort，验证无需重启即可反映到原生 picker。
5. 有任务运行时更新配置，确认任务继续用旧快照，新任务使用新快照。

用户已观察到不重启的延迟自动刷新；尚待查清的是它的触发条件，以及如何在保存后主动、安全地触发同一条链路。需记录接口或事件、版本识别、最大可接受延迟与失败反馈。不能用“重启 LS”或“关掉重开窗口”充当无需重启。

## 12. 移除独立 gateway 的边界

后续移除影响：

- [独立 gateway 目录](../gateway/package.json#L1)与[启动脚本](../scripts/gateway.mjs#L1)。
- [顶层 npm gateway 脚本](../package.json#L26)。
- [Remote gateway UI](../src/customPreload.ts#L2360)、[管理 actions](../src/modelActions.ts#L87)、[连接／导入逻辑](../src/modelManagement.ts#L878)。
- gateway 连接配置生命周期、Doctor 检查、[跨进程集成脚本](../scripts/integration-smoke.mjs#L1)、截图、说明文档、多语言 README 和相关测试。

应保留或明确迁移：

- Desktop proxy 和原生生成协议桥。
- 本机独立管理服务、IDE 接入中仍在使用的公共能力，除非后续另行缩小支持范围。
- 当前凭据、模型身份、重定向迁移信息。
- gateway 中有价值的 Responses 协议实现，可以评估复用后再删除；不是为了删除目录而把四协议目标降为三协议。

必须区分“本项目独立 gateway 产品”与“用户配置的第三方 API 网关地址”，以及 Antigravity 原生内部的 gateway 类型。后两者不因为删除前者就应禁止或按名字清除。

## 13. 建议实施顺序与验收

| 阶段 | 产出 | 验收重点 |
| --- | --- | --- |
| A：审阅与原生契约验证 | 当前文档、effort／刷新适配证据 | 原生 picker、发送 selector、本机／远程一致性；不先重写全部 UI |
| B：统一 provider／model 核心 | YAML schema、凭据引用、revision、快照 | 解析失败不毁配置，并发编辑不覆盖；旧请求不变 |
| C：四协议与 effort 路由 | 独立 adapter、等级解析、策略化 redirect | 工具／图片／reasoning／流响应；不支持的档位明确报错 |
| D：原生目录与热刷新 | family、角色、稳定身份、刷新协调 | 同一模型多档位、无重复、无静默默认回退、无需重启 |
| E：内嵌 provider UI | 同主题卡片与内联编辑器 | 增删改、fetch／手动目录、错误保留草稿、秘密不回显 |
| F：迁移与移除 gateway | 可回滚迁移、清理独立包与入口 | 模型引用、redirect、effort、凭据不丢；现存会话可定位原模型 |

补充验收场景：

- 两个 provider 提供相同模型 ID，仍能独立选择和设置 effort。
- 模型显示名相同、改显示名或重排，不改变底层路由身份。
- 旧模型固定 `max` 迁移为默认选择时，不捏造该模型支持的其他 effort。
- provider 删除、模型删除、目标禁用、未知 effort、配置损坏都不会意外转回 Google。
- 目录探测取消或失败不改变已保存列表；列表不返回的手工模型不被自动删除。
- 配置与 UI 均覆盖 text／image 与上下文／输出限制校验。
- 本机、Remote Control、Orchestrator、Executor、原生子代理和摘要任务分别验证。
- 测试期间通过本地模拟服务记录实际 provider、model、effort 与调用次数，主动区分生成与目录／额度读取。

现有可复用测试入口：[身份测试](../src/__tests__/model-identity.test.ts#L1)、[目录能力测试](../src/__tests__/proxy-model-capabilities.test.ts#L1)、[角色测试](../src/__tests__/orchestrator-roles.test.ts#L1)、[转发测试](../src/__tests__/proxy-forwarding.test.ts#L1)、[重定向存储测试](../src/__tests__/native-model-redirects.test.ts#L1)、[模型 UI 测试](../src/__tests__/custom-model-ui.test.ts#L1)、[部署测试](../src/__tests__/deployment.test.ts#L1)。本阶段只阅读这些测试，没有重新运行，历史通过数量不作为这次调研的新验收结果。

## 14. 本轮审阅的重点

以下方向已按你的要求记录：**多 provider、仅自定义 API、四协议、模型多 effort、YAML、同主题内嵌 UI、无需重启刷新、移除独立 gateway**。

后续编码前主要审阅：

1. 是否采用 provider／model 统一快照与原生适配分层，先验证 effort／刷新再全面重写。
2. 已确认保留原生 Google 模型并允许主动选择；后台和未识别生成请求的默认策略、如何识别显式选择，继续通过需求访谈明确。
3. 原生目录中的内部 effort 兼容条目可以存在，但设置文件只维护一个基础模型及档位映射。
4. YAML 只保存连接与模型元数据，秘密继续独立加密，身份注册表保留稳定映射。
5. 本轮是否继续保留 IDE 等非 Desktop 兼容能力；移除 gateway 不自动等于移除它们。
6. 不把此前 summary／Kimi 的短暂消失提前认定为同一个根因；新增最终输出一致性诊断和回归后再验证。

**本稿完成的是现状分析和可审阅的重构边界；不表示已开始移除 gateway、切换 YAML、重写 UI 或热更新运行中的 Antigravity。**

## 15. 需求访谈决策记录

本节记录用户已经选择的行为；优先于前文尚待确认的方案举例。访谈期间仅更新文档，不修改运行中的应用。

| 项目 | 已确认的决定 | 尚待细化 |
| --- | --- | --- |
| 配置格式 | 采用 YAML，provider／model 字段与 DSH 兼容，外层使用本项目自己的 `providers`、路由等结构，不要求 DSH 插件配置包装 | 导入／导出范围、未知字段保留和凭据优先级 |
| 原生目录刷新 | 用户已观察到添加模型后无需重启、延迟自动更新；保存 provider／模型后应主动复用原生刷新链路，尽快同步本机与远程并显示刷新状态，失败可重试，运行中的任务继续执行 | 定位已有触发链路、确认同步完成及延迟目标 |
| 原生 Google 模型 | 保留原生模型，允许用户主动选择调用 Google；用户确认 Orchestrator 主模型与执行模型分开配置，执行模型必选，不存在只选主模型而未指定执行模型的访谈假设 | 分别读取两项实际选择；其他内部辅助任务的来源识别方式需通过代码验证，不从主模型推断执行模型 |
| 未识别内部生成 | 既未命中第三方模型、也不是主动选择 Google 的请求，首次出现即自动登记原生模型 ID 到映射表，并使用全局默认目标处理 | 自动登记的并发、持久化失败和来源展示 |
| 全局默认目标 | 采用一层选择器，直接选择 `origin` 或具体 `provider／model／effort`；选择模型时同时选择它支持的思考档位，不继承原生请求的 effort。不为每个 provider 单独保存默认模型；初始值为 `origin`，表示不重定向。自动登记的规则保存为 `default` 动态引用；修改全局默认模型或 effort 后，已有 `default` 规则从下一次请求跟随，手动指定具体目标的规则不变 | 目标失效行为及无思考档位模型的表示 |
| 单条映射 | 行目标提供 `default`、`origin`、具体第三方模型／effort 三种，不设独立启用开关。删除映射表示重置，同一内部模型 ID 再次出现时重新自动登记为 `default`。若指定的第三方模型被删除，该行自动改为 `default`；若仅临时禁用，保留目标并报错，重新启用后恢复 | 映射来源展示、排序和编辑提交方式 |
| 全局目标失效 | 全局默认目标被删除、禁用等而不可用时，保留目标诊断，停止依赖它的请求并明确报错；不得自动转回 `origin` 或切换其他模型 | 删除／禁用时的 UI 提示、修复入口和配置原子更新 |
| provider 凭据 | 界面保存的加密 API key 优先；没有已保存密钥时读取 `apiKeyEnv`。删除已保存密钥后恢复环境变量认证 | 凭据验证提示、共享引用和导入时的处理 |
| provider 编辑提交 | 每张内嵌 provider 卡片独立维护草稿，保存时整体提交该卡片，取消时仅放弃该卡片未保存修改 | 切换其他 provider 卡片或设置页之前，在页面内提示保存、放弃或留在当前卡片，不自动保存或静默丢弃。并发修改按已确认的字段合并与冲突选择规则处理 |
| 映射提交 | 全局默认和单条映射选择后立即保存，影响后续请求；运行中的请求继续使用原目标。自动发现的模型行自动登记 | 自动保存失败时的界面反馈与状态恢复 |
| Remote Control 管理 | 远程也需要完整管理界面：增删改 provider、模型和映射，并可选择模型、effort、Orchestrator／Executor。该能力纳入本轮验收，不能仅依赖 Electron preload | 复用受认证本机通道、远程界面挂载和即时同步 |
| 并发编辑 | 本机与远程基于同一旧版本编辑时，不同字段的修改自动合并；同一字段两端均修改时，由用户选择保留哪一版，保留尚未解决的草稿 | 模型列表的按身份合并、删除与编辑冲突、密钥冲突的脱敏展示 |
| 获取模型目录 | 成功后在页面内搜索、勾选并更新 provider 草稿；已配置模型默认选中，端点未返回的手工模型保留，保存该 provider 卡片后才生效 | 已有模型元数据保护、探测失败和取消处理 |
| 宿主范围 | 本轮完整验收 Antigravity Desktop＋Remote Control；现有 IDE、WSL／SSH 等其他接入代码先保留，不要求本轮完成同等功能适配 | 共享后端变更的兼容边界和文档标注 |
| 新增模型的角色 | 默认只进入普通模型列表；必须在模型设置中明确勾选 Orchestrator／Executor，才进入对应角色选择列表 | 迁移时保留已有角色资格，新增记录不自动赋予角色 |
| 旧配置迁移 | 先展示 provider 分组、模型、角色、effort 和映射的迁移预览；用户确认后才写入 YAML，并备份旧配置 | 预览默认将地址、协议、密钥和共享请求头相同的旧模型归并为一个 provider，保留各模型独立设置；确认前可调整分组和名称。凭据仅用于本机判断连接是否相同，预览不显示秘密；无法无损转换项须明确列出 |
| 模型记录身份 | 每条模型记录具有独立、稳定的记录主键；上游 model-id 是可编辑属性，不作为记录主键。用户允许自增 ID 或 UUID，设计采用 UUID；内部原生身份、默认目标、映射和会话关联稳定记录，修改上游 ID 后保持记录关联；新建会话或主动更新／重新选择时采用新 ID，已有会话继续使用其镜像中的旧 ID，跨消息也不自动更新。同一 provider 下允许多条记录使用相同上游 ID，各记录可独立配置显示名、输出上限、角色等，并独立选择和引用 | YAML 保留 DSH 的 id 表达上游标识，并另设 recordId 保存记录 UUID；发现目录与重复记录之间的匹配以保留现有记录身份为前提 |
| Provider 记录身份 | Provider 同样使用独立、稳定的 UUID 记录主键；Provider ID 可修改，显示名称可修改。修改 Provider ID 时，所属模型、已保存密钥、会话和映射继续保持关联 | Provider ID 与显式 apiKeyEnv 分开处理，避免更名时意外改变认证来源；导入／导出中的身份处理待细化 |
| 手动编辑 YAML | 直接保存 YAML 后，校验通过即自动加载新配置，同步管理界面并主动刷新本机与远程目录；运行中的请求继续使用原快照，无须点击重新加载 | 缺少记录 UUID 时的处理和外部修改与界面草稿合并 |
| 无效配置更新 | 手动保存的 YAML 语法或结构／字段校验失败时，拒绝本次变更并沿用上一版有效配置；本机与远程明确显示错误及仍使用的配置版本，修复后自动加载。此规则不覆盖已确认的合法删除／禁用行为：合法提交删除模型后，单条映射改为 default，全局默认目标失效仍须报错 | 启动时没有任何有效配置则无法使用上一版，应明确报告配置不可用；诊断需区分文件不合法与路由目标不可用 |
| API 失败与移除 fallback（最新决定） | 后续重构完全移除跨模型 fallback／备用链，不提供全局、provider 或单条模型的备用链。第三方 API 调用失败时，按同一模型的重试设置处理；重试耗尽或错误不可重试则明确报错，不自动切换其他第三方或原生模型 | 本决定取代此前所有备用链归属、目标 effort 和会话镜像解析方式的选择。实施时移除相关 schema、管理界面、动作和运行时跨模型切换逻辑；旧配置中的 fallback 需在迁移预览中明确标为不再支持，用户确认迁移后移除生效字段，原始值保留于旧配置备份 |
| 模型默认思考档位 | 每条支持多个 effort 的模型记录可在模型设置中指定默认档位，普通模型选择器首次使用且没有历史选择时采用该值；后续优先保留用户的档位选择。重定向目标仍使用其独立指定的 effort | 未指定默认值的导入模型需要在导入预览中给出处理方案 |
| 删除档位后的路由引用 | 允许删除 effort；全局默认或单条映射若仍引用该模型被删除的档位，保留引用并标记失效，使用时明确报错，由用户选择替代档位，不自动改档。已有会话镜像中的档位不受影响 | 失效引用不应被当作整个 YAML 无效而回退到旧配置；需区分合法配置变更与调用目标不可用，按已确认的目标失效规则执行 |
| 会话思考档位 | 用户手动选择的 effort 只记在当前会话；新会话首次选择该模型记录时使用模型设置的默认档位，不跨会话沿用上一次选择。在旧会话中切换 effort 视为重新选择模型：同时读取设置中最新的 provider／model 配置，校验所选档位后整体替换该选择的会话镜像，后续调用使用新镜像；已发出的请求仍按原快照完成 | Orchestrator 与 Executor 的实际选择分别保存；本机与远程查看同一会话时需保持一致。新配置或所选档位不可用时明确报错，保留原镜像，不只更新一部分配置 |
| 会话配置快照（最新补充） | 会话开始运行后镜像当时使用的 provider／model；同一会话跨任务、跨用户消息继续使用该镜像，直到用户主动更新或重新选择，不随设置变化自动更新。设置中允许删除已使用的 effort，已有会话仍保留镜像内的档位，运行中的请求不中断。API 密钥为例外：每次新请求读取 provider 最新的有效密钥，不冻结旧密钥；仍遵循已保存密钥优先、无保存密钥时读取环境变量的规则 | 该决定取代此前仅在单次请求或单轮任务内固定配置的假设。密钥关联须使用稳定 provider 记录身份。镜像随会话持久保存，应用重启及本机／远程恢复同一会话后继续使用原镜像，只有主动更新或重选才刷新；密钥不写入镜像，按最新有效值解析。删除 provider 时清理其模型与凭据，旧会话后续调用要求重选，不能凭旧镜像继续绕过删除。内部重定向不采用会话固定镜像，按已确认规则读取最新配置；全局默认和单条映射中的失效 effort 引用按已确认规则保留并报错 |
| 删除 Provider | 删除整个 provider 时，一并删除其模型与已保存凭据；旧会话保留历史和镜像说明，后续调用明确提示 provider 已删除并要求重新选择，已发出的请求不打断。仅删除单条模型记录时，仍按原会话镜像规则处理 | 删除 provider 引起的模型引用变更沿用模型删除规则：单条映射恢复 default，全局默认目标失效报错；不设供旧会话继续调用的隐藏凭据保留区 |
| 内部重定向与会话镜像的边界 | 会话直接选择的模型使用长期镜像；内部辅助生成每次解析最新映射和目标配置，不把首次重定向目标固定在会话中。全局 default 从 DS Flash 改为 Kimi 后，旧会话后续的内部请求也跟随 Kimi；已运行的请求按启动时解析的目标完成 | 需通过实际请求来源识别直接模型调用与内部辅助生成，不能仅按原生模型 ID 推断用户选择；密钥均按最新有效值解析 |
| 删除模型后的旧会话（按会话镜像规则修订） | 设置中删除源模型记录不自动替换或更新已有会话镜像；已有镜像的会话继续保留其模型配置和档位。尚无镜像、或主动更新时源记录已不存在，则提示重新选择，不擅自改用全局默认。单条映射恢复 default 的规则不重写会话的直接选择 | 此行为按后续确认的会话级镜像规则取代此前“所有旧会话再次发送都必须重选”的约定；凭据和会话恢复边界仍需细化 |
| 禁用模型与旧会话 | 临时禁用模型记录后，已有会话镜像仍保留，但禁用期间暂停新的模型调用，提示重新选择或重新启用；重新启用后可继续使用原镜像，已发出的请求不打断 | 禁用状态作为每次新调用前检查的当前状态，不冻结于会话镜像；不因禁用而自动换模型。此规则与模型删除、provider 删除分别处理 |
| 高级设置界面 | 自定义请求头、额外请求参数、超时和同模型重试放在 provider／模型所属的折叠高级设置区域，默认收起；本机与 Remote Control 均可编辑 | 字段归属与覆盖规则保持清晰，秘密请求头仍须脱敏并独立保护 |
| 配置导入导出 | 支持完整 YAML 配置导入导出，也支持单独导出／交换 provider 及其模型；完整配置包含模型、角色和映射。导出默认不含已保存密钥，导入先展示预览，经用户确认后再提交 | 默认合并导入，按记录 UUID 匹配更新，保留导入文件未包含的现有记录；预览时可切换替换模式，必须先列出将删除的内容再确认。UUID 冲突、跨 provider 引用和凭据缺失需在预览中明确展示 |

## 仓库清理与保留面（2026-12-03）

前端补丁移除后，本仓库只承担「补丁＋代理＋配置」三件事，因此按运行时可达性做了一次删除：以部署清单（`scripts/deploy.mjs` 的 `REQUIRED_BUILD_FILES`）加上 CLI／IDE／MCP 入口为根，编译产物的 import 闭包为 62/86，其余 24 个模块删除。

- 删除：`src/main.ts`、`preload.ts`、`ipcHandlers.ts`、`utils.ts`、`tray.ts`、`menu.ts`、`updater.ts`、`storage.ts`、`loadingOverlay.ts`、`customScheme.ts`、`languageServer.ts`、`paths.ts`、`constants.ts`、`keybindings.ts`、`services/settingsService.ts`、`ideInstall/*`，以及托盘图标与 `dist` 对应产物。这些是 origin 自带的 Electron 外壳；仓库没有 electron 依赖，`package.json` 也移除了 `main` 字段，它们在本架构中不可达。
- 保留：`proxy`、`provider*`、`desktop/customIpc/customPreload`、`modelManagement/modelStore/modelActions/providers`（旧 JSON 模式与迁移来源）、`standaloneService/browserLauncher/modelDelegation`（CLI 与 MCP）、`workersAiSetup`、`diagnostics/generationProbe`、`scripts/ide.mjs` 与 `scripts/ide-mcp.mjs`（IDE 适配）。
- 兼容面未变：桌面端补丁、IDE 适配器、`proxy:start` CLI、`ide:mcp`、`workers-ai:setup`、`model:mcp` 全部仍由各自入口驱动；`doctor` 与 integration smoke 在删除后通过。
- CI 同步移除已不存在的 `gateway:*` 步骤。
