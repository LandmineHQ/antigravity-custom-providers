# Repository Guide (`AGENTS.md`)

Orientation and engineering invariants for maintainers and coding agents. User-facing guides live in [README.md](README.md) and the VitePress site under `docs-site/`.

## 1. Scope & Layout

This repository is a **local addon for an already installed Antigravity** (not a standalone Electron app). It has four top-level surfaces:

| Directory | Runtime / Output | Responsibility |
| --- | --- | --- |
| `src/` → `dist/` | CommonJS (`tsc`), tracked in git | Addon modules injected into Antigravity's `app.asar` (`dist/modelPatch/`) and used by the loopback proxy / IDE service. Every source edit requires `npm run build`. |
| `tui/` | TypeScript compiled via Bun (`bun build --compile`) | Cross-platform clickable TUI installer, uninstaller, diagnostics, and YAML/bundle data manager. Packaged into single-file binaries under `release/` (gitignored) with embedded `dist/` + `yaml` runtime. |
| `scripts/` | Node ESM (`.mjs`) | Operational scripts: transactional patcher (`deploy.mjs`, `runtime-patch.mjs`, `language-server-binary-patch.mjs`, `macos-clone.mjs`), diagnostics (`doctor.mjs`, `update-preflight.mjs`), IDE/service launchers (`ide.mjs`, `desktop-service.mjs`, `ide-mcp.mjs`, `model-delegation-mcp.mjs`), binary build & smoke verification (`build-tui.mjs`, `verify-tui-binary.mjs`, `integration-smoke.mjs`). |
| `docs-site/` | VitePress (isolated `docs-site/package.json`) | Documentation site deployed to GitHub Pages (`https://landminehq.github.io/antigravity-custom-providers/`). Shared dual-theme SVGs live in `docs-site/public/assets/svg/`. |

### Core `src/` Architecture

| Area | Main files | Responsibility |
| --- | --- | --- |
| Desktop injection | `desktop.ts`, `customIpc.ts`, `customPreload.ts`, `contextUsagePreload.ts` | Register addon-only IPC channels and mount the provider/model panel inside Settings without altering vendor bridges. |
| YAML schema & store | `providerConfig.ts`, `providerConfigStore.ts`, `providerConfigMerge.ts` | Strict YAML 1.2 (`schemaVersion: 1`), four wire protocols, UUID `recordId`s, free-form `reasoningEfforts`, atomic writes, CAS/revision checks, directory watcher, last-valid snapshot retention, UUID three-way merge. |
| Credentials | `providerCredentials.ts`, `cryptoStore.ts` | Host-only encrypted API keys & private headers keyed by provider UUID (`safeStorage` when available, else local AES-256-GCM). |
| Service & UI | `providerService.ts`, `providerMigration.ts`, `providerIdentityMigration.ts`, `providerManagement.ts`, `providerManagerUi.ts` | Transactional publication of YAML/credentials/identity files, legacy migration preview/confirm, YAML import/export, browser-safe Chinese management UI (no Node APIs). |
| Routing & catalog | `providerRuntime.ts`, `sessionModelSnapshots.ts`, `providerNativeCatalog.ts`, `providerNativeSelection.ts`, `modelIdentity.ts` | Live config resolution per request, session choice persistence (provider/model/effort only), stable native catalog IDs and explicit `nativeRoles` publication. |
| Proxy & protocols | `proxy.ts`, `proxy/registry.ts`, `proxy/translators/*`, `proxy/customRequest.ts` | Loopback inference proxy, native catalog interception, translation for `openai-completions`, `openai-responses`, `anthropic-messages`, `google-generative-ai`, streaming, tools, images, reasoning, same-model retries, circuit breaking. |
| Legacy & IDE | `modelStore.ts`, `modelManagement.ts`, `nativeModelRedirects.ts`, `standaloneService.ts`, `browserLauncher.ts` | Legacy `custom_models.json` compatibility (migration source + IDE adapter) and authenticated loopback browser manager. |

`proxy.ts` activates YAML mode once `providers.yaml` exists in the data directory (`~/.gemini/antigravity` by default, or `--data-dir`); until migrated, legacy `custom_models.json` continues serving existing installs and the IDE adapter.

## 2. Non-Negotiable Invariants

### Installation & Patching
- Inspect vendor JS without executing it (TypeScript AST + `vm.Script`). Refuse unknown anchors, unexpected spreads, endpoint overrides, or symlinks instead of guessing.
- The standalone patch surface is **strictly three hooks**: `app.whenReady()` in `dist/main.js`, `startLanguageServer` endpoint args in `dist/languageServer.js`, and the append in `dist/preload.js`. Do not patch minified frontend bundles or add `--web_bundle_path`.
- Preserve vendor runtime, IPC, WSL/remote paths, auth, and TLS verification. Custom-model routing is local-only.
- Every deployed runtime module must be listed in `REQUIRED_BUILD_FILES` in `scripts/deploy.mjs`. Keep apply, reapply, restore, and rollback covered in `src/__tests__/deployment.test.ts` and `runtime-patch.test.ts`.
- Any `.mjs` script imported by `tui/` must guard its CLI block with `path.basename(fileURLToPath(import.meta.url)) === '<script>.mjs'` so Bun single-file bundling never triggers it on import.
- Never run a real deployment, restore, or `--patch-language-server` against a user's live installation without explicit authorization, and never kill running Antigravity processes.

### Configuration, Routing & Sessions
- Reference providers/models exclusively by stable UUID (`recordId`), never by provider key, display name, or upstream model ID (duplicate upstream IDs within one provider are valid).
- Preserve CAS/revision checks, per-provider three-way merge, atomic writes, watcher, and last-valid snapshot retention on invalid external edits.
- Cross-model fallback is removed; never add fallback chains or fallback UI. Same-model retries (`maxRetries`) are allowed only before any output is forwarded.
- Reasoning selector keys match `[a-z0-9][a-z0-9_-]{0,31}` with literal wire values (`false` = no selector; `null`/empty = omit parameter). Models join Orchestrator/Executor only via explicit `nativeRoles`.
- Requests resolve from their own published selector (never infer from prompt text, global recency, or ancestor cascades). A running session stores only its choice (provider UUID, model UUID, effort); endpoints, parameters, capabilities, and credentials are read live on every request.

### Secrets & Host Boundaries
- Keep secrets host-side (`providerCredentials.ts` is the sole owner). Catalog responses, browser state, YAML exports, portable data bundles, diagnostics, and logs must never contain API keys, private headers, or management tokens.
- Deleting a provider deletes its credential entry. Unreadable credentials must be reported for re-entry, never replaced with a plaintext fallback. `apiKeyEnv` is read at request time only when no saved key exists.
- Keep loopback Host/Origin checks, bearer/one-time-code auth, bounded request bodies, and no cross-origin access.

## 3. Change Routing

- **New provider/model field**: `providerConfig.ts` → `providerConfigStore.ts` / `providerService.ts` → `providerRuntime.ts` & catalog projection → `providerManagerUi.ts` + round-trip test.
- **New wire protocol**: `PROVIDER_APIS` → `proxy/registry.ts` → `proxy/translators/` + streaming/tools/images/usage/error tests.
- **Deployment / patcher change**: update `scripts/runtime-patch.mjs` and `scripts/deploy.mjs` together + synthetic ASAR tests; keep `tui/installer.ts` aligned.
- **TUI change**: edit under `tui/` (never pollute `src/` or `dist/`), keep `tui/tsconfig.json` clean, add/update `src/__tests__/tui-*.test.ts`, and verify with `scripts/build-tui.mjs` + `scripts/verify-tui-binary.mjs`.
- **Docs site change**: edit under `docs-site/` (keep shared SVGs in `docs-site/public/assets/svg/`), build with `npm run docs:build`.
- **UI transport neutrality**: `src/providerManagerUi.ts` must remain browser-safe (only call `storage:providers-*` via injected `invoke`, keep UI strings Chinese).

## 4. Commands, CI & Test Boundaries

Requires Node `>=22.12.0` (CI uses Node 24) and Bun `1.4.4` (for TUI binary compilation). Install with `npm ci --ignore-scripts`.

```sh
npm run build                        # Compile src/ -> dist/ (tracked; CI verifies clean diff)
npx tsc -p tui/tsconfig.json         # Typecheck standalone TUI source
npx vitest run --maxWorkers=2        # Full unit + synthetic ASAR test suite (limit workers to avoid I/O timeouts)
npm run lint                         # ESLint on src/**/*.ts (existing warnings are non-fatal)
npm run test:integration             # Local mock-provider proxy smoke test
npm run doctor -- --json             # Read-only health check
npm run tui                          # Launch clickable TUI from source via Bun
npm run build:tui                    # Compile standalone TUI binary for current OS -> release/<target>/
npm run build:tui:all                # Cross-compile all 7 targets (Win/Linux glibc+musl/macOS)
node scripts/verify-tui-binary.mjs --exe release/windows-x64/antigravity-add-model.exe
npm run docs:build                   # Build VitePress docs site -> docs-site/.vitepress/dist/
```

### Workflows
- `.github/workflows/ci.yml`: build-once pipeline — one `dist/` build with a sha256 fingerprint, a 3-OS Node 24 test/lint/integration matrix that also asserts `git diff --exit-code -- dist`, and a 7-target native Bun binary matrix that consumes that dist artifact, smoke-tests each binary and uploads `build-metadata.json`. Runs on `main` pushes, PRs and dispatch only; `summary` fails the workflow when any stage is not `success`.
- `.github/workflows/release.yml`: publishing only, never compiles. Resolves the successful `ci` run for the tagged commit via `.github/scripts/resolve-ci-run.mjs` (one lookup, no polling), downloads that run's artifacts, verifies commit/run/platform/version/sha256 from `build-metadata.json`, packages `.zip` / `.tar.gz` (no SHA256SUMS), refuses to overwrite an existing release, then creates it with the download table. Tag pushes publish a normal release; `prerelease` is an explicit manual choice.
- `.github/workflows/deploy-docs.yml`: VitePress build and GitHub Pages deployment for `docs-site/`.

### Test Rules & Boundaries
- `src/__tests__/setup-state-home.ts` isolates `ANTIGRAVITY_ADDON_STATE_DIR` per test file; tests touching model/credential dirs must still pass explicit temporary directories and clean them up. JSDOM tests declare `// @vitest-environment jsdom`.
- Do not run `npm run format` repo-wide (mixed Windows line endings); preserve existing line endings in edited files.
- Automated tests use synthetic ASAR archives, mock providers, and virtual terminals. Live Antigravity GUI behavior, real provider credentials, and future vendor releases remain outside CI — state that boundary when reporting verification.
