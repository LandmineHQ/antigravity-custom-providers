# 模型管理重构实施基线

本文件汇总需求访谈后的实施约定，优先于[架构审阅稿](desktop-model-architecture-review.zh.md)第 11–14 节的早期设计示例。现状分析仍以审阅稿第 1–10 节为参考；不得将本文件的目标功能当作已经部署的能力。

## 工作边界

- 完整目标宿主：Antigravity Desktop 与 Remote Control，两端均可完整管理 provider、模型与映射。
- 其他 IDE、WSL／SSH 入口保留，但本轮不要求具备相同新功能。
- 修改仓库并完成可运行构建与回归测试；本次不部署、不停止或重启 Antigravity，不迁移真实用户配置。
- 迁移真实配置之前必须展示预览，经用户确认后才备份、提交。
- 删除独立 gateway 产品与跨模型 fallback；同一模型的重试保留。

## 配置及身份

配置使用 YAML；provider／model 的字段名称和语义尽量兼容 DSH，外层属于本项目，不兼容其 Cordis 插件包装。

- provider：map key 是可编辑的 Provider ID，另有稳定 `recordId` UUID；字段包括 `displayName`、`baseURL`、`api`、`apiKeyEnv`、`models`。
- model：稳定 `recordId` UUID，`id` 是可编辑的上游模型名；另有 `name`、`contextWindow`、`maxTokens`、`input`、`reasoningEfforts`、`defaultReasoningEffort` 等。
- 同一 provider 允许多条记录使用同一个上游 `id`，各自独立配置、选择和引用。
- 原生身份、映射与会话绑定 UUID，不以显示名称或上游 ID 为主键。
- 四协议：`openai-completions`、`openai-responses`、`anthropic-messages`、`google-generative-ai`。
- 普通列表默认显示启用的新模型；Orchestrator／Executor 资格需要明确勾选。
- 密钥与秘密请求头独立保护，不写入配置导出或发送给 UI。已保存密钥优先，无保存密钥才使用最新 `apiKeyEnv` 对应环境值。
- 保存合法 YAML 后自动载入并触发刷新。无效变更保留上一版有效配置并显示诊断；合法删除／禁用造成的不可用引用，不因此回退整份配置。
- 跨模型 fallback 字段、UI 和运行时切换逻辑移除；旧字段在迁移预览中明确报告。

## 内部请求映射

保留用户明确选择的原生 Google 模型及其直接调用。不能仅凭一个原生 ID 推断该请求是用户选择还是后台任务。

内部请求首次出现且没有显式第三方选择、也不是用户主动选择 Google 时，将完整来源模型 ID 自动登记到映射表，目标为动态 `default`。

- 全局默认初始为 `origin`，可以选具体 provider／model／effort；只有一层全局选择，没有每个 provider 自己的默认模型。
- 单条目标：`default`、`origin`、具体模型 UUID＋effort；无 enabled 开关。
- `default` 动态跟随全局选择；全局和单条映射修改后立即保存，下一次内部请求生效。
- 映射删除表示重置，来源下次出现会重新登记。
- 单条目标模型删除时该行恢复 `default`；仅禁用时保留目标并报错。
- 全局目标删除或禁用时保留失效引用并报错，不自动回原生或选其他模型。
- 路由使用的 effort 删除时保留引用并报错，不自动改档。
- 运行中的请求使用执行开始时已解析的目标和配置，不能中途切换。

## 会话镜像

用户直接选择的模型在会话首次运行时创建配置镜像：

- 同一会话跨消息、跨任务、应用重启、本机与远程恢复后保持镜像，直到主动更新或重新选择。
- 镜像固定地址、协议、上游模型 ID、参数和能力；API 密钥每次新请求读取最新值，不冻结或明文保存在镜像。
- effort 选择只记当前会话；新会话用模型设置的默认档位。
- 会话切换 effort 视为重新选择，需验证并整体换成当前最新 provider／model 配置，失败时保留原镜像。
- 主模型与 Executor 分别保存。Orchestrator 的 Executor 是必选，不推断未指定执行模型。
- 删除单条源模型时已有镜像可继续使用；无镜像或主动更新时源模型已不存在则要求重选。
- 禁用源模型会暂停镜像的新调用，重新启用后可继续；不打断已发出的请求。
- 删除整个 provider 清理其模型与保存凭据，旧会话的后续调用要求重选。
- 内部辅助生成不使用会话长期镜像，每次根据最新映射与目标解析。

## 管理界面与同步

- 内嵌于 Settings → Models & Usage → Custom Models；同主题，不使用 modal 编辑。
- 每张 provider 卡片独立草稿、保存、取消；离开前内联提示保存／放弃／继续编辑。
- 模型目录探测后内联搜索和勾选，更新草稿；保留上游没返回的手工记录，保存卡片才提交。
- 高级区域折叠，提供请求头、额外参数、超时、同模型重试，不提供备用链。
- 本机和远程不同字段并发修改自动合并，同字段冲突保留草稿并让用户选择。
- 保存 provider／model 后主动触发原生目录刷新，同步列表与角色；显示状态、支持重试，不重启 LS。
- 用户已证实存在约束之外的延迟自动刷新，实施要定位并复用其触发路径。

## 迁移与交换

- 旧连接地址、有效协议、密钥、共享请求头相同的记录默认归为一个 provider，预览可调整。
- 保留旧原生身份、角色和记录引用。固定 max 只迁移已知 max，不捏造支持的其他档位。
- 完整配置和单个 provider 均可导入导出，默认不导出已保存秘密。
- 导入默认按 UUID 合并并保留未包含记录；预览可选择替换，明确列出删除内容。
- 不能无损转换的 OAuth 账号池、gateway 专有状态等明确报告，不静默丢失。

## 原生契约验证记录

以下是对安装版 2.37.0 的只读静态证据，仍需在集成后区分模拟回归和实机验收：

- picker family 读取 `cascadeModelConfigData.groupedModels[baseId]`；字段包括 `displayName`、`supportedThinkingLevels[{thinkingSuffix, thinkingDisplayName}]`、`defaultThinkingSuffix`。
- 实际档位选择映射到 `${baseId}-${thinkingSuffix}`，不是任意 `modelFamily` 字段。
- 普通分组支持声明的等级；已为安装版 2.37.0 的唯一角色后缀正则补入 off／minimal。七档变体共用去重后的 UUID family 角色 ID，Orchestrator／Executor 按显式 `nativeRoles` 独立发布。真实 `ZW` 过滤契约已回归；角色钩子订阅经目录／状态／store 确认后发布的不可变快照。未知／重复／变化的补丁锚点拒绝打包；实机即时更新仍未验收。
- 原生 `GetAvailableModelsRequest.force_refresh` 已存在；UI 的 Cloud Code 服务请求可以设置它。
- 用户状态有十分钟轮询；只刷新状态与强制刷新模型缓存不是同一个动作。
- 原生生成有 `requestType`、`userPromptId` 上下文，但 `requestType=agent` 本身不证明它来自用户直接选择。
- Remote Control 的现有请求转发链可读，完整管理 UI 的资源挂载和通道仍需完成适配验证。

## 阶段完成标准

1. 配置、凭据、身份、镜像、迁移的测试均只操作临时目录。
2. 四协议测试覆盖工具、图片、reasoning、usage、流与非流、取消及错误。
3. 模型、角色和 effort 的原生目录表示一致，源 ID 可逆路由至记录和档位。
4. 内部映射不能覆盖用户明确原生选择；不可识别的来源显式诊断，不伪装已可靠区分。
5. Desktop 和 Remote Control 的管理、同步、迁移预览等入口真实连接后端。
6. 删除独立 gateway 与跨模型 fallback 后，构建、相关回归和完整回归通过。
7. 仓库测试通过不等于实机验收；没有部署或重启时，明确列出尚未实机验证的项目。

## 仓库实施状态（2026-12-02）

已落地的仓库能力：

- YAML 1.2 解析、稳定 UUID 写回、原子保存与 revision/CAS、按 UUID 的字段合并、无效变更的 last-valid 状态；外部变更启动 watcher 并通知管理页。
- host-only 独立加密凭据、最新环境值解析；迁移与导入的冻结预览、明确确认、原始备份和可恢复事务。保留既有原生占位身份；缺少历史身份时给出警告，不猜测分配。
- 四协议执行与 reasoning wire 映射；Responses 工具／reasoning／usage／SSE 处理。同模型重试保留，独立 gateway 与跨模型 fallback 已移除；Google 精确原生模型的账号池切换保留。
- chat／Orchestrator／Executor 分别保存加密会话镜像；原生选择桥在主发送 RPC 之前等待主机持久化确认。代理只按确证的 `request.labels.cascade_id` 与选择别名关联，不使用 prompt、全局最近会话、父／root 或哈希 session ID 猜测角色。
- 同 selector 多角色先分别检查可用性，仅执行配置等价时使用确定的解析角色；配置不同时拒绝歧义。辅助请求始终使用最新内部映射，不读取长期镜像。
- Desktop 内嵌 provider 表单、探测、映射、迁移与交换；字段冲突提供内联本地／服务器选择，保留无冲突变更和秘密草稿；高级重试使用实际 `maxRetries` 字段。
- 本地 standalone 管理页通过 Bearer header 的受控 SSE 通知多个客户端；仅传 revision/status。真实本地 HTTP 与两个 JSDOM 页面测试覆盖外部有效／无效 YAML、dirty 草稿、认证、断开和停止清理。该页面不等于 Remote Control。
- 受控原生 bundle、私有 YAML 依赖及选择适配器纳入部署闭包；支持原生 force-refresh → 新用户状态 → 原生 store 更新，并同时确认新增 ID 存在、已知删除 ID 消失。刷新串行化，期间变更合并到最终一轮。
- 角色刷新经主进程第三参数传入去重后的公开 family 名单；真实 `J$b` 通过 `useSyncExternalStore` 订阅已确认快照，独立更新 Orchestrator／Executor 资格。取消勾选或删除可清除旧原生 flag 缓存中的本插件资格，保留官方及无关角色。重复数据复用快照；失败刷新不发布新资格。每个窗口单独保存删除确认基线，其他窗口成功不能清除失败窗口的待确认删除项。
- 原生 SIDE_QUESTION 初次发送和直接 `/help` 续问已接线并等待主机持久化确认。初次发送须由 StartCascade 响应证实实际 child ID、显式正整数 plan selector，且不能带 executionModel；响应缺失／不匹配或继承／多角色配置保持未解析。续问仅使用实际 child ID 和本次发送的显式 plan selector，不伪造 Start 响应。保留原生 RPC、内容、spec 与取消信号；该适配不证明普通 worker／battle／fork 的身份关联。

尚未完成或尚未验收：

- **Remote Control 同页管理未实现。** 只读复核确认：本机 `--web_bundle_path` 注入只用于 local native launches；官方入口按 `companionOrigin/r/{instanceId}` 打开远程页面，已有 MessagePort／WebRTC 分帧与取消契约，但未发现加载 addon 管理资源或注册 `storage:providers-*` 宿主动作的契约。继续实现需要两个明确接口：远程同页资源的加载／注入入口，以及该页面经既有认证通道调用管理动作的真实 handler 与 schema。本地 loopback 页面、Desktop IPC 和 MCP App 均不能作为这一要求的替代品。
- **普通未知子 cascade 的角色绑定仍未覆盖。** worker／executor／battle／fork 尚无确证的同代 child selector／effort／role 关联；不能证明角色的自定义模型请求在上游调用前明确拒绝，不能从父／root 镜像或 `subagent_type` 猜测。SIDE_QUESTION 两个已证实边界和普通主发送边界不能代表所有原生生成入口。
- 新增 SIDE_QUESTION 边界与「从 Orchestrator 菜单选自定义模型后实际完成一次生成」尚未经过实机验收。主动目录刷新、本机角色标记更新与 Remote Control 的 Orchestrator／Executor 名单同步已完成实机验证，见[原生刷新记录](native-model-refresh.zh.md)和[远程角色同步调查](remote-role-sync-investigation.zh.md)。
- 部署与实机验证已按用户授权执行（本机补丁、重启、保存后刷新、远程角色菜单）；仍未读取或迁移真实用户模型配置，也未修改远程源码。完整目标仍不能标为全部完成，剩余项为 Remote Control 同页管理、普通子 cascade 角色绑定与上述生成验收。

### 补充契约调查（2026-12-02）

- 仓库的 `runtime-patch.mjs` 仅向本地 language-server 启动参数加入 `--web_bundle_path`；WSL／远程启动保留厂商 bundle。`customPreload.ts` 经 Electron IPC 调用管理动作，这条链不构成外部 Remote Control 页面注入。
- 安装包的 `dist/remote/*` 是 SSH 远程窗口链。其 `ui-bootstrap`／`mintUiBootstrapToken` 不等同于伴随站点的同页资源或管理动作接口。
- language-server 的 `ConnectInstanceResponseV2` 包含 `instance_uuid`、`proxy_response`、`supports_payload_text`、`proxy_request`；`ProxyRequestV2` 包含 `request_id`、`rpc_path`、`headers`、`payload`、`payload_text`、`is_final`。这些字段证实 RPC 代理传输封装，但没有给出 addon 动作注册或资源加载契约，不能据此自行扩展远程路径。
- battle 前端可证明同一分支列表生成有序的 `models`／`requests`，child ID 列表单独提交；离线指令也确认服务端经过 `battleArms`、`resolveServerModels` 和 Cortex `StartBattleMode`。但实际构造 `StartCascadeRequest` 的字段流尚未恢复，child ID 与 `cascade_id`、分支模型／配置／角色的同代绑定仍未成立。
- PE／Go PCLN 的独立读取定位到 `remotecontrol.(*routeAllowlistFilter).ServeHTTP`（VA `0x1430dd6e0`）、`cleanRoutePath`（`0x1430dd640`）、服务端 `(*Server).StartBattleMode`（`0x143a83780`，长度 `0x8e0`）和 `battleArms`（`0x143a84060`，长度 `0xaa0`）。符号和范围不是可达路径清单，也不证明 child ID／配置／角色的实际关联。
- 调查中一个子代理误用了三次 Ghidra `disassemble_bytes`，均为 `dry_run=false` 且返回成功；报告范围分别为 `0x1430dd6e0..0x1430dd8ff`（544 字节）、`0x1430dd740..0x1430dd88e`（335 字节）及 `0x1430dd7b7..0x1430dd88e`（216 字节），不符合本轮只读约束。返回范围不是全局受影响范围的审计。未调用保存、关闭、重新导入或全量分析；程序报告未保存状态，但并行读取不能构成操作前基线，无法安全归因或自动恢复。已停止全部 Ghidra 操作，未擅自回滚；由此取得的指令／反编译线索不计入只读验收。

### 公开扩展契约复核（2026-12-02）

- 官方 Remote Control 文档描述经同一 Google 账号登录网页、选择主机后控制会话；没有在该说明中定义 addon 设置组件的资源注入／动作注册协议。匿名访问伴随站点只取得登录入口，本次没有登录、访问真实实例或调用宿主 RPC。来源：`https://antigravity.google/docs/remote-control/`、`https://antigravity.google.com/`。
- 官方插件文档列出的组件为 skills、MCP servers、subagents、rules、lifecycle hooks。清单中的自由对象 `extensions` 没有在该文档中定义设置页组件的执行或挂载接口，不能据字段名自行发明 UI 注册方法。来源：`https://antigravity.google/docs/build-plugins/`。
- 官方 `PreInvocation` 字段表含 `conversationId`、`modelName`、`invocationNum` 等，但未给出执行角色、完整 effort／原生 selector 及其与本次 `cascade_id` 的关联保证；插件 command hook 的非零退出会记录错误后放行。因此，这些公开字段不足以替换当前要求持久化确认与角色确证的生成桥，不新增猜测性 hook 接线。来源：`https://antigravity.google/docs/hooks/`、`https://antigravity.google/docs/build-plugins/`。
- 公开文档可能与安装版 2.37.0 不同，不能替代该安装版的契约和实机验收；以上核查不证明厂商永远不支持扩展，只界定本次实际取得的证据。

### 当前仓库验证

以下为最近一次代码验证结果。本次契约调查的仓库修改仅涉及文档，没有重复运行完整构建与回归。

- TypeScript 全量构建通过，生成产物已同步。
- `node node_modules/vitest/vitest.mjs run --maxWorkers=2`：85 个测试文件，2357 项通过、0 失败、3 项跳过。跳过项为 Windows 下未运行的 symlink／路径别名部署测试；不计为通过。
- 全量测试包含安装版 2.37.0 原生 bundle 的内存变换／解析、两种补丁组合顺序、真实角色过滤契约、角色订阅／去重／退出／删除／失败保留、双窗口部分失败重试、SIDE_QUESTION 初始发送／help 续问和实际本地 HTTP 代理隔离回归。
- `node scripts/integration-smoke.mjs`：本地临时模型配置 → mock provider 的 JSON、SSE 与 health 路径通过，不调用真实账号。
- 本轮 9 个源／测试／补丁文件 ESLint：0 错误、19 个测试类型警告；没有把警告计为清零。`git -c core.safecrlf=false diff --check` 通过。
- 无限制并发的全量测试曾使耗时的打包／恢复／解压用例超时；以两个 worker 重跑完整测试后通过，没有跳过失败用例或提高其断言宽限来掩盖结果。
