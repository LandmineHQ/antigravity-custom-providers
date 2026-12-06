<h1 align="center">Antigravity Custom Model Enabler</h1>

<p align="center">
  <strong>Your providers. Your local models. Inside Antigravity.</strong><br>
  A local addon that adds external APIs and local models to an installed Antigravity desktop app or IDE.
</p>

<p align="center">
  <a href="https://github.com/LandmineHQ/antigravity-custom-providers/actions/workflows/ci.yml"><img src="https://github.com/LandmineHQ/antigravity-custom-providers/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="#installation"><img src="https://img.shields.io/badge/Node.js-22.12%2B-339933?logo=nodedotjs&logoColor=white" alt="Node.js 22.12 or newer"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache--2.0-2563eb" alt="Apache License 2.0"></a>
</p>

<p align="center">
  <strong>English</strong> · <a href="README_zh.md">简体中文</a>
</p>

<p align="center">
  <a href="#installation"><strong>Installation</strong></a> ·
  <a href="#configuration"><strong>Configuration</strong></a> ·
  <a href="#recovery"><strong>Recovery</strong></a> ·
  <a href="#documentation"><strong>Documentation</strong></a> ·
  <a href="https://github.com/LandmineHQ/antigravity-custom-providers/issues/new">Report an issue</a>
</p>

---

## What this repository is

This is a **local addon**, not a separate application. It adds provider cards, a loopback model proxy and optional IDE support to an Antigravity installation that you already have on disk. The repository contains no Electron `main` process and no standalone window: the addon runs inside the installed desktop app's main process, language server and preload, or inside the small Node service used by the IDE adapter.

Requests go from the local proxy to the endpoint configured for each model. They do not pass through a hosted gateway owned by this project. Cross-model fallback and the former standalone gateway were removed; a provider that fails returns its own error.

> [!IMPORTANT]
> There are two different Antigravity products. The **standalone desktop app** uses the `deploy.mjs` installer below. The **VS Code-based Antigravity IDE** uses its own settings adapter and local browser manager, described in [IDE setup](docs/ide.md). The VS Code extension uses a third, environment-only route; see [VS Code extension](docs/vscode.md). Custom-model routing is for local sessions; the vendor's WSL and remote paths retain their own behavior. Check [compatibility](docs/compatibility.md) before installing.

## What changed in the refactor

- Provider and model configuration is a validated YAML document (`providers.yaml`), not a JSON screen with one record per model. Provider cards are saved and cancelled independently.
- Providers and models carry stable UUIDs. The provider key, display name and upstream model ID can change without breaking references; two models in one provider may even use the same upstream ID.
- Four explicit protocols replace inferred formats: `openai-completions`, `openai-responses`, `anthropic-messages` and `google-generative-ai`.
- Reasoning levels are free-form selector keys mapped to the exact wire value the upstream expects. A model exposes one effort family in the native picker instead of a copied model per level.
- The native frontend is no longer patched. The installer changes only the startup hook, the language-server endpoint arguments and the preload append; an Antigravity update does not require re-anchoring minified UI symbols.
- Models are not added to the Orchestrator or Executor dropdowns unless `nativeRoles` explicitly opts them in.

Legacy `custom_models.json` has not disappeared. It remains the storage for the original JSON workflow, the IDE adapter and the migration source. Saving or importing a new YAML model does not accept cross-model fallback; existing legacy fallback fields are reported during migration.

## Features

| Capability | What it does |
| --- | --- |
| Provider and model management | Provider list, per-card draft/save/cancel, duplicate detection, enable/disable, model discovery and a readable native catalog ID. |
| Request translation | OpenAI Chat Completions, OpenAI Responses, Anthropic Messages and Google Generative AI, including streaming, tool calls, reasoning, usage and images where the upstream supports them. |
| Stable identities | UUID-backed records, readable catalog IDs, persistent native placeholder assignments and explicit role publication that survive renames and restarts. |
| Session behavior | A session records only its choice: provider record, model record and reasoning effort. Endpoint, protocol, upstream ID, parameters, capabilities and credentials are read from the current configuration on every request, so an edit reaches a running conversation. The local pick witness is no longer wired in production, so the request's published selector remains the source of truth. |
| Migration and exchange | Preview-and-confirm migration from legacy JSON, YAML import/export for the whole configuration or one provider, UUID merge with an explicit replace option, and no saved secrets in exports. |
| IDE support | A reversible settings adapter, an owned loopback proxy and a browser manager; a separate text-only MCP delegation bridge is available where the IDE exposes MCP tools. |

Google Cloud Code account pools, request diagnostics and the Workers AI wizard belong to the legacy JSON runtime. The current YAML provider card does not expose those editors, so do not expect them in the provider list after migrating.

## Installation

### Standalone desktop app

You need the standalone Antigravity desktop app, Git and Node.js **22.12 or newer**. Close Antigravity and its language server before applying the patch.

```sh
git clone https://github.com/LandmineHQ/antigravity-custom-providers.git
cd antigravity-custom-providers
npm ci --ignore-scripts
npm run build
node scripts/deploy.mjs --check
node scripts/deploy.mjs
```

`--check` validates the installation without changing files. The second command installs the addon under `dist/modelPatch`, preserves a version-specific backup and rolls back a failed replacement. Reopen Antigravity after a successful deployment.

If automatic detection does not find the app, pass the same explicit path to both commands:

```sh
node scripts/deploy.mjs --check --resources "/path/to/Antigravity/resources"
node scripts/deploy.mjs --resources "/path/to/Antigravity/resources"
```

`--resources` accepts a Resources directory, an installation root or a macOS `.app` directory. Unknown layouts are rejected before application files are replaced. Platform wrappers call the same installer and accept the same arguments:

| Platform | Wrapper |
| --- | --- |
| Windows / PowerShell | `./deploy.ps1` |
| macOS standalone app | `bash deploy.sh` |
| Linux | `bash deploy_linux.sh` |

The installer changes three vendor extension points only: the `app.whenReady()` startup hook, the language-server endpoint arguments and the preload append. It does not replace the vendor main process, preload, updater, certificate handling, window settings or WSL launcher, so an upstream update can be handled by rebuilding and running `--check` again.

On macOS, patching `/Applications/Antigravity.app` in place invalidates its code signature. `npm run mac:clone` is the opt-in alternative: it copies the official app to `~/Applications/Antigravity (add-model).app`, patches only the copy, gives it a separate bundle identifier and data folder, and ad-hoc signs it. `deploy.mjs` still patches in place and prints a warning when the target is a macOS `.app`.

<details>
<summary><strong>Optional Windows language-server endpoint patch</strong></summary>

Some recognized Windows language-server binaries call a fixed Cloud Code model-list endpoint and bypass the local proxy. Check and apply the optional binary patch only for those builds:

```powershell
.\deploy.ps1 --check --patch-language-server
.\deploy.ps1 --patch-language-server
```

This option requires local proxy port **50999** and participates in the same backup and rollback path. It is specific to recognized Windows binaries. Ordinary, unpatched operation can use a dynamic port. See [Windows endpoint patching](docs/compatibility.md#optional-windows-language-server-endpoint-patch).

</details>

### Antigravity IDE

The IDE is not the standalone app and must not receive this repository's `dist` directory. Use the settings adapter, which changes the verified `jetski.cloudCodeUrl` user setting and starts an independent proxy:

```sh
npm run ide:check -- --resources "/path/to/Antigravity IDE/resources"
npm run ide:apply -- --resources "/path/to/Antigravity IDE/resources"
npm run proxy:start -- --open
npm run ide:launch -- --resources "/path/to/Antigravity IDE/resources"
```

The adapter recognizes only inspected IDE layouts and refuses an unknown launcher without changing files. The default loopback port is **50999**; a busy port is an error rather than a silent fallback. If you use `--data-dir`, pass the same directory to `proxy:start`, `ide:launch`, `proxy:status` and any MCP server. The browser manager opened by `--open` uses a one-time sign-in code and requires the exact loopback origin; keep that URL and its token private.

Credentials written by the Electron desktop app use OS storage and may not be readable by the plain Node IDE service. Re-enter them in the browser manager, or use a separate data directory for the IDE. See [IDE setup](docs/ide.md) for supported versions, profiles and the restore path.

### VS Code extension

The official Google Antigravity extension for VS Code needs no file changes. Start the proxy, then launch VS Code with `CLOUD_CODE_URL` pointing at it; the backend inherits the variable. This route has not been confirmed end to end on every platform. See [VS Code extension](docs/vscode.md) for the commands and the remote-window caveats.

## Configuration

Open **Settings → Models & Usage → Custom Models** in the desktop app. The provider card is the current interface; the old JSON screen is not the primary workflow.

### Migrating an existing installation

If a legacy `custom_models.json` exists, the YAML workflow is not enabled automatically. Generate a migration preview first and inspect the grouping, protocol, identity and warnings. Only after you confirm it does the addon back up the legacy files and publish `providers.yaml`. Opening the settings page does not migrate anything.

The migration cannot losslessly convert every legacy feature. Google account pools, gateway-only state and other opaque metadata are reported as warnings rather than silently discarded. The current provider card also does not expose the legacy Google-pool, diagnostics or Workers AI editors; re-create anything you still need in a supported path rather than assuming it moved into YAML. Keep the generated backup until you have verified the migrated models.

### Adding a provider and its models

1. Select **Add Provider** and choose a Provider ID, an HTTP(S) base URL and one of the four protocols. The ID is an editable label; references use the record UUID, which the store allocates and writes back on first load.
2. Enter the API key in the card, or set `apiKeyEnv` to the name of an environment variable. A saved key takes precedence over the environment value; the editor never displays the saved secret.
3. Add models manually, or fetch the provider catalog, search and tick the models you need. Discovery only changes the current draft. Manual records that the catalog did not return are preserved.
4. Save that provider card. Other cards, routing rules and unrelated fields are left alone.

Each model can declare `contextWindow`, `maxTokens`, `input: [text, image]`, `reasoningEfforts` and `defaultReasoningEffort`. `nativeRoles` controls whether the model appears in the native **Orchestrator Model** or **Executor Model** list; it is off by default. A model with no selector key sends no reasoning parameter; an `off` key whose value is `null` also omits the field, which does not by itself prove that the upstream disables reasoning.

Provider cards use independent drafts. If the same field changes concurrently in another window, the save reports a conflict and keeps your draft; choose the local or server value, or cancel the edit. Unrelated fields and other cards are merged by UUID.

### The YAML file

The store writes `providers.yaml` in the data directory (`~/.gemini/antigravity` for the desktop app, or the explicit `--data-dir`). The UI is the recommended editor because it also manages credentials, but the file is ordinary YAML and can be reviewed or edited. The following example is illustrative and deliberately omits secrets:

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

The first valid load allocates the missing provider and model `recordId` UUIDs and writes them back without removing comments or unrelated formatting. Do not invent or copy UUIDs between records; an invalid or duplicate UUID is rejected. A syntactically invalid external edit leaves the last valid configuration active and reports a diagnostic. A valid external edit is picked up by the watcher.

Protocols are literal identifiers, not brand names. `openai-completions` targets a Chat Completions-shaped endpoint, `openai-responses` an OpenAI Responses endpoint, `anthropic-messages` an Anthropic Messages endpoint, and `google-generative-ai` a Google Generative AI endpoint. The proxy strips a terminal `/chat/completions`, `/completions`, `/messages`, `/responses` or `/models` suffix before appending the path for the selected protocol, so both a `/v1` prefix and these full endpoint paths normalize correctly. A gateway that mounts its API under a different prefix still needs that exact base path. Discovery follows the provider's own catalog rule rather than assuming the generation path.

### Routing and roles

`routing.defaultTarget` is `origin` by default. It may name a concrete model UUID plus an effort, or a dynamic `default` reference; a rule may also target `origin`. A concrete model target is resolved by UUID, never by display name, and its effort is explicit rather than inherited from the native request. Saving a routing change takes effect on the next request; an in-flight request keeps the target it resolved at the start. Deleting a target model restores a rule to `default` where the store can reconcile it; disabling a target leaves the reference in place and reports the problem. Do not expect an automatic switch to another model.

Saving a provider notifies open settings windows, but it does not prove that the native picker has refreshed. The picker shows the change on its **next catalog fetch**, which is why the settings page reports a deferred refresh rather than a confirmed update. If a newly saved model is missing, reopen or refresh the model list and check that the model and provider are enabled before changing the YAML.

## Credentials, files, and backups

| File or component | Contents and behavior |
| --- | --- |
| `providers.yaml` | Provider cards and routing. No API keys or private headers; exports omit saved secrets. |
| `provider_credentials.json` | Encrypted provider keys and private headers, keyed by provider UUID. Deleting a provider removes its entry. |
| `custom_models.json` | Legacy models used by the IDE adapter, the legacy browser manager and the migration source. It is not rewritten by ordinary YAML saves. |
| `custom_model_identities.json`, `provider_legacy_aliases.json` | Native identity assignments and retired selector spellings. A selector stops being published when a model's ID, effort set or enabled state changes; the previous spelling is recorded here so an earlier selection keeps resolving to the same record after a restart. Keep them with the model configuration when you move or back up a data directory. |
| `.model-credentials-key` | Local AES-256-GCM key used when OS-backed storage is unavailable. Anyone who can read it can decrypt the local credentials. |
| `session_models/` | Encrypted per-session model choices (provider record, model record, effort). Endpoint, parameters, capabilities and credentials are read from the live configuration instead of being copied here. |

Use **Export** to share provider settings. Exported YAML contains no saved API key or private header; the receiving machine must enter its own credentials. Importing with UUIDs merges records and retains providers not present in the file; the replace mode lists what will be deleted. A credential that was encrypted by Electron's OS storage may not be decryptable by the plain Node IDE service, so re-enter it in that manager or use a separate data directory.

Back up the whole data directory, not only `providers.yaml`, if you need to preserve identities and credentials. Never put a real key in a YAML example, a bug report, a screenshot or a log excerpt. The local management URL contains a bearer token in its fragment; treat it as a secret.

## Diagnostics and recovery

Run the read-only doctor first. It checks the build closure, the legacy `custom_models.json` (when present) and the local proxy health; `--resources` adds an installation preflight. It does not validate `providers.yaml`, so a healthy report with only YAML configured is not evidence that the provider records are complete.

| Need | Command |
| --- | --- |
| Check the build, model configuration and local services | `npm run doctor` |
| Get the same report as JSON | `npm run doctor -- --json` |
| Check an explicit installation without changing it | `npm run patch:check -- --resources "/path/to/Resources"` |
| Reapply the addon to a supported installation | `npm run doctor:repair -- --resources "/path/to/Resources"` |
| Restore this installer's backup | `npm run patch:restore -- --resources "/path/to/Resources"` |
| Inspect a Windows installation before updating | `node scripts/update-preflight.mjs check --resources "C:\path\to\Antigravity\resources" --json` |
| Restore managed changes and stop the owned proxy before updating | `node scripts/update-preflight.mjs prepare --resources "C:\path\to\Antigravity\resources"` |

Close the app before repair or restore. Restore refuses to overwrite files changed by a later upstream update; it does not install an arbitrary older release. A successful restore removes the restore data, and the next deployment keeps only the backup for the version that is installed.

| Symptom | Start here |
| --- | --- |
| Installer reports `NOT_SUPPORTED` or `UNSUPPORTED_RUNTIME` | Confirm the standalone app and the recognized layout in [compatibility](docs/compatibility.md). Do not copy the IDE's files into the desktop app. |
| Black screen after an app update | Follow [startup recovery](docs/compatibility.md#black-screen-after-an-update); do not restore an arbitrary older archive. |
| A saved model is missing from the picker | Confirm the provider and model are enabled, then let the picker fetch its catalog again. A save is not a confirmed native refresh. |
| Provider returns 401, 403 or 404 | Check the key, account access or region, the base URL path and the exact upstream model ID. A successful connection test does not prove generation quota. |
| Port 50999 is occupied | A binary-patched Windows install or the IDE service may need that fixed port. Stop the owning service or choose a supported port; do not kill a process merely because it holds the port. |
| TLS connection fails | Check the endpoint certificate and the system trust store. The addon does not disable certificate validation. |

More detail: [compatibility and recovery](docs/compatibility.md), [provider setup](docs/providers.md), [legacy configuration reference](docs/configuration.md) and [IDE setup](docs/ide.md).

## Development

```sh
npm ci --ignore-scripts
npm run build
npm test
npm run lint
npm run format:check
npm run test:integration
```

Source is TypeScript in `src/`; the compiled `dist/` directory is tracked because the installer deploys it. A source change is not complete until `npm run build` regenerates the matching output. The deployment closure is checked by `doctor` and by `scripts/deploy.mjs`, so a new runtime module must be added to `REQUIRED_BUILD_FILES`. See [AGENTS.md](AGENTS.md) for the architecture, invariants and test boundaries that apply to changes in this repository.

CI runs on Windows, macOS and Linux with local provider fixtures, generated ASAR packages and a mock upstream. It does not log in to Google, use live provider credentials, or validate every future Antigravity release. The integration smoke test still seeds legacy `custom_models.json`, so it does not exercise the YAML provider path end to end. A clean build and a passing fixture suite are not a substitute for checking the actual application when a change affects the installed runtime.

Pull requests are welcome. For a reproducible bug, include the app type and version, the operating system, the installer or IDE status output, and the first relevant log line. Remove API keys, authorization headers and private prompts before posting.

## Documentation

| Guide | What it covers |
| --- | --- |
| [Configuration reference](docs/configuration.md) | Legacy JSON fields and Google account pools, retained for existing installations and the IDE; the YAML workflow above is the current desktop path. |
| [Providers and model catalogs](docs/providers.md) | Presets, endpoints, discovery and account requirements. |
| [Compatibility and recovery](docs/compatibility.md) | Supported layouts, updates, backups, the Windows endpoint patch and troubleshooting. |
| [IDE setup](docs/ide.md) | Settings adapter, managed launch, browser manager and MCP delegation. |
| [Standalone TUI installer](docs/tui.md) | Clickable cross-platform TUI, Bun single-file binary builds, uninstall/restore, and YAML/bundle data import & export. |
| [VS Code extension](docs/vscode.md) | The environment-variable route and its limits. |
| [Changelog](CHANGELOG.md) | Current changes and historical release notes. |
| [Repository guide](AGENTS.md) | Architecture, invariants and contributor commands. |

## License and credits

[Apache License 2.0](LICENSE).

Antigravity logo from [Google's official press assets](https://antigravity.google/press).

Maintained by **[vahapogut](https://github.com/vahapogut)** · [LinkedIn](https://www.linkedin.com/in/abdulvahap-ogut-343992398/).

<p align="center"><a href="#what-this-repository-is">Back to top</a></p>
