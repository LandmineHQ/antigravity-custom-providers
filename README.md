# Antigravity Custom Providers

**A local addon and cross-platform clickable TUI installer that connects external APIs and local models directly into an installed Antigravity desktop app or IDE — with zero frontend bundle patching, four explicit wire protocols, UUID-backed YAML configuration, and host-only encrypted credentials.**

[![Node.js](https://img.shields.io/badge/Node.js-22.12%2B-339933.svg?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/)
[![Bun](https://img.shields.io/badge/Bun-1.4.4-fbf0df.svg?style=flat-square&logo=bun&logoColor=14151a)](https://bun.sh/)
[![CI](https://github.com/LandmineHQ/antigravity-custom-providers/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/LandmineHQ/antigravity-custom-providers/actions/workflows/ci.yml)
[![Release](https://github.com/LandmineHQ/antigravity-custom-providers/actions/workflows/release.yml/badge.svg)](https://github.com/LandmineHQ/antigravity-custom-providers/releases/latest)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-2563eb.svg?style=flat-square)](LICENSE)

*Use OpenAI, Anthropic, Gemini, OpenRouter, DeepSeek, Ollama, vLLM, or LM Studio directly from Antigravity's native model picker — with SSE streaming, tool calls, vision, reasoning efforts, and one-click TUI install/uninstall.*

**Repository:** <https://github.com/LandmineHQ/antigravity-custom-providers> · **Docs:** <https://landminehq.github.io/antigravity-custom-providers/> · **Releases:** <https://github.com/LandmineHQ/antigravity-custom-providers/releases/latest> · **Actions:** <https://github.com/LandmineHQ/antigravity-custom-providers/actions>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs-site/public/assets/svg/hero-overview-dark.svg">
  <img src="docs-site/public/assets/svg/hero-overview-light.svg" alt="Antigravity Custom Providers — Antigravity Desktop and IDE on the left, AST-verified three-hook extension and loopback proxy in the center, four explicit wire protocols connecting directly to cloud and local providers on the right." width="100%">
</picture>

*One local loopback proxy, zero hosted gateway: three validated vendor hooks on the desktop app, four explicit wire protocols to your own upstreams.*

[Features](#-key-features) • [Protocols & Surfaces](#-supported-protocols--surfaces) • [Quick Start](#-quick-start) • [Configuration](#-configuration) • [Architecture](#-architecture) • [Security & Data](#-data--security) • [Docs](#-documentation--development)

---

## Overview

**Antigravity Custom Providers** is a local addon for an Antigravity installation already on your machine. Requests flow directly from a loopback proxy (`127.0.0.1`) to your configured provider endpoints — never through a third-party hosted gateway.

For the standalone Electron desktop app, installation modifies **only three AST-verified extension points** (`app.whenReady()`, `startLanguageServer` endpoint arguments, and `preload.js`) without touching minified frontend bundles. A standalone **clickable TUI binary** (compiled with Bun for Windows, macOS, and Linux) packages installation, uninstallation/restoration, diagnostics, and zero-secret data import/export into a single executable requiring no Node.js.

---

## Key Features

<table>
<tr>
<td width="50%" valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs-site/public/assets/svg/feature-tui-installer-dark.svg">
  <img src="docs-site/public/assets/svg/feature-tui-installer-light.svg" alt="Cross-platform clickable TUI installer supporting directory detection, manual path guidance, preflight, transactional install, uninstall, and data exchange." width="100%">
</picture>

**Clickable cross-platform TUI binary**<br>
Auto-detects Antigravity or guides manual directory entry with a file checklist; runs preflight, transactional install/uninstall with SHA-256 backups, macOS ad-hoc clone signing, and diagnostics without Node.js.
</td>
<td width="50%" valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs-site/public/assets/svg/feature-four-protocols-dark.svg">
  <img src="docs-site/public/assets/svg/feature-four-protocols-light.svg" alt="Loopback translator fanning out to openai-completions, openai-responses, anthropic-messages, and google-generative-ai." width="100%">
</picture>

**Four explicit wire protocols**<br>
`openai-completions`, `openai-responses`, `anthropic-messages`, and `google-generative-ai` — with SSE streaming, tool calls, images, free-form reasoning efforts, same-model retries, and circuit breaking.
</td>
</tr>
<tr>
<td width="50%" valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs-site/public/assets/svg/feature-yaml-routing-dark.svg">
  <img src="docs-site/public/assets/svg/feature-yaml-routing-light.svg" alt="Validated YAML 1.2 providers.yaml with stable UUID recordIds, live session reading, atomic writes, and three-way merge." width="100%">
</picture>

**UUID-backed YAML & live sessions**<br>
`providers.yaml` assigns stable UUIDs so renaming providers or upstream IDs never breaks references. Sessions store only their choice (provider, model, effort); edits take effect on the next request.
</td>
<td width="50%" valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs-site/public/assets/svg/feature-data-security-dark.svg">
  <img src="docs-site/public/assets/svg/feature-data-security-light.svg" alt="Host-only encrypted credential store separated from zero-secret YAML and portable bundle import/export." width="100%">
</picture>

**Host-only secrets & safe migration**<br>
API keys and private headers stay encrypted locally (`safeStorage` / AES-256-GCM). Exports and portable `.json` bundles never include secrets; imports preview diffs and auto-backup before writing.
</td>
</tr>
</table>

---

## Supported Protocols & Surfaces

### Wire protocols

| Protocol ID | Target API shape | Common upstreams |
| --- | --- | --- |
| `openai-completions` | OpenAI Chat Completions | OpenAI, OpenRouter, DeepSeek, Groq, Ollama, vLLM, LM Studio |
| `openai-responses` | OpenAI Responses API | OpenAI Responses endpoints, reasoning-native gateways |
| `anthropic-messages` | Anthropic Messages API | Anthropic Claude, Anthropic-compatible gateways |
| `google-generative-ai` | Google Generative AI | Gemini API, Vertex/Gemini-compatible endpoints |

### Antigravity products

| Surface | Detection marker | How it connects |
| --- | --- | --- |
| **Standalone Desktop App** | `resources/app.asar` | Standalone TUI binary or `node scripts/deploy.mjs` (3-hook transactional patch) |
| **Antigravity IDE** | `resources/app/out/` | Reversible settings adapter + loopback proxy (`npm run ide:apply` & `proxy:start`) — see [IDE guide](https://landminehq.github.io/antigravity-custom-providers/guide/ide-and-vscode) |
| **VS Code Extension** | Official extension | Environment-variable route (`CLOUD_CODE_URL`) — see [VS Code guide](https://landminehq.github.io/antigravity-custom-providers/guide/ide-and-vscode) |

---

## Quick Start

### Option A — Prebuilt Standalone TUI Binary (Recommended)

Download the archive for your OS/arch from the **[latest GitHub Release](https://github.com/LandmineHQ/antigravity-custom-providers/releases/latest)** — no Node.js, Bun, or source checkout needed:

| Platform | Release asset |
| --- | --- |
| Windows x64 | `antigravity-add-model-windows-x64.zip` |
| Linux x64 (glibc: Debian/Ubuntu) | `antigravity-add-model-linux-x64.tar.gz` |
| Linux x64 (musl: Alpine) | `antigravity-add-model-linux-x64-musl.tar.gz` |
| Linux arm64 (glibc) | `antigravity-add-model-linux-arm64.tar.gz` |
| Linux arm64 (musl: Alpine) | `antigravity-add-model-linux-arm64-musl.tar.gz` |
| macOS Intel (x64) | `antigravity-add-model-darwin-x64.tar.gz` |
| macOS Apple Silicon (arm64) | `antigravity-add-model-darwin-arm64.tar.gz` |

```bash
# Linux / macOS
tar -xzf antigravity-add-model-<platform>.tar.gz
chmod +x antigravity-add-model
./antigravity-add-model
```

- **Windows**: unzip and double-click `antigravity-add-model.exe` (or run in Windows Terminal).
- **macOS Gatekeeper**: binaries are unsigned; if quarantined, run `xattr -dr com.apple.quarantine ./antigravity-add-model`. In the install wizard, choose the recommended **Clone & ad-hoc re-sign** mode to leave `/Applications/Antigravity.app` untouched.
- **TUI steps (mouse click or keyboard)**:
  1. Close Antigravity completely before installing or uninstalling.
  2. **`[1 目录检测]`**: verify the auto-detected path, or paste/drag your Antigravity folder using the built-in file checklist (`app.asar`, `dist/main.js`, `dist/preload.js`).
  3. **`[2 安装/更新]`**: run **Preflight Check → Confirm Install** (on Windows, optionally enable the `language_server.exe` endpoint patch if custom models are missing from the native picker).
  4. Reopen Antigravity and configure providers in **Settings → Models & Usage → Custom Models**.
  5. Use **`[3 卸载/还原]`** to restore the verified original app anytime (user data is kept), and **`[4 数据导入导出]`** for YAML / portable bundle migration or local backups.

### Option B — From Source (Developers / IDE Adapter)

Requires **Node.js 22.12+** (and **Bun 1.4.4** if launching or compiling the TUI):

```bash
git clone https://github.com/LandmineHQ/antigravity-custom-providers.git
cd antigravity-custom-providers
npm ci --ignore-scripts
npm run build

# Interactive TUI from source (Bun)
npm run tui

# Or CLI deployment directly (Node.js)
node scripts/deploy.mjs --check
node scripts/deploy.mjs
```

---

## Configuration

Provider definitions live in `~/.gemini/antigravity/providers.yaml` (or `--data-dir`). The first valid load allocates missing `recordId` UUIDs while preserving comments.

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
routing:
  defaultTarget: origin
  rules: []
```

- **No secrets in YAML**: store API keys via Settings (saved encrypted in `provider_credentials.json`) or reference an env var with `apiKeyEnv`.
- **Roles & reasoning**: models join Orchestrator/Executor lists only when `nativeRoles` explicitly opts them in. Cross-model fallback is intentionally unsupported; configure same-model retries instead.

---

## Architecture

```mermaid
flowchart LR
    App["Antigravity Desktop / IDE"] -->|"127.0.0.1 loopback"| Proxy["Local Model Proxy<br/>(src/proxy.ts)"]
    UI["Settings → Custom Models"] -->|"addon IPC"| Service["ProviderService<br/>(CAS · 3-way merge)"]
    Service --> YAML[("providers.yaml<br/>+ identities")]
    Service --> Vault[("provider_credentials.json<br/>(safeStorage / AES-GCM)")]
    Proxy -->|"live lookup"| YAML
    Proxy -->|"attach key at dispatch"| Vault
    Proxy --> Translators["4 Protocol Translators<br/>(OpenAI · Responses · Anthropic · Google)"]
    Translators --> Upstreams["Cloud & Local Model APIs"]
```

- **Three-hook patch**: inspects vendor JS with TypeScript AST + `vm.Script` without executing it; rejects unknown layouts or symlinks before touching disk.

![Patch entrypoint architecture — three AST-verified hooks connect the vendor desktop runtime to the local addon proxy and provider configuration](bohrium/patch-entrypoint.svg)

*Regenerate with `python bohrium/generate_patch_entrypoint_svg.py` (SVG plus a PNG preview via cairosvg or headless Chrome/Edge).*

- **Transactional backup & rollback**: restores exact original `app.asar`, `app.asar.unpacked`, and `bin/language_server.exe`, and refuses to overwrite a newer upstream update with an older backup.
- **Live session resolution**: each session stores only its selected provider UUID, model UUID, and reasoning effort; configuration edits reach running conversations on the next turn.

---

## Data & Security

| File (`~/.gemini/antigravity/`) | Purpose |
| --- | --- |
| `providers.yaml` | Provider cards, models, and routing rules (zero secrets). |
| `provider_credentials.json` | Encrypted API keys & private headers keyed by provider UUID (host-only). |
| `custom_model_identities.json`, `provider_legacy_aliases.json` | Stable native picker IDs and retired selector aliases. |
| `session_models/` | Per-session choice snapshots (provider UUID, model UUID, effort). |
| `.model-credentials-key` | Local AES-256-GCM key used when OS `safeStorage` is unavailable. |
| `custom_models.json` | Legacy JSON store retained for migration preview and IDE compatibility. |

---

## Documentation & Development

- **Documentation site (VitePress)**: <https://landminehq.github.io/antigravity-custom-providers/>
- **Repository guides**: [Standalone TUI Guide](docs/tui.md) · [Compatibility & Recovery](docs/compatibility.md) · [Provider Setup](docs/providers.md) · [IDE Setup](docs/ide.md) · [Contributor Guide](AGENTS.md)

```bash
npm run build                                            # Build addon -> dist/
npx tsc -p tui/tsconfig.json                             # Typecheck TUI
npx vitest run --maxWorkers=2                            # Run full test suite
npm run lint                                             # ESLint check
npm run test:integration                                 # Local mock proxy smoke test
npm run build:tui:all                                    # Compile 7-platform TUI binaries
npm run docs:build                                       # Build VitePress docs site
```

**License:** [Apache License 2.0](LICENSE)
