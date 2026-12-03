# Remote 模型角色同步调查

调查对象：本机 Antigravity standalone 2.37.0，及通过 Chrome 已连接该本机设备的官方 Remote Control。日期：2026-12-03（America/New_York）。本轮远程页面和源码只读；未向远程页面注入补丁、角色值或脚本文件，未发起模型生成。

## 已复现的现象

- Remote 的普通模型目录含 7 个自定义变体，Kimi、DeepSeek 均存在且未禁用。
- Remote 的 Orchestrator 子菜单没有这两个模型。其 React 角色 Hook 实际读到的 orchestrators/executors 数组仅含官方模型，没有对应 custom UUID family。
- 本地 provider 表单中，Kimi、DeepSeek 的模型均已启用，Orchestrator 和 Executor 都已勾选；没有未保存草稿。summary 模型没有勾选角色。

## 两条数据链路

普通模型选择器读取 `userStatus.cascadeModelConfigData.clientModelConfigs`，因此本机发布的模型目录能够同步到远程普通列表。

Orchestrator/Executor 另外读取 `orchestrator-model-roles` 实验字符串：

`GetMendelFlags` → `experimentConfig.experiments` → `keyString` 匹配 → 字符串 `payload` → `Oj`/`Ll` → `J$b` → `ZW` 资格过滤。

未修改的官方 Remote 2.37.0 资源包含：

- `J$b`（main.js 字符偏移约 6354912）读取 `Oj("orchestrator-model-roles")`。
- `ZW`（约 6354257）按角色名单过滤，并去掉 `low|medium|high|xhigh|max` 后缀再匹配 family。
- `ena`/`fna`（约 1957459/1957830）拉取并更新 Mendel 状态，正常轮询间隔为五分钟。

本次 Kimi、DeepSeek 使用 high/low/max。目录变体带 effort 后缀、角色名单使用不带后缀的 UUID family 是这两个模型的正确契约；不是此次缺失的原因。官方远程后缀过滤没有 off/minimal，其他档位的完整兼容仍须另外验证。

本机经过补丁的 `J$b` 还能订阅本插件的角色快照，所以本机显示正常，并不能证明语言服务器最终输出的角色名单已包含自定义模型。官方 Remote iframe 没有此补丁。

## Cloud Code 合并成功，最终来源随后切换

在 `src/proxy.ts` 的 `forwardCloudCodeExperiments` 加入仅记录结构和数量的诊断，构建、部署并重启本地宿主后，真实响应得到：

```json
{"status":200,"encoding":"identity","rootKeys":["experimentIds","flags"],"flagsArray":true,"flagCount":707,"roleFlagKeys":["name","stringValue"],"changed":true,"orchestrators":2,"executors":2}
```

这证明当前 `flags[].name/stringValue` 解析与合并在本次 Cloud Code 响应中成功；不能再将问题归因于未识别响应格式或未勾选角色。

紧接着语言服务器日志记录：

```text
http_helpers.go:108] UseAICodeMendel routing switch changed: false -> true
```

同一次重启后，通过本机已有 agent service 调用 `getMendelFlags()`，最终返回 507 条 experiments。其 `orchestrator-model-roles` 字符串仍只有官方名单，与 Remote 实际读取的结果一致；没有本次合入的两个 custom family。

因此，本次缺失发生在实验配置供给链：现有代理改写 Cloud Code `listExperiments`，但本机随后启用 AICode Mendel，最终 `GetMendelFlags` 不再提供被修改的 Cloud Code 角色数据。普通目录与角色资格分属不同来源，本机额外的角色快照掩盖了这个缺口。

## 原始仓库与已有接口

对当前 Git HEAD 和起始备份作只读对比：原有 Cloud Code `listExperiments` 角色合并逻辑仍保留，YAML 模式改为从 `runtime.nativeCatalog().roles` 收集 UUID family；没有发现删除该旧入口。原配置文档也记录了 AICode-routed 账号的角色同步限制。上述代码对比不等于复现了用户历史版本、当时账号路由或实际运行结果，不能据此否认用户此前成功的体验。

本机厂商 `mendelFlagSync` 是从 LS 读取四个布尔开关并同步到本地 app storage。前端开发者 flag override 也只接受 boolean，不能用它写入角色字符串。没有用这些接口虚构角色覆盖 RPC。

## 修复实现

语言服务器没有暴露 Mendel 端点参数，厂商的 `mendelFlagSync` 与 `SetMendelFlagOverrides` 只接受布尔值，无法把角色字符串写入 LS；AICode 请求也不经过本地代理。因此唯一可由本机控制、且不修改远程源码或 LS 二进制的入口，是让 LS 继续使用代理可改写的 Cloud Code Mendel 源。

实现位于 [`src/proxy/modelCatalog.ts`](../src/proxy/modelCatalog.ts) 的 `mergeOrchestratorModelRoles`：

- 仅在确实向 `orchestrator-model-roles` 新增了自定义 family 时，才改写 `use-aicode-mendel`。
- 支持的原始形态为 `boolValue`、`bool_value` 布尔，以及取值为 `"true"`/`"false"` 的 `stringValue`/`string_value`；已经是 `false` 时视为已固定，不做多余改动。
- 该 flag 缺失或形态不可识别时不猜测：仍然合并角色，并返回 `routingPinned: false`，由代理记录警告。
- 保持原有数组顺序、其它 flag、请求路由与原始响应对象不可变；没有新增角色时完全不改写。
- `src/proxy.ts` 把过去的静默失败改为可见日志：成功时记录新增角色数和是否固定来源，失败时明确提示自定义模型不会进入原生角色菜单。

## 实机验证（2026-12-03）

部署后重启本地 Antigravity，实际结果：

```text
[Proxy] Orchestrator/Executor roles merged: +2 orchestrators, +2 executors; Cloud Code Mendel source pinned (use-aicode-mendel=false).
```

- 语言服务器日志不再出现 `UseAICodeMendel routing switch ... true`。
- `GetMendelFlags` 由 507 条恢复为 Cloud Code 的 707 条 experiments，角色字符串同时含 `custom-9d20a327…`（DeepSeek）与 `custom-73a58981…`（Kimi），orchestrators 与 executors 各 5 项。
- 重载官方 Remote Control 页面后，模型选择器显示 `Orchestrator Kimi K3.1 Pro Max`；展开 Orchestrator 子菜单，可见 `DeepSeek-V4.1-Flash Max` 与 `Kimi K3.1 Pro Max`，与官方模型并列。
- 远程页面与远程资源未做任何修改，LS 二进制未改动。

自动化验证：TypeScript 构建通过；`orchestrator-roles.test.ts` 14 项通过（新增 4 项覆盖布尔、snake_case、字符串、缺失与「未新增不固定」）；完整回归 85 个测试文件、2368 项通过、0 失败、3 项跳过；本地 mock provider smoke 通过。

## 剩余边界

- 该修复把启用自定义角色时的实验来源固定为 Cloud Code，因此不会同时使用 AICode 网关的实验配置；两者结构相同，本次 Cloud Code 返回的条目更多，但长期差异未经厂商确认。
- 只在 LS 下一次拉取实验配置后生效；LS 轮询间隔为五分钟，重启或重载页面会更快。
- 已确认菜单显示；**从该菜单选择自定义模型并实际完成一次生成**尚未实机验证。
- Remote Control 的同页管理界面（增删 provider、映射编辑）仍未实现；本修复只解决角色名单同步。
