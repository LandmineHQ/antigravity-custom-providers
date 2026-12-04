# 本地原生模型列表刷新解析

本记录针对安装版 Antigravity standalone 2.37.0，以及 2026-12-02 至 2026-12-03 的本地调查与验收。它区分源码实现、自动化回归、已部署代码和实机结果；Remote Control 本轮保持暂停。以下保留前次部署受阻记录，最新状态见末节。

> **2026-12-03 起的架构变化：前端补丁已移除。**
> 补丁面回到三处稳定的扩展点：`dist/main.js` 的 `app.whenReady()`、`dist/languageServer.js` 的 `startLanguageServer`、`dist/preload.js` 末尾追加。语言服务器内嵌的 Web UI 保持厂商原样，不再注入 `bjc`/`J$b`/`C$b` 或选择事件桥，也不再通过 `--web_bundle_path` 替换前端包。
> 因此本文中“前端刷新桥”“`__agyNativeModelBridge.refresh`”“选择中继”等章节描述的是**已删除**的实现，保留作为调查记录。当前行为：保存 provider 后只通知窗口配置已变更，模型在选择器下一次目录拉取时出现；角色在服务端写入 Mendel 标志（含每个变体的完整 id）后由原生过滤器匹配。

## 原生列表实际读取什么

原生 Redux 根状态中的 `userStatus.cascadeModelConfigData.clientModelConfigs` 提供模型选项；`groupedModels` 提供 family、显示名称和 effort 分组。模型配置写入磁盘、代理输出目录，以及前端 store 更新是不同步骤。仅保存 provider，不能证明当前窗口已经更新。

## 原生刷新调用链

1. `bjc()` 是原生用户状态刷新 Hook。它在 React 渲染期间取得 Redux store `a`、原生 agent service `b`、设置和认证失效处理函数，返回异步回调。
2. `td()` 在这一作用域中调用 React `useContext` 读取原生服务容器。它必须在渲染阶段调用；不允许从异步刷新事件中调用。
3. `core.cloudCodeService.getAvailableModels()` 内部调用 `LanguageServerService.GetAvailableModels`，请求中设置 `forceRefresh: true`。其 wrapper 检查响应是否存在并返回目录；单独调用它不会把最新模型直接写入 Redux。
4. 原生 `$ic(...)` 调用 `agentService.getUserStatus()`，解包响应的 `userStatus`。认证上下文仍匹配时，经 `owa(m, geminiModelsOnly)` 处理，再 dispatch `QD(...)` 更新根状态。原生逻辑会保留认证错误处理和 `keepStatus` 行为，不能将函数正常返回视为状态已更新。
5. 选择器订阅上述 Redux 模型配置并重新派生选项。`geminiModelsOnly` 启用时，原生 `owa` 还会过滤模型，因此确认逻辑必须检查实际 store，而不只是 RPC 响应。

对应实现：[刷新补丁](../scripts/native-frontend-patch.mjs)、[主进程桥](../src/customIpc.ts)、[服务刷新队列](../src/providerService.ts)。

## provider 保存后的插件链路

`storage:providers-save` 提交配置后，`ProviderService.changed()` 请求刷新；有效 YAML 的 watcher 也会合并并调度刷新。`ProviderService.refresh()` 串行执行，期间的新变更会触发最后一轮，避免较早结果覆盖较新状态。

主进程根据当前 runtime catalog 计算所有期望的 catalog ID、已发布但本轮删除的 ID，以及去重后的 Orchestrator／Executor family 名单，将它们传给实际本机 Hub 页面的 `__agyNativeModelBridge.refresh(expected, removed, roles)`。

该桥按顺序强制拉取目录、执行原生用户状态同步，并分别检查新响应和实际 Redux 状态：全部期望 ID 存在，已知删除 ID 不再存在，认证上下文未改变。通过后才发布角色资格快照并返回 `confirmed: true`。主进程仅在具体内容视图确认后推进它的删除基线。

`state: failed` 原先只有一个笼统提示：任何异常都会转成 `Native model refresh was not confirmed; retry.`。配置保存成功与刷新确认失败可以同时发生；模型也可能经启动或原生周期更新进入列表。

## 本轮确认的两个故障

### 异步函数错误调用 React Hook

旧桥在 `async refresh()` 中执行 `td()?.core`。实际宿主直接复现 React minified error `#321`，在拉取目录前就中断。

修复将 `const __agyCore = td()?.core` 放在 `bjc()` 的渲染阶段，异步刷新仅使用该闭包引用。回归 fixture 明确禁止渲染期之外调用该 Hook，防止用无条件成功的 stub 掩盖问题。

### 主进程未找到真正的模型页面

安装版主界面可以运行在 `BaseWindow` 承载的 `WebContentsView` 中。只枚举 `BrowserWindow.getAllWindows()` 无法代表真正的本地 Hub 内容；辅助窗口也不能确认模型刷新。

修复通过厂商已有的 `getLocalHubWindows()` 和 `getHubWebContents(win)` 动态解析目标，将刷新与配置通知发送给本机 Hub 内容视图。旧窗口布局缺少这些函数时保留既有 BrowserWindow 路径。删除确认历史改按稳定 `webContents` 对象保存，不以每次新建的窗口 facade 为键。

## 前次验证与部署状态（2026-12-02）

- TypeScript 构建及 144 项相关测试通过，覆盖渲染阶段 Hook 捕获、本机 Hub 内容路由、辅助窗口隔离、删除基线及旧布局。随后完整回归共 85 个测试文件、2364 项通过、0 失败、3 项跳过；本地 mock provider 的 JSON／SSE／health smoke 通过。
- React Hook 修复已经部署到原安装。在真实宿主中直接刷新时，8 个模型变体获得 `confirmed: true`；其中包含临时测试模型。
- 随后仅删除本轮创建、UUID 与测试 marker 均匹配的临时记录，再直接刷新并验证其 ID 消失。结果为 `confirmed: true`、7 个变体；原有 3 条模型记录的 UUID 集合保持一致，临时记录已经清理。未发起模型生成或修改密钥。
- 上述实机结果证明原生刷新函数及状态同步可以完成；它不等于第二处窗口路由修复已经安装，也不等于已经完成该修复的自动保存触发／可见选择器增删验收。
- 窗口路由修复已写入仓库并生成构建产物，但原安装的 `app.asar` 被当前 DeepSeek Harness 主进程持有，部署两次均在重命名归档时返回 `EBUSY`。失败后原安装只读一致性检查通过，并已恢复原安装运行。未强制覆盖归档或结束 Harness。
- 独立本地测试副本的部署校验通过，但修复归档和原版归档在副本中均于 GUI 启动早期以 `-2147483645` 退出；缩短路径也未解决。副本没有提供有效验收结果，不归因于刷新修复。
- 当时剩余步骤是释放 Harness 的归档占用、关闭本地 Antigravity、通过正常部署事务应用构建，再补完 provider 保存触发和可见选择器的端到端增删验证。该本地刷新验收现已完成，见下节；Remote 和普通子会话绑定仍不在本轮完成范围内。

## 最新部署与实机验收（2026-12-03，America/New_York）

- 用户重启 Harness 后，部署前确认 Antigravity 未运行；使用独立 Node 进程执行部署预检和标准部署事务，均成功。原安装已应用包含 React Hook 捕获与本机 Hub 内容路由的修复，随后正常启动。此前的 `EBUSY` 未再次出现，原版备份保留。
- 验收通过真实 provider 表单完成：添加唯一 marker 的临时模型并点击保存，未手动点击刷新、未直接调用刷新桥、未在增删之间重启或重载应用。管理页状态自动变为 `confirmed`，Redux 中自定义变体由 7 个增至 8 个；打开原生模型选择器后，测试模型可见。
- 删除该临时模型并保存后，状态再次自动变为 `confirmed`，其变体从 Redux 消失；打开同一原生模型选择器时，测试模型不再可见。
- 验收脚本返回 `liveRefreshVerified: true`；原有 3 条模型记录 UUID 集合和 7 个模型变体集合均与测试前一致，临时记录数为 0。未发起模型生成，未修改密钥。Antigravity 保持运行，供用户继续本地配置与使用。
- 本次没有修改执行代码，沿用此前已通过的 TypeScript 构建、85 个测试文件／2364 项通过／0 失败／3 项跳过及本地 mock smoke；新增证据是实际安装部署与保存触发的可见选择器增删验收，不将其写成重新运行了全量测试。
- 后续检查 Antigravity 安装归档内部源码时，使用读取结束即退出的独立进程；避免通过 DSH 常驻进程的文件工具直接读取安装归档内部路径，防止 Electron ASAR 缓存再次持有目标归档。
- 此验收只覆盖本地模型目录主动刷新、保存触发与可见选择器增删；不代表 Remote Control 同页管理、普通子会话模型角色绑定或模型生成链路已经完成验收。
