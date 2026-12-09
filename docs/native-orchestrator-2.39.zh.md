# Antigravity Desktop 2.39.0：Orchestrator 适配记录

本记录基于 Windows 独立桌面版 **2.39.0** 的静态检查。桌面入口来自 ASAR，实际原生前端来自语言服务器可执行文件中嵌入的 ZIP；检查只解析源码、AST 和存档，没有执行供应商 JavaScript。

## 新版 Default / Custom 行为

新版将 `gemini-pro-coordinator` 识别为支持服务端默认编排的特殊模型。`gemini-pro-orchestrator` 和以 `gemini-pro-orchestrator-` 开头的模型也属于特殊编排行，普通角色候选会排除这些名称。

- **Default**：planner 和 executor 的设置均为 `UNSPECIFIED`，隐藏两个角色选择器，由服务端决定编排。此时前端不会设置固定的 planner/executor override。
- **Custom**：明确选择 planner 与 executor；切换到 Custom 时，原生界面先写入两个角色的原生默认模型，然后允许用户改选。
- 只有存在未禁用的特殊编排行，并且两个角色都存在有效候选，前端才展示完整编排选项。`enable-orchestrator-model-selection` 等设置门控也必须允许显示；CLI 托管会话有自己的隐藏条件。

因此，配置模型的 `nativeRoles` 后，还需要在原生 **Orchestrator Settings → Custom** 中选择它。单纯发布角色不会开启服务端未提供的编排行或设置门控，也不会把 Default 的服务端自动选择替换成自定义模型。

## 目录、分组与角色资格

原生前端将语言服务器的 `ClientModelConfig` 转成模型选项，读取 `modelOrAlias`、`modelId`、`disabled` 等字段，并过滤已禁用的条目。现有静态证据不能证明给 Cloud Code 目录新增 `enabled` 字段会改变语言服务器的转换结果，因此本次没有添加该字段。

原生强度分组通过下式精确关联目录成员：

```text
modelId = groupKey + "-" + thinkingSuffix
```

旧投影将分组键写为 `custom-<UUID>`，而成员已经发布为可读的模型 ID，导致原生查不到成员。本次改用已发布的可读基础 ID 作为 `groupedModels` 键；稳定 UUID、分配器身份、旧 UUID selector 和会话引用继续用于精确路由。

角色来源仍是 Mendel 的 `orchestrator-model-roles` 字符串标志，其 JSON 合约仍只有两个字符串数组：

```json
{ "orchestrators": [], "executors": [] }
```

原生候选过滤器对完整 `modelId` 执行 `replace(/-(low|medium|high|xhigh|max)$/, '')`，再与对应数组比较。它不会根据 YAML 的 effort 键是否属于标准档位来决定归一化。因此，无 effort 但名称以 `-high` 结尾的模型，以及 `budget-high` 这样的自由 effort，都必须按完整 ID 计算角色资格。

本次投影还处理以下冲突：

- 所有配置模型（包括已禁用的记录）都参与归一化 ID 预留，冲突家族使用完整 UUID 保持唯一；禁用或重排不会把旧 selector 分配给另一条记录。
- 与原生目录的 ID、分组键或归一化角色 ID 冲突时，保留原生所有权并报告诊断。
- 特殊协调器保留名称会加上自定义前缀，包括自由 effort 拼接后形成保留名称的情况。
- 可读 ID 不得覆盖其他模型的旧 UUID selector；兼容角色别名也不得赋予其他记录额外资格。

旧 JSON 配置没有独立的家族 ID 消歧。若多条记录归一化到同一个角色 ID，只有其中每条都显式勾选该角色，插件才发布它；存在未勾选的成员时省略该角色 ID，避免扩大资格。需要分别设置角色的冲突记录可迁移到 YAML。

原生角色默认值由服务端数组顺序决定：先找到第一个有候选的家族，优先选 `high`，否则按原生档位顺序取最高项。YAML 的 `defaultReasoningEffort` 用于自定义强度分组；它不改写原生角色默认值的选择规则。

## 请求与安装边界

固定角色通过 `plannerConfig.planModel` 和 `plannerConfig.planExecuteConfig.executionModel` 进入原生编排配置。生成请求仍按自身发布的模型 selector 解析；执行器子请求不会借用父会话的模型。本次同时修正 Cloud Code 外层 `labels` 的读取，使它与嵌套 `request.labels` 使用同一优先级：内层存在时优先使用内层。

桌面补丁仍只有三个经过 AST 校验的入口：启动、语言服务器 endpoint 参数、preload 追加。没有修改压缩前端，也没有添加 `--web_bundle_path`。

## 验证范围

- 已安装 2.39.0 的只读部署预检通过，三个入口仍可识别。
- 已移除原安装的 addon；安装存档与同版本原始安装包的存档 SHA-256 相同：`5648860bfb7c4ed5fca02c94a1f5bc3b373efd906c9b91f11eeab5b605610677`。恢复过程保留用户配置和凭据。
- 自动回归覆盖可读分组成员、默认/自由 effort、重复模型、保留名称、归一化碰撞与角色隔离、旧 UUID 路由，以及 planner/executor 分别连接不同本地模拟服务时的流式和非流式请求。禁用 executor 后明确返回 503，不调用其他模型。
- 完整测试使用合成 ASAR 和本地模拟服务。尚未重新安装本次构建，也未进行真实账号的原生 GUI 编排或真实供应商生成验证；这些不应从静态检查或模拟请求中推断。
