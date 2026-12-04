# Providers and model discovery

Provider endpoint and catalog details below apply to configured provider APIs. The current YAML/provider-card workflow is described in the [first-model guide](../README_zh.md#添加你的第一个模型); the Google account-pool instructions below cover legacy JSON mode.

## Google Cloud Code accounts

> **Legacy JSON mode:** The account-pool setup and behavior in this section are retained for existing JSON configurations and migration review.

Select **Google Cloud Code account pool → Sign in with Google → Antigravity
account** to authorize an account using the OAuth profile from a recognized
local Antigravity IDE **2.5.5** installation. This prepares the account's Cloud
Code project and can request eligible free-tier enrollment after browser
consent. The **My Desktop OAuth client** option and credential-file import
remain available.

Saved accounts use encrypted credentials and support automatic pool selection.
For imported or older entries, **Prepare account** can establish the project;
save afterward. **Test account**, catalog discovery and **Test generation**
verify separate steps. See [account setup and installation support](configuration.md#google-cloud-code-account-pools)
for portable paths, permissions and troubleshooting. This account pool belongs
to the desktop/IDE proxy.

A real account completed browser sign-in, project preparation, catalog and quota
checks, token refresh, and `gemini-2.5-flash` generation on **2026-10-14** using
the recognized IDE 2.5.5 build. See the [verification details](configuration.md#verified-google-account-flow).
Two-account rate-limit switching is covered by local fixtures; live verification
used one account.

## OpenCode and keyless requests

The **OpenCode** preset uses the current Chat Completions endpoint
`https://opencode.ai/inference/openai/v1/chat/completions`. Discovery uses
`https://opencode.ai/inference/v1/models`. Choose **Keyless request** to omit the
Authorization header, or supply an API key for an authorized route. Existing
saved endpoints and the legacy Zen preset remain available; Go requires a key.
Use the API family supported by the selected model.

The [official inference guide](https://opencode.ai/v2/docs/console/api/inference/)
says free chat models support keyless requests. However, a live check on
**2026-10-15** returned HTTP 403 `FreeTierError` for `big-pickle`, restricting its
free tier to OpenCode itself. Model listing alone does not establish generation
access. The addon reports this restriction and asks for an authorized API route
or another provider; it does not impersonate the OpenCode CLI, add unavailable
tools, or treat an incomplete response as success.

Requests keep the client's actual tools and streaming mode. A model on another
provider whose name happens to end in `-free` receives no OpenCode-specific
changes. Providers control model availability, pricing and eligibility.

## Browse OpenRouter models

1. Select **OpenRouter** and enter your OpenRouter API key.
2. Click **Fetch provider models** to load its current catalog.
3. Use **Search provider models** to filter by model name or ID.
4. Check individual models, or use **Select filtered** to select the visible
   results. Click **Add selected** to save them.

Selections remain selected when you change the search. Use **Clear selection**
before selecting a different group if you only want that group.

![Search and bulk selection in the model catalog](../assets/model_catalog.jpg)

*Historical legacy JSON-mode catalog UI in an isolated browser demo with 450 illustrative model entries; it does not show the current YAML provider cards.*

The catalog comes from the provider and changes over time. A listed model is
not a promise of account access or tested compatibility with every Antigravity
feature. For agent actions such as reading files or running commands, choose a
model and provider route that support function/tool calling. Image input,
reasoning controls, context limits, pricing, and rate limits also vary by model.
See the [OpenRouter Models API](https://openrouter.ai/docs/api/api-reference/models/list-all-models-and-their-properties)
for the available capability metadata.

## Provider endpoints

These presets use the OpenAI Chat Completions format and Bearer authentication.
The table lists **base URLs**; chat requests append `/chat/completions`. The
model editor accepts the preset's full chat URL.

| Provider / ID | Default base URL | Official documentation |
| --- | --- | --- |
| OpenRouter / `openrouter` | `https://openrouter.ai/api/v1` | [Models API](https://openrouter.ai/docs/api/api-reference/models/list-all-models-and-their-properties) |
| Cloudflare Workers AI / `workers-ai` | `https://api.cloudflare.com/client/v4/accounts/ACCOUNT_ID/ai/v1` | [OpenAI compatibility](https://developers.cloudflare.com/workers-ai/configuration/open-ai-compatibility/), [models](https://developers.cloudflare.com/api/resources/ai/subresources/models/methods/list/) |
| Together AI / `together` | `https://api.together.ai/v1` | [Chat](https://docs.together.ai/reference/chat-completions), [models](https://docs.together.ai/reference/models) |
| Hugging Face / `huggingface` | `https://router.huggingface.co/v1` | [Inference Providers](https://huggingface.co/docs/inference-providers/index) |
| SambaNova / `sambanova` | `https://api.sambanova.ai/v1` | [Chat](https://docs.sambanova.ai/docs/api-reference/chat-completions/create-chat-based-completion) |
| SiliconFlow / `siliconflow` | `https://api.siliconflow.com/v1` | [Chat](https://docs.siliconflow.com/en/api-reference/chat-completions/chat-completions) |
| Novita AI / `novita` | `https://api.novita.ai/openai/v1` | [Chat](https://docs.novita.ai/api-reference/model-apis-llm-create-chat-completion) |
| Alibaba Cloud Model Studio / `dashscope` | `https://dashscope-intl.aliyuncs.com/compatible-mode/v1` | [Regions and endpoints](https://www.alibabacloud.com/help/en/model-studio/regions) |
| DeepSeek / `deepseek` | `https://api.deepseek.com/v1` | [API guide](https://api-docs.deepseek.com/) |
| Mistral AI / `mistral` | `https://api.mistral.ai/v1` | [API reference](https://docs.mistral.ai/api) |
| xAI / `xai` | `https://api.x.ai/v1` | [Chat Completions](https://docs.x.ai/developers/rest-api-reference/inference/chat-completions) |
| Cerebras / `cerebras` | `https://api.cerebras.ai/v1` | [Chat](https://inference-docs.cerebras.ai/api-reference/chat-completions) |
| Fireworks AI / `fireworks` | `https://api.fireworks.ai/inference/v1` | [Chat](https://docs.fireworks.ai/api-reference/post-chatcompletions) |

The complete desktop preset list is maintained in [providers.ts](../src/providers.ts).
Existing saved desktop entries retain their configured format; see
[migration notes](configuration.md#fields-and-advanced-settings) for older
DeepSeek and Fireworks entries.

## Cloudflare Workers AI

For guided setup from the repository, use `npm run workers-ai:setup -- wizard`.
The optional [setup helper](workers-ai-setup.md) can create a scoped token or use
an existing one, select models and save credentials through the encrypted model
store. The manual editor flow remains available:

1. Select **Cloudflare Workers AI** in the desktop model editor.
2. Replace `ACCOUNT_ID` in the API URL with your Cloudflare account's 32-character
   ID. The full chat URL is
   `https://api.cloudflare.com/client/v4/accounts/ACCOUNT_ID/ai/v1/chat/completions`.
3. Enter a token created with Cloudflare's **Workers AI API token** template;
   see the [REST API setup guide](https://developers.cloudflare.com/workers-ai/get-started/rest-api/).
4. Click **Fetch provider models**, or enter the exact `@cf/...` or `@hf/...`
   provider model ID manually. Choose a model with function/tool calling support
   for Agent or Plan workflows.

Discovery uses Cloudflare's account-scoped `/ai/models/search` endpoint with
`format=openrouter` and a text-generation filter. It follows catalog pages and
also accepts Cloudflare's native model-list response. Existing **Custom** entries
using the official Cloudflare account URL receive the same discovery behavior.
The standard `/ai/v1/models` route can return HTTP 405 even when chat works;
that route is not used for Cloudflare discovery. Authentication and other HTTP
errors remain failures, with setup guidance shown in the model editor.



The proxy normalizes integer tool-schema bounds such as `minLength: "1"` to
`minLength: 1` before forwarding requests. This applies to OpenAI-compatible and Anthropic tool declarations, including `parametersJsonSchema`.
Other schema constraints and literal defaults/examples are preserved. Recognized
desktop HTTP 400/422 schema failures include a short diagnostic hint without exposing
the provider's raw error body, credentials, or echoed prompt content.

Catalog access does not test generation or guarantee that a particular model
supports tools. Automated coverage uses local HTTP fixtures, including streaming
function calls; an authenticated live Cloudflare session is not part of those
tests.

## Workers AI rate limits

As checked on **2026-10-13**, Cloudflare documents these limits:

| Text-generation model / billing | Requests per minute |
| --- | --- |
| Model requiring the Workers Paid plan, standard Workers AI billing | 20 per account, per model |
| Same paid-model category, prepaid AI Gateway credits with Cloudflare's Workers AI billing set to **Unified billing** | 50 per account, per model |
| Other text-generation models | 300 default; do not assume a separate 300-RPM bucket for every model |

Adding credits alone does not enable the higher limit. Check each model's page
for its plan requirement; beta models can have lower limits. See the current
[Workers AI limits](https://developers.cloudflare.com/workers-ai/platform/limits/)
before sizing a workload. Cloudflare's AI Gateway billing product is separate
from this addon's local proxy.

Different paid models can have separate provider limits, but all sessions using
the same account and upstream model share its limit. Saving that same model
under another local name does not create more quota. Retries, latency, shared
usage, circuit breakers and the request time budget can affect throughput.

## Retry behavior

Configured retries repeat requests against the selected model. The retry count and time budget are bounded settings, and cancellation or delivered output stops retrying. The Google
Cloud Code account-pool native failover is a separate provider-specific mechanism
for the exact model. See the
[configuration reference](configuration.md#fields-and-advanced-settings) for
current retry settings.

## Reasoning replay and native models

A saved model that speaks the OpenAI Responses protocol can require its own reasoning
item back on the next turn. Because Antigravity stores the transcript in Gemini shape,
the translator carries that opaque item in the part's `thoughtSignature`. Google only
accepts signatures it issued, so a native Google generation removes such a value (and a
part that held nothing else) before the request leaves the proxy. A conversation that
mixed a saved provider with a native model therefore keeps working, and the saved
provider still replays its own reasoning item unchanged.

## Discovery and compatibility notes

| Provider | Discovery behavior and account requirements |
| --- | --- |
| Together AI | `/models` returns an array with multiple model types; discovery selects chat models and reads their display names and context limits. [Models API](https://docs.together.ai/reference/models) |
| Hugging Face | `/models` lists chat models and their serving providers. Use a token with **Make calls to Inference Providers** permission. Model IDs can end in `:fastest`, `:cheapest`, `:preferred`, or a specific provider such as `:groq`. Enter a suffixed ID manually to pin that choice. Context limits and tools can differ between providers serving the same model. [Router and metadata](https://huggingface.co/docs/inference-providers/hub-api) |
| SambaNova | `/models` supplies model IDs and context/output limits. Tool calling requires a compatible model; combining tools with `n > 1` is rejected. [Compatibility](https://docs.sambanova.ai/docs/en/features/openai-compatibility) |
| SiliconFlow | `/models?sub_type=chat` filters out other tasks. The default is the international endpoint; use the endpoint matching your account. Tool calling and thinking combinations depend on the model. [Model listing](https://docs.siliconflow.com/en/api-reference/models/get-model-list) |
| Novita AI | `/models` uses `title` and `context_size` metadata. The current default API prefix is `/openai/v1`. [Model listing](https://docs.novita.ai/api-reference/model-apis-llm-list-models) |
| DashScope | Discovery uses `/api/v1/models` on the configured host, filters for text generation, and follows `page_no` pagination. The default is Singapore/international; region, workspace domain, API key, and model availability must match. [Model listing](https://docs.modelstudio.console.alibabacloud.com/en/model-studio/list-models) |
| Fireworks AI | Discovery reads the public `fireworks` account catalog through `/v1/accounts/fireworks/models`, follows pagination, and filters unavailable or explicitly non-serverless entries. Enter private model IDs or deployment-specific identifiers manually using your deployment's endpoint. [Model listing](https://docs.fireworks.ai/api-reference/list-models) |

Discovery does not generate an answer or exercise tools. Save a small selection
and try the workflow you need. If discovery is unavailable, enter **Provider
model ID** manually. Use **Advanced settings** for supported limits and request
options; a capability override cannot enable a feature the upstream model lacks.
The integrations above use Chat Completions; provider features that require a
different API, such as Responses-only tools, are not enabled by adding a preset.

A model applied from the discovery list is pre-filled with the catalog's context
window, maximum output tokens, image input and thinking support, and the list
shows that metadata next to each entry. A value the record already has is kept.
Reasoning selector keys and their literal wire values are never inferred from a
catalog entry, so map them under **Advanced settings** when the model needs them.
