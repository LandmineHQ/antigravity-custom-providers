# 数据导入导出与备份

<ThemedSvg
  name="feature-data-security"
  alt="宿主侧加密凭据库与零密钥 YAML / 完整数据包迁移示意图"
  caption="密钥永远停留在宿主本机；跨设备配置同步与本机快照严格分离"
/>

在 TUI 的 **`[4 数据导入导出]`** 页面（或通过 CLI 参数）中，你可以查看任意数据目录（默认 `~/.gemini/antigravity`）的模式、Provider 与模型数量、身份映射状态以及历史备份列表，并执行以下三种迁移/备份操作。

## 1. YAML 配置导出与导入（适合跨设备分享）

- **导出 YAML**：支持导出全部 Provider 与路由规则，或仅导出单个指定 Provider。严格经由 `serializeProviderConfig` 序列化，**绝不包含任何 API Key 或私密请求头**。
- **导入 YAML**：
  - **合并导入（Merge by UUID）**：保留目标目录中未出现在导入文件里的其他 Provider，按 UUID 合并模型与路由规则。
  - **覆盖替换（Replace）**：以导入文件替换整体配置，同时保留匹配 UUID 的已有本机密钥，并自动清理已删除 Provider 的孤立密钥记录。
  - 写入前**强制展示预览**（新增 / 更新 / 删除清单与诊断提示），确认写入前会自动在 `<dataDir>/backups/` 创建前置备份。

```bash
# CLI 快捷方式
./antigravity-add-model --export-yaml ./my-providers.yaml
./antigravity-add-model --import-yaml ./my-providers.yaml --mode merge
```

## 2. 完整可迁移配置数据包（`.json`）

除了 `providers.yaml`，Antigravity 的原生选择器槽位分配保存在 `custom_model_identities.json` 和 `provider_legacy_aliases.json` 中。导出完整数据包会一次性打包以下非密钥文件并为每个文件计算 SHA-256：

- `providers.yaml`（严格重序列化，确保零密钥）
- `custom_model_identities.json`
- `provider_legacy_aliases.json`
- `native_model_redirects.json`
- 可选勾选：**附带已脱敏的旧版 `custom_models.json`**（自动清除全部 `apiKey`、`customHeaders` 与 OAuth 令牌）

导入数据包前会校验格式白名单与逐文件 SHA-256 哈希，自动备份当前数据目录后原子写入。

```bash
./antigravity-add-model --export-bundle ./antigravity-bundle.json
./antigravity-add-model --import-bundle ./antigravity-bundle.json
```

## 3. 本机备份与恢复

用于在同一台机器上创建目录级时间点备份（默认存放于 `<dataDir>/backups/manual-<timestamp>/`）：

- **默认模式**：仅备份非密钥配置文件。
- **显式勾选本机加密凭据与会话**：按原样复制 `provider_credentials.json`、`.model-credentials-key`、`custom_models.json` 与 `session_models/`（**全程不解密、不输出明文**）。

::: danger 安全提醒
`provider_credentials.json` 中由 Electron `safeStorage` 加密的条目绑定本机操作系统钥匙串，`.model-credentials-key` 属于本地加密密钥。包含加密凭据的本机备份**仅限本机同系统账户恢复，切勿分享给他人或上传到仓库**。
:::
