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

## 当前状态与后续修复边界

本轮完成原因定位，尚未修复 Remote 的 Orchestrator/Executor 角色显示。已部署的产品行为改动只有不含凭据的响应结构诊断；没有强制关闭 `use-aicode-mendel` 或替换官方整套实验配置。

真正的本地修复需要让自定义角色合并进入最终的 AICode/Mendel 供给或 LS 角色响应链，保留原有官方 flag、账号路由及远程源码。不能只重试普通模型刷新、本机角色 overlay 或要求远程多等几轮。

不得将本次原因定位、Cloud Code 合并成功或本地列表正常，记作 Remote 角色同步实机验收通过。
