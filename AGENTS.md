# Repository guide for maintainers and agents

This file records the current shape of the repository after the provider/YAML refactor. It is an orientation and a set of constraints, not a product manual; user-facing instructions live in [README.md](README.md).

## Project scope

The repository is a **local addon for an already installed Antigravity**. It injects provider/model management, a loopback model proxy and optional IDE support into the vendor runtime. It is not a standalone Electron application:

- `package.json` has no `main` field and no `electron` dependency. The inherited shell (`src/main.ts`, `preload.ts`, tray, menu, updater, storage, loading overlay, `ideInstall/*`) was removed in `420d3be`; do not reintroduce it.
- Source is TypeScript under `src/`, compiled to CommonJS in `dist/`. `dist/` is tracked because the installer deploys it; a source change is not complete until `npm run build` regenerates the matching output.
- Operational scripts are Node ESM under `scripts/` (`deploy.mjs`, `doctor.mjs`, `update-preflight.mjs`, `ide.mjs`, `desktop-service.mjs`, `ide-mcp.mjs`, `model-delegation-mcp.mjs`, `workers-ai.mjs`, `integration-smoke.mjs`). They inspect or patch an installation; they do not import the addon at build time.
- `src/providerManagerUi.ts` is intentionally browser-safe (no Node APIs). Its strings are currently Chinese; the root README remains English. Keep new UI text consistent with the existing panel until a localization change is explicitly requested.

## Current architecture

| Area | Main files | Responsibility |
| --- | --- | --- |
| Desktop injection | `desktop.ts`, `customIpc.ts`, `customPreload.ts`, `contextUsagePreload.ts` | Install addon-owned IPC handlers and mount the provider/model UI inside the vendor Settings surface. `customIpc.ts` registers only addon channels and leaves vendor bridges intact. |
| YAML model | `providerConfig.ts` | Strict YAML 1.2 parsing/serialization, `schemaVersion: 1`, four protocol identifiers, stable provider/model `recordId` UUIDs, free-form `reasoningEfforts`, routing types, diagnostics. No I/O. |
| YAML persistence | `providerConfigStore.ts`, `providerConfigMerge.ts` | Atomic replacement, revision/CAS, directory watcher, last-valid snapshot on failed external edits, UUID-based three-way merge for one provider card. |
| Credentials | `providerCredentials.ts`, `cryptoStore.ts` | Host-only encrypted API keys and private headers keyed by provider UUID. OS `safeStorage` when available, otherwise local AES-256-GCM with a per-directory key. |
| Migration and exchange | `providerMigration.ts`, `providerIdentityMigration.ts`, `providerService.ts` | Preview/confirm legacy JSON migration, frozen import/export plans, transactional publication of YAML, credentials and identity files. |
| Management UI | `providerManagement.ts`, `providerManagerUi.ts` | Bind host adapters to the browser-safe manager; provider list, per-card drafts, discovery, migration/import previews, conflict rebase. |
| Runtime routing | `providerRuntime.ts`, `sessionModelSnapshots.ts` | Resolve published selectors to records, combine session mirrors with internal-request rules, attach credentials immediately before dispatch, expose diagnostics. |
| Native catalog | `providerNativeCatalog.ts`, `providerNativeSelection.ts`, `modelIdentity.ts` | Build readable model variants and effort families, allocate stable native identities, publish Orchestrator/Executor roles, associate a selection boundary with a cascade. |
| Proxy and protocols | `proxy.ts`, `proxy/registry.ts`, `proxy/translators/*`, `proxy/customRequest.ts` | Loopback inference proxy, native catalog interception, OpenAI Chat Completions / OpenAI Responses / Anthropic Messages / Google Generative AI translation, streaming, tools, images, reasoning, retries and same-model circuit breaking. |
| Legacy compatibility | `modelStore.ts`, `modelManagement.ts`, `nativeModelRedirects.ts`, `googleAccounts.ts` and related Google pool modules | Existing `custom_models.json`, Google Cloud Code account pools and the IDE adapter's saved-model path. Kept for migration and IDE support, not the primary desktop workflow. |
| Standalone service and IDE | `standaloneService.ts`, `browserLauncher.ts`, `scripts/ide.mjs`, `scripts/desktop-service.mjs` | Authenticated loopback browser manager used by the IDE adapter and `proxy:start`; settings adapter, managed launch, status and restore. |
| Deployment | `scripts/deploy.mjs`, `scripts/runtime-patch.mjs`, `scripts/language-server-binary-patch.mjs`, `scripts/macos-clone.mjs`, `scripts/update-preflight.mjs` | Preflight, three-hook patch, build closure, backup/rollback, restore, optional Windows endpoint patch and macOS clone. |

Two modes coexist by design. `proxy.ts` activates YAML only when `providers.yaml` exists in the data directory (or a prior YAML state was observed in this process); until a confirmed migration, legacy `custom_models.json` continues to serve existing installations and the IDE adapter. The desktop data directory defaults to `~/.gemini/antigravity`; the IDE service accepts `--data-dir` and must use one directory consistently for proxy, launcher and MCP.

## Non-negotiable invariants

### Installation and patching

- Inspect vendor JavaScript without executing it (TypeScript AST and `vm.Script` syntax checks). Refuse unknown anchors, argument spreads, endpoint overrides or linked paths instead of guessing.
- The standalone patch surface is exactly three extension points: `app.whenReady()` in `dist/main.js`, `startLanguageServer` endpoint arguments in `dist/languageServer.js`, and the preload append in `dist/preload.js`. Do not reintroduce minified frontend anchors, `--web_bundle_path`, or a replacement web bundle.
- Deployment must preserve vendor runtime, IPC, WSL/remote launch paths, authentication and TLS behavior. Custom-model routing is local-only; do not claim it for WSL sessions.
- Changing a deployed module requires updating `REQUIRED_BUILD_FILES` in `scripts/deploy.mjs`. Keep apply, reapply, restore and rollback covered by `src/__tests__/deployment.test.ts` and `runtime-patch.test.ts`.
- A real deployment, restore or `--patch-language-server` changes a user's installation. Do it only with explicit authorization, never as part of a documentation or test pass.

### Configuration and identity

- References use stable UUIDs (`recordId`), never display names, provider keys or upstream model IDs. Provider keys and upstream IDs are editable; duplicate upstream IDs inside one provider are valid.
- Preserve CAS/revision checks, per-provider three-way merge, atomic writes and the directory watcher. A failed external YAML edit must leave the last valid snapshot visible with a diagnostic, not erase it.
- Valid deletions or disabled records are diagnostics. Do not roll back the whole configuration because a referenced model became unavailable; do not silently repair a dangling routing target except where `providerConfigStore.ts` explicitly reconciles a deleted concrete rule.
- Schema additions must round-trip through `normalizeProviderConfig`, `serializeProviderConfig` and `validateProviderConfig`, and must preserve unknown non-secret fields.
- Cross-model fallback is removed. Do not add fallback chains, a second provider attempt, or a fallback UI. Same-model retries (`maxRetries`) are supported; retry only before any model output has been forwarded.
- Reasoning selector keys are user-defined and must match `[a-z0-9][a-z0-9_-]{0,31}`; the value is the literal wire spelling. `false` means the model declares no selector; a `null`/empty value means omit the parameter, not that the upstream disables reasoning.
- Models do not join Orchestrator/Executor by inference. Only `nativeRoles` opts in, and unavailable/effectively disabled variants must remain diagnosable.

### Secrets and host boundaries

- Secrets stay host-side. The provider catalog, browser state, YAML exports and logs must not contain saved API keys or private headers. Keep `providerCredentials.ts` as the only owner of provider secrets.
- Deleting a provider deletes its credential entry. A credential that cannot be decrypted is reported and must be re-entered, never guessed or replaced by a plaintext fallback.
- `apiKeyEnv` is only a fallback when no saved key exists; read the environment at request time, not at configuration load.
- Keep loopback Host/Origin checks, bearer/one-time-code management authentication, bounded request bodies and no cross-origin browser access. Do not log management tokens or provider response bodies.
- The browser manager is not Remote Control. Do not describe an authenticated local page as remote-page support.

### Model selection and sessions

- Requests resolve from their own published selector. The frontend selection witness was removed with the frontend patch; do not restore a "selection acknowledged" requirement or infer a selection from prompt text, a model name, a global recent conversation, or a parent/root cascade.
- Internal/auxiliary requests use the latest routing rules; a user-selected session keeps only its choice (provider record, model record, effort). Endpoint, protocol, upstream ID, parameters, capabilities and credentials are all read from the current configuration on every request, so an edit reaches a running session; deleting the provider or model, disabling either, or removing the recorded effort is a named error. Legacy files that still carry the old provider/model copies load, and those copies are ignored.
- `ProviderNativeSelectionHost` remains in the runtime and its tests, but no production module records a local pick after `d1a46c0`. An unwitnessed root cascade may adopt its own selector; do not treat that fallback as proof of which model the user picked. When provenance is unresolved, fail explicitly or leave the vendor path intact, and do not borrow an ancestor's mirror for an unrelated descendant cascade.
- Treat `docs/model-refactor-implementation.zh.md` (2026-12-02) as a historical baseline. Its descriptions of native in-place refresh and host-confirmed selection were superseded by `d1a46c0`; the current source, the proxy comment at `src/proxy.ts` and the tests decide behavior.

## Change routing

- A new provider field: `providerConfig.ts` → `providerConfigStore.ts` / `providerService.ts` → `providerRuntime.ts` and catalog projection → `providerManagerUi.ts`, with a migration/default and a round-trip test.
- A new wire protocol: add it to `PROVIDER_APIS`, extend `proxy/registry.ts` and a translator under `proxy/translators/`, then cover streaming, tools, images, usage and error paths in `src/__tests__/`.
- A native catalog or identity change: start from `providerNativeCatalog.ts` and `providerNativeSelection.ts`; preserve readable IDs, stable UUID families, reserved identities of deleted models and explicit role publication.
- A deployment change: change the planner and `deploy.mjs` together, then run synthetic ASAR/fixture tests. Never make a test depend on the developer's installed Antigravity.
- UI changes must stay transport-neutral: call the `storage:providers-*` actions through the injected `invoke`, not Node APIs. Keep dirty drafts and secrets in the page, and rebase conflicts rather than overwriting another client's fields.
- Do not weaken or delete an assertion to make a regression pass. If a behavior is intentionally retired, update the test and record why in the change description.

## Tests and checks

Use Node `>=22.12.0` (the `engines` floor; CI uses Node 24). Install with `npm ci --ignore-scripts` so package lifecycle scripts do not run.

```sh
npm run build          # tsc -> dist, which is committed
npm test               # vitest, src/__tests__/**/*.test.ts
npm run lint           # eslint; existing warnings are not failures
npm run test:integration
node --check scripts/deploy.mjs
npm run doctor -- --json
```

CI (`.github/workflows/ci.yml`) runs build, `node --check`, unit/fixture deployment tests with a dead proxy environment, lint, integration smoke and `git diff --exit-code -- dist` on Ubuntu, macOS and Windows. `npm run format:check` is not a CI gate: on a Windows checkout with `core.autocrlf=true` and historical mixed line endings it reports many existing files as unformatted. Do not run `npm run format` repository-wide as a drive-by change; format only the file you touched and preserve its existing line endings. The smoke test uses a local mock provider and synthetic legacy configuration; it does not prove YAML provider behavior, live provider access or Google account access.

Test rules:

- `src/__tests__/setup-state-home.ts` gives every test file a temporary `ANTIGRAVITY_ADDON_STATE_DIR`; it does not isolate your real home. Tests that touch model or credential directories must pass an explicit temporary directory and remove it.
- JSDOM tests declare `// @vitest-environment jsdom` in the file.
- A full run at unlimited concurrency has previously timed out packaging/restore/extraction cases. Rerun with `npx vitest run --maxWorkers=2`; do not raise timeouts or skip failures to hide the problem.
- Deployment tests use generated ASAR archives and Electron stubs. Live installation, real provider credentials, GUI behavior and every future Antigravity version remain outside CI. State that boundary when reporting verification.

## Documentation boundaries

- `README.md` is the current English user guide. `README_zh.md` is the Simplified Chinese guide and may lag behind the English page after the refactor; do not claim that it is synchronized when it is not.
- `docs/compatibility.md`, `docs/ide.md`, `docs/vscode.md` and `docs/providers.md` describe installation and provider behavior; verify their claims against the current code before repeating them in a new document.
- `CHANGELOG.md` entries retain the wording of their release. Older `Unreleased` sections may describe features that were later removed; read them chronologically, not as current guarantees.
- When a statement depends on a live Antigravity build, fixtures, or a local mock, say which one. A successful build or unit suite is not evidence that a model generates in the real application.
