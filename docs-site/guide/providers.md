# Provider 与 YAML 配置

<ThemedSvg
  name="feature-yaml-routing"
  alt="providers.yaml 配置文件与稳定 UUID 身份、实时会话读取和原子合并示意图"
  caption="严格 YAML 1.2 + 稳定 UUID：改名、调整参数或热编辑配置文件均可实时生效"
/>

## 配置文件位置与管理方式

主配置文件位于数据目录 `~/.gemini/antigravity/providers.yaml`（IDE 服务可使用 `--data-dir` 指定目录）。

推荐通过 Antigravity 内的 **Settings → Models & Usage → Custom Models** 管理，因为设置页面同时负责加密写入 API Key 与私密请求头；你也可以直接审阅或编辑 `providers.yaml`，目录监听会自动热加载有效改动，并在遇到语法错误时保留最后一次有效快照并显示诊断提示。

## 完整示例

```yaml
schemaVersion: 1
providers:
  openrouter:
    displayName: OpenRouter
    baseURL: https://openrouter.ai/api/v1
    api: openai-completions
    apiKeyEnv: OPENROUTER_API_KEY
    models:
      - id: openai/gpt-4o-mini
        name: GPT-4o mini
        contextWindow: 128000
        maxTokens: 16384
        input: [text, image]
        reasoningEfforts:
          low: low
          high: high
        defaultReasoningEffort: high
        nativeRoles: [orchestrator, executor]
routing:
  defaultTarget: origin
  rules: []
```

## 四种显式协议

<ThemedSvg
  name="feature-four-protocols"
  alt="本地回环协议转换器连接四种显式协议示意图"
/>

协议字段 `api` 必须是字面协议标识符（不按品牌名猜测）：

| `api` 取值 | 目标协议格式 | 典型上游 |
| --- | --- | --- |
| `openai-completions` | OpenAI Chat Completions | OpenAI、OpenRouter、DeepSeek、Ollama、vLLM、LM Studio |
| `openai-responses` | OpenAI Responses API | OpenAI Responses 端点 |
| `anthropic-messages` | Anthropic Messages API | Anthropic Claude 及兼容中转 |
| `google-generative-ai` | Google Generative AI | Gemini 原生端点 |

代理会自动剥离 `baseURL` 末尾常见的 `/chat/completions`、`/completions`、`/messages`、`/responses` 或 `/models` 后缀再拼接对应协议路径；若网关挂载在自定义前缀下，请保留完整前缀路径。

## 关键字段与行为约定

- **稳定 UUID（`recordId`）**：首次加载时自动为每个 Provider 和 Model 分配并回写 `recordId`，保留注释与原有格式。切勿手动复制相同 UUID；同一 Provider 内允许多个模型指向相同的上游 `id`。
- **自由推理强度（`reasoningEfforts`）**：键名需符合 `[a-z0-9][a-z0-9_-]{0,31}`，值为发送给上游的字面协议取值；设为 `false` 表示该模型不声明推理档位；某档位值为 `null` 表示省略该参数。
- **原生角色（`nativeRoles`）**：默认不加入原生 **Orchestrator Model** / **Executor Model** 列表，只有显式声明 `orchestrator` 或 `executor` 时才会发布。
- **无跨模型回退**：已移除跨模型 Fallback 链，避免静默切换到其他模型；支持同模型重试（`maxRetries`，仅在尚未向客户端输出任何内容前重试）与熔断器。
- **实时会话解析**：每个对话会话仅持久化所选的 `(providerRecordId, modelRecordId, effort)`。端点、协议、上下文参数和凭据每次请求都从当前配置实时读取，编辑后下一轮即可生效；若删除或禁用对应记录，会明确报错而不会静默替换。
