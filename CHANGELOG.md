# Changelog

Release history preserved from the project README. Historical entries describe the behavior of their release; see [compatibility and recovery](docs/compatibility.md) for current installation guidance.

### v2.0.7 — Standalone 2.42/2.43 compatibility, error passthrough, and Models tab mounting

- Restore custom models in Standalone 2.42 Remote Control. The 2.42 language server populates `remoteCascadeModelConfigOverride` by whitelisting local `clientModelConfigs` against AICode's `GET /v1alpha/remote:listAvailableModels`, disabling every custom placeholder as `not available for remote agents`. The local `startLanguageServer` hook now sets `AICODE_ENDPOINT_URL=http://localhost:<proxy-port>/__aicode` for local launches (and clears it before vendor WSL host-env inspection), and the proxy forwards `/__aicode/*` strictly to `https://aicode.googleapis.com` while appending active custom placeholder enums to `remote:listAvailableModels` responses (both YAML and legacy JSON modes) and streaming all other AICode paths through unchanged.
- Path-scoping `AICODE_ENDPOINT_URL` under `/__aicode` prevents the language server's `isAICodeRequestURL` / `matchesEndpointBaseURL` checks from misclassifying Cloud Code requests on the same loopback port as AICode traffic.
- Update native orchestrator/executor role suffix normalization (`nativeRoleCatalogId`) to Standalone 2.42's `/-(none|low|medium|high|xhigh|max)(?:-effort)?$/` pattern, and reserve `gemini-flash-worker-agy` alongside the coordinator/orchestrator IDs in `providerNativeCatalog.ts`.
- Document Standalone 2.42 Remote Control boundaries in [docs/native-orchestrator-2.42.zh.md](docs/native-orchestrator-2.42.zh.md) and [docs/compatibility.md](docs/compatibility.md): the split `Orchestrator (Neon)` / `Orchestrator (Carbon)` rows without a nested role submenu come from Google's hosted Remote Control web host capability config (`orchestratorModels: false`) and cannot be altered by a local patch, and AICode gRPC voice dictation shares `AICODE_ENDPOINT_URL` and is unavailable over the HTTP/1.1 proxy.
- Replace historical direct user-message images with a readable placeholder during automatic `checkpoint` requests to text-only models so a resumed conversation with historical attachments does not fail context summarization with HTTP 400; ordinary user turns still forward images to the model and its translators as before.
- Pass through bounded raw upstream error bodies on non-`cloudCode` failures (prefixed with `Upstream returned HTTP <status>: `, retaining schema/image/context hints) while redacting `sk-...`, `Bearer ...`, `model.apiKey`, and sensitive custom header values.
- Remove `checkpoint` from `AUXILIARY_PURPOSES` so automatic compaction follows the conversation's own selected model instead of redirecting native chats through `routing.defaultTarget` or auto-registering `gemini-*` rules in `providers.yaml`.
- Update `customPreload.ts` for Standalone 2.43's split `Models` / `Usage` Settings screens and localized dialog/headings: scope roots to `[data-testid="settings-main-scroller"]` (including `/settings-standalone`), detect the active `Models` pane via locale-independent markers (`#guidedModelSelection`, `#models-orchestrator-*`, `[data-testid="orchestrator-mode"]`, `[data-testid="api-keys-section"]`), localized headings, and active sidebar `aria-current="page"` state, observe `aria-current` mutations, and cleanly unmount on `Usage`.

### v2.0.6 — Upstream-owned context limits

- Remove proxy-side token estimation, implicit turn trimming, and local context-budget rejection. Antigravity's native checkpoint configuration remains responsible for automatic compaction, and the upstream provider remains the authority on real token limits; the proxy forwards the full conversation history without silently dropping turns or returning local `estimated input tokens` HTTP 400 errors.
- Keep configuration validation for positive `contextWindow`/`maxOutputTokens` limits and output smaller than context, and retain native checkpoint experiment advertisement.
- When an upstream provider rejects a request for a real context-length limit (HTTP 400/413/422), keep the original status, do not retry with altered history, and append a fixed action hint (`Compact this conversation in Antigravity, start a new conversation, or lower the configured output-token reserve.`) without echoing provider or session content.
- Remove obsolete `trimContext` budget-estimation tests and replace them with request-level checks across OpenAI, OpenAI Responses, Anthropic, and Google formats, plus upstream context-limit error tests.

### v2.0.5 — Wire-format input budgeting

- Estimate input tokens for OpenAI Responses requests from the actual translated payload (`input`, `instructions`, `tools`, `tool_choice`) rather than Gemini envelope metadata, and exclude output-control fields from the input budget. Wire tools and instructions remain counted, replay `encrypted_content` is counted, and images use the fixed per-image estimate instead of base64 length.
- Weight ASCII text at 3.5 bytes/token and non-ASCII Unicode bytes at 2 bytes/token, add small per-item/protocol allowances and a 2% ceiling. This addresses the systematic overestimate of the old `/3` divisor on English and code-heavy histories: in a logged request, the proxy estimated 618,080 input tokens while the last successful upstream prompt was 547,958 tokens, causing a local HTTP 400 before the provider received it. Genuine over-budget payloads still drop oldest complete turns or fail closed, and CJK/emoji content is not underestimated.
- Existing three-argument budget checks and other provider formats keep their prior calculations; malformed or missing declarations retain their previous fail-closed behavior.

### v2.0.4 — Large-context requests and Standalone 2.40

- Publish each custom model's declared context window through the native per-model checkpoint experiment instead of accepting the language server's built-in 256k limit. Derive the input budget from the declared window and output reserve without inferring unknown model limits; malformed values fail closed. Existing compaction effort and threshold settings retain their semantics.
- Budget context using the fields that the selected provider translator actually sends. OpenAI Responses history no longer charges discarded reasoning text, replay signatures or non-image attachment bytes against the input budget, which previously caused local HTTP 400 rejections and silently removed older turns well below the provider's real limit. Replayed encrypted reasoning remains counted once for the selected model; OpenAI Chat Completions, Anthropic and Google retain their respective wire behavior.
- Normalize Google thought signatures for native generations and custom Google providers: remove foreign replay tokens without mutating the stored history, preserve genuine Google signatures, and mark only the first unsigned imported tool call of a batch with Google's compatibility marker. This prevents cross-provider history from producing an invalid native tool-call request.
- Accept Standalone 2.40's optional `--http_server_port` launcher spread while retaining strict validation of the language-server startup arguments. Read-only preflight passes against the installed Windows 2.40.0 package; check, deployment and byte-identical restoration are covered by fixtures.
- Update `@electron/asar` to 4.3.4 and refresh the lockfile. Verified locally: TypeScript build, 2,429 tests (three existing skips), lint, integration smoke, deployment preflight and format-aware context-budget simulations.

### Unreleased — Build-once CI and artifact-driven releases

- CI now builds `dist/` exactly once, fingerprints it and publishes it as an artifact; the 7-platform binary matrix consumes that artifact with `--skip-dist-build` instead of rebuilding, so a release can no longer ship binaries compiled from a different tree than the one the tests ran against.
- Each binary job writes `build-metadata.json` (binary and dist sha256, commit, run id, platform, `ci-<sha>` version) and keeps its artifact for 90 days. The summary job now fails the workflow when any stage is not `success`, instead of leaving partially failed matrix jobs green.
- `release.yml` no longer compiles: it resolves the successful `ci` run for the tagged commit once via `.github/scripts/resolve-ci-run.mjs`, downloads that run's artifacts, verifies every metadata field and the shared dist fingerprint, and then creates the release. It refuses to overwrite an existing release, and a tag whose commit has no successful CI run fails immediately rather than building on its own.
- Tag pushes now always create a normal release: a hyphenated tag no longer implies `prerelease`, which is an explicit manual choice. The `draft` input was removed, matching the refuse-overwrite policy.
- CI triggers narrowed to `main` pushes, pull requests and dispatch, so version tags only start the publish workflow. `src/__tests__/release-pipeline.test.ts` pins the run-resolution contract (newest successful main push, no polling, manual run id, tag peeling).
- Release packages are staged in `$RUNNER_TEMP` instead of the repository's tracked `assets/` screenshot directory. The first run of the refactored workflow published v2.0.3 with those ten images attached; they were removed from the release and the staging path no longer overlaps any tracked path.
- Workflow actions moved to majors that run on Node 24, clearing the deprecated Node 20 runtime warning: `checkout@v5`, `setup-node@v5`, `upload-artifact@v6`, `download-artifact@v7`, `configure-pages@v6`, `upload-pages-artifact@v5`, `deploy-pages@v5`. `upload-artifact@v5` and `download-artifact@v6` still default to Node 20, which is why those two go one major further.

### Unreleased — Standalone 2.40 optional HTTP listener port

- Standalone 2.40 appends an optional `--http_server_port` through a second conditional spread in `baseLsArgs`, so `--check` refused it with `UNSUPPORTED_RUNTIME: dist/lsDefaults.js: unrecognized spread in baseLsArgs` before any file changed. The shared-defaults inspector now accepts exactly that option/flag pair and still refuses a renamed flag, a different option, a missing `String(...)` wrapper, a non-empty fallback branch and a repeated optional flag.
- Read-only preflight passes against the installed Windows 2.40.0 package. Check, deployment, reapplication and byte-identical restoration for this layout are covered by synthetic ASAR fixtures; the installed archive was not deployed, and GUI behavior on 2.40.0 is not verified.

### Unreleased — Standalone 2.39 Orchestrator compatibility

- Native effort groups now use the published readable model ID as their key. Desktop 2.39 joins each member by `${groupKey}-${thinkingSuffix}`; UUID group keys left readable variants outside every advertised group. Stable UUID identities and saved selector aliases are retained.
- Orchestrator/Executor role IDs follow the native suffix normalization on the complete published ID, including free-form efforts and model IDs ending in `-high` or similar suffixes. Families with overlapping normalized IDs are distinguished before publication so an opted-in model cannot grant a role to another record. Coordinator/orchestrator reserved IDs and existing UUID selector aliases are protected.
- Child generation accepts cascade labels in either the Cloud Code envelope or its nested request, with nested labels taking precedence. Planner and executor requests continue to resolve their own selectors; a disabled executor returns 503 without borrowing the parent's model.
- Static inspection and read-only hook validation cover the installed Windows 2.39.0 package; local regressions cover catalog membership, role eligibility, and streamed/non-streamed requests to distinct mock providers. See [the 2.39 analysis](docs/native-orchestrator-2.39.zh.md) for the new Default/Custom behavior and live verification boundary.

### Unreleased — Provider manager UI

- Saved providers now start collapsed: the manager no longer expands the first record on load, and adding a provider still opens the new draft for editing.
- Changing a routing mapping no longer rebuilds the page. `set-default`, `set-descendant-target`, `set-rule` and `delete-rule` update the card in place (a rule change rebuilds only that card), keep the chosen value, and revert the control on failure. The host's `storage:providers-changed` echo of a revision this page already applied is ignored instead of re-rendering.
- Full rebuilds (provider save, delete, external configuration change) restore the focused control and each scrollable ancestor's position, so a rebuild can no longer clamp the view to the top.

### Unreleased — Child-cascade native requests

- A native model request from a child cascade (the executor phase, a subagent or a swarm worker) matched no saved model and was forwarded to Google, so that turn spent Google quota even when the session and the native Executor dropdown used a saved provider model. `routing.descendantNativeTarget` now routes those requests to one saved model; `origin` remains the default, and an unavailable target returns HTTP 503 instead of falling back to Google. Root turns, witnessed native selections, published custom selectors and auxiliary purposes are unchanged.
- The proxy logs every routed descendant request and one bounded line per native model that is still forwarded, including whether the request carried a child-cascade label, so the policy can be verified without request bodies.
- Documented that in YAML provider mode `native_model_redirects.json` is only a migration input: generation mapping comes from `routing`, and the global default with per-source rules serves auxiliary purposes only. The previous section described the pre-YAML behavior as current.

### Unreleased — Discovery metadata

- **获取目录 (model discovery)** now keeps the provider catalog's context window, maximum output tokens, input modalities and reasoning advertisement, shows them beside each discovered model (`200k 上下文 · 64k 输出 · 图像 · 推理`), and pre-fills `contextWindow`, `maxTokens`, `input` and `supportsThinking` on the records applied from the directory. A field the user already set is never overwritten, manual records missing from the directory are still retained, and `reasoningEfforts` stays at its schema default: the catalog does not supply selector keys or literal wire values, so none are invented.

### Unreleased — Paused model diagnostics

- A model paused by the same-model circuit breaker answered HTTP 503 `No configured model is currently available.`, which reads as a missing model even though the model was configured and the failure was upstream. The response now names the model, the counted failures, the last bounded failure reason and the remaining delay, and carries `Retry-After`.
- Only transport failures and 5xx responses count toward the pause: a 4xx rejection (invalid schema, missing credential, 429 rate limit) no longer pauses the model, failures further apart than `failureWindowMs` (default 60 s) start a new count, and the default `failureThreshold` is 5 instead of 3. A burst of resets could previously pause every model of a provider for the whole cooldown.
- Each failed request now logs one bounded, redacted `[Proxy] Upstream failure:` line with the status, the failed attempt count and the reason. The underlying transport error used to be discarded, so a socket reset and an empty model list produced the same evidence in the log.

### Unreleased — Native generation rejects the reasoning signature this proxy invents

- A conversation that once ran on a saved provider and later used a native Google model failed with `400 INVALID_ARGUMENT` / `Corrupted thought signature.` (`INVALID_THOUGHT_SIGNATURE`). The `openai-responses` translator stores an opaque token in `thoughtSignature` so it can replay its own reasoning item to that provider; the cascade keeps that token in the transcript, and Google rejects it because it did not issue it — the same conversation on the saved provider was fine, which made the failure look model-specific. A native generation now removes those tokens (and a part left with nothing else) on its way to Google, while the reasoning text and tool calls stay. Provider-side replay is unchanged.

### Unreleased — Retired selectors survive a restart

- Editing a model record's upstream `id` keeps the record (its `recordId` is the identity that credentials, routing targets and selections reference) but publishes a new readable selector. The previous spelling was only remembered in memory, so a conversation selected before the change resolved through the retired alias until the proxy restarted and then failed. The previous spelling is now written to `provider_legacy_aliases.json`, so an earlier selection keeps resolving to the same record and picks up the new upstream ID across restarts. The file stays bounded (256 spellings) and a corrupt file is left untouched instead of being overwritten.

### Unreleased — Long provider turns keep their attempt budget

- An executor turn routed to a saved provider carries the whole conversation plus tool schemas; the provider keeps the stream open with keep-alive events while it processes the prompt, so no content had been emitted when the 120 s per-attempt budget expired. Destroying the request surfaced as `ECONNRESET: aborted` and was reported as HTTP 502 `Upstream connection failed.` with no retry left, which read like a broken provider.
- The budget now measures only the wait for the first produced part (default 600 s). Once a part has been forwarded, the clock no longer ends the attempt: a compaction that streams for nine minutes, or any long answer, continues until it finishes, stalls past `idleTimeout`, or the client cancels. A silent provider is reported as `Upstream produced no output within Ns.`; an idle one as `Upstream idle timeout.` (both 504) instead of the reset their own destroy produces.

### Unreleased — Sessions follow the current provider settings

- A session kept a full copy of the provider and model it selected, so an endpoint, protocol, upstream-ID or parameter edit never reached an existing conversation. After a provider's `baseURL` was switched, that conversation kept calling the old endpoint while the newly saved key was sent with it, and the old host answered `401 Invalid or missing API key`; a conversation created after the change worked, which made the failure look model-specific.
- A session now records only its choice: provider record, model record and reasoning effort. Endpoint, protocol, upstream ID, parameters, capabilities and credentials are read from the current configuration on every request, so editing a provider or a model — including `baseURL`, API format and the upstream ID — reaches conversations that are already running. Deleting the provider or model, disabling either, or removing the recorded effort now fails with a named error instead of silently reusing a stale copy. Session files written by the previous build still load; the copies they contain are ignored.

### Unreleased — Orchestrator and Executor dropdowns (opt-in)

- A saved model can opt into Antigravity's native **Orchestrator Model** and **Executor Model** dropdowns with `nativeRoles` (`orchestrator`, `executor` or both), set under **Advanced settings** or in JSON. It is off by default (#75, #80).
- With at least one opted-in model, the proxy adds those models' catalog IDs to the `orchestrator-model-roles` experiment flag in `/v1internal:listExperiments`, on the same route as the model catalog. Nothing else in the response changes, and an unexpected response passes through as is. Without an opted-in model the request is forwarded untouched and no identities are allocated.
- Accounts that Google routes to AICode read experiment flags from `aicode.googleapis.com`, which the proxy cannot reach, so the merged roles were silently dropped and both local and Remote Control dropdowns stayed on the official models. When custom roles are actually added, the proxy now sets the `use-aicode-mendel` flag to `false` in that same response so the language server keeps using the Cloud Code Mendel source; no other flag, route or license flow changes.
- Verified live on an AICode-routed standalone 2.37.0: the model appears in the local and the Remote Control Orchestrator dropdown.
- Published model IDs now derive from the model ID instead of a random UUID (`DeepSeek-V4.1-Flash-max`), because the swarm board and subagent rows print the raw ID: they used to show `custom-9d20a327-…-max`. The stable UUID family, identity enums and the old `custom-<uuid>[-effort]` alias all keep resolving, so existing selections survive, and a renamed model's previous ID is still recognized within a process.
- An inherited subagent model failed with `401 Upstream returned HTTP 401`. A routed subagent request makes the transport swap in a model from the dispatch list, and that list came from `loadCustomModels()`, whose catalog entries deliberately carry no secret, so the request left without an `Authorization` header. `loadDispatchModels()` now attaches the provider key for the transport and for MCP delegation, and the transport warns when a keyless dispatch still happens. Verified live: an `inherit` subagent returned `9+9=18` after four consecutive failures.
- A Remote Control turn then failed with `503 Native session selection was not acknowledged`, because that page never runs the local preload relay that witnesses a pick. A root cascade now adopts its own selector into the session mirror, so remote turns run against the chosen provider; descendant cascades still refuse to borrow an ancestor mirror. Verified live: two consecutive remote turns answered through Kimi, the second through the persisted mirror.
- The addon no longer patches the language server's embedded web UI. `scripts/native-frontend-patch.mjs`, `scripts/native-selection-patch.mjs`, the `--web_bundle_path` swap and the `native-web-bundle.zip` are gone, so an Antigravity update never needs minified frontend anchors re-verified: the patch surface is back to `app.whenReady()`, `startLanguageServer` and the preload append, which survived earlier upgrades.
- Consequences, stated plainly: the picker shows a saved model on its next catalog fetch instead of updating in place, and there is no host-side proof of which model a conversation selected. Requests resolve from their own published selector, as in the original version-agnostic integration. Orchestrator/Executor roles keep working because the proxy lists every variant ID in the `orchestrator-model-roles` flag, which the native filter matches after stripping the effort suffix.

### Unreleased — Repository cleanup

- Removed the unused Electron shell the fork inherited from the upstream repository: `src/main.ts`, `preload.ts`, `ipcHandlers.ts`, `utils.ts`, `tray.ts`, `menu.ts`, `updater.ts`, `storage.ts`, `loadingOverlay.ts`, `customScheme.ts`, `languageServer.ts`, `paths.ts`, `constants.ts`, `keybindings.ts`, `services/settingsService.ts` and `ideInstall/*`, plus their compiled output and the tray icons. The package has no `electron` dependency and no `main` field any more, so none of it was reachable: the addon runs inside the installed app's main, language server and preload.
- Kept everything the current entry points reach: the proxy and provider runtime, the desktop/preload bridges, the legacy JSON model path used by the IDE adapter and migration, the CLI service (`proxy:start`), the MCP delegation bridge, the Cloudflare wizard and the doctor/preflight tools.
- CI no longer runs the `gateway:*` scripts that this branch had already deleted.
- Verified after removal: build clean, 82 test files / 2260 passed, `doctor` reports the addon build complete and the proxy health endpoint answering, and the integration smoke passes. IDE support is unchanged: `scripts/ide.mjs` still drives the adapter, it simply reports `IDE_NOT_FOUND` on this machine because no VS Code-based Antigravity IDE is installed.

### Unreleased — Provider manager list layout

- The provider manager is now a plain list instead of a sidebar plus a single form: one row per provider with **编辑** and **删除**, an inline expanded form for the edited provider, and **添加 Provider** as the last row. The panel no longer adds its own horizontal padding, so its content lines up with the surrounding native settings column.
- Reasoning levels are free-form key/value pairs, matching DSH: any number of selector keys, each mapping to its own upstream value, with `off`/`minimal`/`low`/`medium`/`high`/`xhigh`/`max` offered as presets. A key is lowercase letters, digits, `-` or `_` (max 32); an empty value means the request omits the reasoning field. Keys are no longer restricted to the seven presets, in the configuration schema, the routing validators, the migration path and the native catalog labels.
- Verified in the running app: the list renders the single configured provider with 编辑/删除, the add row sits below it, the expanded editor shows the configured `high`/`low` rows plus preset chips, and the panel's left edge matches the native content edge (488 px) with `padding: 0` on the addon root.

### Unreleased — Max reasoning effort

- The model dialog's **Reasoning effort** offered `max`, but saving it failed validation. `max` is accepted now and sent as `reasoning_effort` to OpenAI-compatible providers. The compaction effort still stops at `xhigh` (#82).

### Unreleased — IDE 2.9.0

- `ide:check` and `ide:apply` recognize Antigravity IDE 2.9.0 (Linux build, commit `0218207…`). The hub still reads `CLOUD_CODE_URL` and the extension layout is unchanged, but the launcher's environment literal gained `AGY_REQUIRE_AUTHENTICATED_UI_BOOTSTRAP_ENV` and the vscode namespace alias is `l`, so the injection anchor is now selected from a layout table instead of one fixed string. A 2.9.0 build whose launcher does not match the inspected shape is still refused without changing files.
- Verified with read-only preflight, apply, restore and the resulting hub environment on that Linux build. Live use then confirmed the native picker, model selection and a streamed chat reply.

### Unreleased — Duplicate model names and inherited subagent models

- A model name that appears more than once in `custom_models.json` no longer gets a second native picker identity. Only the first entry is active, and the model list says so for the others. A blank display name falls back to the provider model ID, then to the short model name (#76).
- An inherited subagent whose request arrives on a different custom model keeps that model instead of being switched back to the parent's model. This lets separate Orchestrator and Executor endpoints work; an explicit subagent model still takes precedence (#77).

### Unreleased — IDE 2.7.0

- `ide:check` and `ide:apply` recognize Antigravity IDE 2.7.0 (macOS build, commit `71bedb45…`), which keeps the 2.6.0 extension layout, instead of reporting `UNSUPPORTED_IDE` (#59). It goes through the same `out/main.js` and hub launcher checks as 2.6.0, so a 2.7.0 build with different launcher code is still refused without changes. Each known release commit is now tied to its IDE version.

### Unreleased — Restore data outside the installation

- The standalone installer keeps its restore data (manifest and original backup) in a per-user directory instead of `resources/.antigravity-model-patch`: `%LOCALAPPDATA%antigravity-add-model`, `~/Library/Application Support/antigravity-add-model` or `~/.local/state/antigravity-add-model`. The copy inside the installation pushed vendor paths past the 260-character Windows limit, and the Antigravity updater then failed with "Could not close Antigravity" (#66).
- Restore data left inside the installation by 2.0.x is still read. The next deployment moves it out, and a restore removes it.
- A successful restore removes the restore data, and a deployment keeps only the backup of the installed version. After an app update, the restore data of the replaced version no longer makes `update:check` refuse; a change to the same version is still refused.

### Unreleased — Standalone 2.32 to 2.35 startup layout

- Recognize the standalone launcher's shared `lsDefaults.baseLsArgs` layout instead of rejecting its spread arguments with `UNSUPPORTED_RUNTIME`. Inspect the imported module without evaluating vendor code; retain rejection of unknown spreads, endpoint overrides and altered defaults.
- Redirect only local startup arguments, leaving `lsDefaults.js` unchanged for WSL and other launchers. Preserve environment-based CSRF and stdin host-bridge authentication, with regression coverage for the new layout and existing inline-endpoint releases.
- Verify read-only preflight against Windows 2.35.2 and deployment/reapplication/restoration on a separate copy of its real archive. After installation, the tester reported successful native UI use and tool execution without observed errors; the exact model and per-tool results were not recorded. See [compatibility and validation scope](docs/compatibility.md#standalone-2352-shared-language-server-defaults).
- The same checks accept the first variant of this layout in 2.32 and 2.33, where `baseLsArgs` receives four options and lists `--csrf_token` as two plain entries. Fixtures cover both variants; the 2.32/2.33 variant was confirmed on real installations with an earlier adapter (#57). Fixes the `spread arguments are not a recognized startup layout` refusal reported for 2.32 to 2.35 (#56, #62, #63, #64, #65).

### Unreleased — Local hardening

- Text attachments are resolved with the same local file URL check as the request translators. File URLs that name another host are rejected in both places.
- The proxy listens on both loopback addresses (`127.0.0.1` and `[::1]`) of its port. If either side is already taken, it moves to another port in dynamic mode and reports the port as occupied when the port is fixed.
- Saved credentials still kept in the retired `fallback:` form are re-encrypted when the configuration is loaded. The migration to the encrypted format no longer leaves `custom_models.json.bak` behind, and an existing copy that still holds a readable credential is removed on the next load.
- `proxy:start -- --open` opens the browser manager with a single-use sign-in code that is valid for one minute, and no longer prints the management URL. Without `--open` the URL is printed as before. A service started by an earlier version must be stopped and started again before `--open` works.
- The gateway login page falls back to `/` for a `next` value whose path starts with two slashes.
- For IDE 2.6.0, `ide:restore` writes only that installation's launcher, and both restore and re-apply require the saved original to match the patched launcher. A mismatch stops `ide:apply` with `LAUNCHER_CHANGED`; repair or reinstall the IDE, then apply again.

### Unreleased — Windows update check timeout

- `update:check` and `update:prepare` now allow the Windows mutex check up to 60 seconds instead of 15. The check compiles a small C# helper through PowerShell `Add-Type` on every run, and on a busy machine that alone took longer than 15 seconds. The check then reported the mutexes as unavailable and blocked update preparation even with nothing running.

### Unreleased — macOS clone command

- Add `npm run mac:clone`, an opt-in command that copies the official Antigravity app to `~/Applications/Antigravity (add-model).app`, patches only the copy, gives it its own bundle identifier and user data folder, updates `ElectronAsarIntegrity` to the patched `app.asar` header hash, and re-signs it ad hoc from the inside out with the original entitlements. It refuses any destination that is or resolves into the official app, and can be re-run after an official update. See [compatibility and recovery](docs/compatibility.md).
- `deploy.mjs` still patches in place, and now prints a warning when the target is a macOS `.app`, because patching in place invalidates its code signature.
- Verified on macOS 15.7 (arm64) with official Antigravity 2.29.0: clone build, `codesign --verify --deep --strict` passing on the clone, and launching and using the clone. Not verified: how the official updater behaves inside the clone, Intel Macs, other Antigravity versions. Tests stub `codesign` and the plist tools, so they run on every platform without a real signed app.

### Unreleased — IDE 2.6.0 native models and VS Code extension

- Address [issue #46](https://github.com/vahapogut/antigravity-add-model/issues/46): pass the proxy to the IDE 2.6.0 `agy` hub as `CLOUD_CODE_URL` instead of `AGY_LLM_GATEWAY_URL`. The gateway variable switched the hub to gateway mode, so the picker listed only saved models and the native Google models disappeared. `ide:apply` upgrades a launcher patched by the earlier release from its saved original, and `ide:status` reports `launcherUpdateNeeded` until then. Managed launch sets the same variable.
- Ask Google for the native model catalog on the same account endpoint as generation, looking up the route first when it is not known yet (for example after a proxy restart). Log the HTTP status or network error when the native catalog or Google model list is unavailable, instead of silently listing saved models only.
- Address [issue #47](https://github.com/vahapogut/antigravity-add-model/issues/47): document the Google Antigravity extension for VS Code. Extension 1.11.0 passes VS Code's environment to the same `agy --hub` backend, so starting VS Code with `CLOUD_CODE_URL` pointing at the proxy needs no file changes. See [VS Code extension](docs/vscode.md). Neither route has been confirmed end to end on Windows yet.

### Unreleased — Windows 2.0.6 native picker verification

- Document the manually verified Windows 10 / standalone Antigravity 2.0.6 case where the Language Server called the hard-coded Cloud Code model-list endpoint instead of the local proxy. Record the exact post-patch request path, proxy log signatures, fixed port (50999), recovery safeguards and environment details that were not captured. The endpoint patch and binary-patch regression tests already exist; this entry adds reproducible verification notes rather than duplicating the implementation.

### Unreleased — Automatic workspace artifact metadata correction

- Prevent custom models from classifying ordinary workspace files as artifacts by sending optional `ArtifactMetadata`. Use the current native IDE workspace paths, artifact directory and tool schema to remove the misplaced field before execution, without changing the requested path, contents or overwrite setting. Genuine artifact calls and ambiguous/custom contexts remain unchanged.
- Apply the correction to OpenAI, Anthropic and Google response formats, including streaming and JSON fallback. Record reasoning against the corrected tool arguments so the next tool turn can still recover its history. Include the new module in standalone deployment.
- Verify on Windows Antigravity IDE 2.5.5 with a real OpenRouter model: normal file creation/editing, genuine artifact creation, and a deliberately malformed metadata call corrected automatically on its first attempt. All 1,607 tests pass (two existing skips); see [live verification](docs/verification-artifact-metadata.md).

### Unreleased — Dependency security updates

- Upgrade Chrome DevTools MCP to 1.12.0, Electron Updater to 6.8.11 and Vitest to 4.1.12. Refresh vulnerable transitive dependencies, including the updater's redirect handling, HTTP request parsing, YAML/URI parsing, and the test/build toolchain.
- Upgrade the optional gateway's Undici HTTP client to 7.30.1 and raise its minimum supported dependency version. Keep reproducible lockfiles for both installations.
- On 2026-10-24, `npm audit` reports zero known vulnerabilities for both the main project (including development dependencies) and the gateway, down from 14 and 1 affected package records respectively. Clean installs, both builds, 1,537 main-project tests, 242 gateway tests and the desktop-to-gateway integration check pass; two existing main-project tests remain skipped.

### Unreleased — Preserve reasoning across tool calls

- Address the reasoning loss reported in [PR #29](https://github.com/vahapogut/antigravity-add-model/pull/29): use one assistant-message mapping for normal and tool-call history so each turn retains its own `reasoning_content`, separate from visible text. Preserve tool identifiers, arguments, results and message order.
- Preserve provider reasoning in nonstreaming tool-call responses, including recognized DSML calls, so subsequent requests can replay it. Add regression coverage for sequential and parallel calls, response round trips and local HTTP continuations. Provider-specific use of reasoning remains outside this protocol-level guarantee.
- Recover completed tool-turn reasoning when the native IDE omits thought parts from history. Keep recovery bounded and in memory, scoped to the conversation, configured provider and exact tool-call group; reject missing identity, changed calls, ambiguous reused IDs and failed responses. Clear recovery state on service shutdown.
- Verify two real native file reads and successful continuation in Antigravity IDE 2.5.5 with OpenRouter's Nemotron 3.5 Lightning (free). All three response-to-history reasoning fingerprints matched; see [live test results and boundaries](docs/verification-pr29.md).

### Unreleased — Account fleet and visible context estimate

- Add collapsible Google account cards with enable/disable, label editing, removal, per-pool Preferred/Automatic selection and a native fallback switch. Preserve each pool's credentials, project and quotas; serialize mutations to prevent stale saves from overwriting account changes.
- Display Gemini and Claude quotas with provider-reported plan labels and relative reset times. Scope quota observations by credentials, OAuth client, project and endpoint; handle structured quota failures and bounded retry/reset metadata while retaining exact-model Cloud Code fallback.
- Add a read-only context ring beside recognized native model selectors. Label visible transcript estimates with `~` and unavailable usage with `?`; preserve configured limits and offer an explicit, bounded public catalog lookup for missing limits. Handle conversation/model switches, compaction, renderer replacement and stale responses without rewriting configuration.
- Verify real Antigravity 2.23.1 message generation, model switching, compaction, account controls, full restart and conversation continuation with a local deterministic provider. See [test results and boundaries](docs/verification-pr28.md).

### Unreleased — Compaction resume and account panel fixes

- Address [issue #26](https://github.com/vahapogut/antigravity-add-model/issues/26): remove historical subagent route markers from JSON `initialPrompt` snapshots before scanning active routes. Compacted parent conversations can resume after a proxy restart without binding to a quoted child route; actual expired, ambiguous or parent-replacing routes still fail explicitly.
- Address [issue #25](https://github.com/vahapogut/antigravity-add-model/issues/25): read grouped and top-level Google quota buckets together, retaining distinct quota families and unknown values. Display a shared Google email once with all assigned model pools, keeping each pool's credentials, project, quotas and actions separate.
- Preserve model-list scroll position after deletion and return keyboard focus to an adjacent model without scrolling. Build replacement content before swapping it into the page, and respect focus changes while a refresh is pending.

### Unreleased — Account quota controls and model search

- Add grouped Google quota cards with supplied reset times to desktop settings and the IDE web manager, plus per-pool preferred-account, reconnect and removal actions. Preserve new OAuth tokens during reconnect and retain the owning model when querying accounts across multiple pools.
- Add opt-in native quota failover through one explicitly configured matching pool. Preserve upstream-model quota scope, account concurrency until stream completion, bounded deadlines and cancellation, including interrupted responses and proxy shutdown.
- Add keyboard search to the standalone model dropdown.
- Update OpenCode discovery and keyless requests to the documented inference API. Preserve saved endpoints and real tool declarations, scope provider-specific handling correctly, and report service restrictions without pretending successful generation. The current public free endpoint returned a client-restriction 403 in live testing; see [OpenCode setup](docs/providers.md#opencode-and-keyless-requests).

### Unreleased — Windows update blockers and bounded shutdown

- Follow up on [issue #22](https://github.com/vahapogut/antigravity-add-model/issues/22): bound the proxy's shutdown drain, cancel its unfinished upstream requests, and signal the legacy desktop language server concurrently. Cancel pending language-server startup when shutdown begins, so unfinished requests or a late spawn cannot leave that quit path hanging.
- Detect the IDE's actual application, installer and update-readiness mutexes with a read-only Windows probe. Recheck processes and mutexes after backup verification, before restoring files or settings.
- Refuse to report proxy shutdown as successful when an unresponsive service still has a live or uninspectable recorded process; wait for process exit after authenticated shutdown. Preserve unresolved records and never forcibly terminate a process from the service CLI. Avoid sending stale management credentials when the recorded owner has exited.
- Verify the official IDE 2.5.5 installer's running-app gate and the missed setup-mutex defect on Windows: the old preflight reported ready while setup remained open; the new preflight blocked preparation, then passed after setup was canceled. No installation was performed. The reporter's failure persisting after reboot still needs their installation details; see [verification and recovery](docs/compatibility.md#windows-installer-asks-to-close-antigravity).

### Unreleased — Native checkpoint threshold and Windows update preparation

- Address [issue #21](https://github.com/vahapogut/antigravity-add-model/issues/21) with an optional per-model **Compaction threshold (%)**. Preserve actual model capacity, reserve output space, and apply the same validated native settings through the proxy catalog and desktop fallback. Blank settings retain native defaults; see the [85k example](docs/configuration.md#compaction-threshold).
- Cap native custom-model summary output when the model's advertised output limit is below the IDE's default 8,192 tokens, preventing native checkpoint configuration rejection.
- Bridge IDE 2.5.5's validation-before-override behavior with a bounded native catalog compatibility value when explicitly configuring a threshold. Keep the saved/provider context and checkpoint policy based on the actual model capacity; reject budgets too small to safely pass native defaults. Explain the displayed compatibility value in the editor and guide.
- Verify the 85k/8192/50% configuration in Windows IDE 2.5.5 with a local deterministic provider: automatic summary before history trimming, successful native storage without fallback, then a continuation using the stored summary. The UI-created conversation used ordinary native RPC continuations with unchanged configuration; see [validation details](docs/configuration.md#compaction-threshold).
- Add `update:check` and `update:prepare` for [issue #22](https://github.com/vahapogut/antigravity-add-model/issues/22): inspect Windows process identities and verified restore data, restore managed changes, and stop only the authenticated owned proxy. Refuse stale backups and unresolved process blockers; preserve models and credentials. The original installer hang is still awaiting reproduction details; see [recovery guidance](docs/compatibility.md#windows-installer-asks-to-close-antigravity).

### Unreleased — Live IDE compaction verification

- Follow up on [issue #20](https://github.com/vahapogut/antigravity-add-model/issues/20) by recognizing the session-summary template captured from a real IDE 2.5.5 automatic checkpoint. Its summary requests previously retained ordinary chat effort.
- When a custom model explicitly selects a compaction effort, advertise the IDE's per-model checkpoint setting to summarize with that custom model. Inherited settings and built-in model entries keep their existing behavior.
- Verify the complete flow in the Windows IDE UI with a local OpenAI-compatible provider: normal `xhigh`, automatic summary `low`, successful native checkpoint without fallback, then normal `xhigh` with the summary's private verification marker displayed in the reply. No vendor files or summary prompts were injected. Remote reasoning savings and latency were not measured; see [configuration](docs/configuration.md#compaction-effort).

### Unreleased — Antigravity account sign-in and project preparation

- Follow up on [issue #19](https://github.com/vahapogut/antigravity-add-model/issues/19) with **Antigravity account** sign-in using the personal-account OAuth profile from a recognized installed IDE 2.5.5 build. Preserve PKCE, state validation, cancellation and the existing custom-client option; unknown installations report an error without fallback.
- Prepare the Cloud Code project and service endpoint after explicit Antigravity sign-in, with a **Prepare account** action for existing entries. First-time enrollment is limited to the free tier and remains subject to Google's eligibility decisions. Preserve masked credentials, encrypted storage, project and endpoint through refresh, discovery and generation.
- Use a consistent application-owned `User-Agent` across Cloud Code preparation, catalog, quota and generation requests, fixing the catalog 403 encountered during live validation. Retain newly refreshed credentials in encrypted storage even if subsequent account preparation fails or is cancelled.
- Verify a real account on **2026-10-14** with browser OAuth through the recognized official IDE 2.5.5 profile, project preparation, catalog access (HTTP 200, 19 models), quota access (HTTP 200), forced token refresh with encrypted persistence, and `gemini-2.5-flash` generation (HTTP 200, `OK`). Two-account HTTP 429 rotation remains verified with local fixtures only; see [validation details](docs/configuration.md#verified-google-account-flow).

### Unreleased — Local proxy security and provider onboarding

- Address the security findings in [issue #17](https://github.com/vahapogut/antigravity-add-model/issues/17): validate Host/Origin on desktop and IDE proxy routes while preserving native localhost calls; bind desktop model-list forwarding to the current owned language server; restrict authenticated non-image downloads to Google API HTTPS hosts without following redirects. Keep the IDE service isolated from desktop LS origins.
- Send credential-store diagnostics directly through the persisted logger using fixed messages without raw exceptions. Add an installer regression confirming that source maps and unrelated build files stay outside the addon. Add a Spanish getting-started guide.
- Add the optional [Workers AI setup wizard](docs/workers-ai-setup.md) suggested in [issue #18](https://github.com/vahapogut/antigravity-add-model/issues/18): use an existing token or explicitly create an account-scoped expiring token, discover/select models, encrypt saved credentials and rotate only the chosen account's entries. Read-only verification checks catalog access; setup never runs generation or creates token managers.
- Improve [Google account-pool guidance](docs/configuration.md#google-cloud-code-account-pools) for [issue #19](https://github.com/vahapogut/antigravity-add-model/issues/19), distinguish access denial, rate limits and service unavailability without exposing provider error bodies, and make account tests use the saved model endpoint.

### Unreleased — Fallback configuration guide

- Address [issue #16](https://github.com/vahapogut/antigravity-add-model/issues/16) with [fallback-chain examples](docs/providers.md#fallback-chains-for-rate-limited-providers) for parallel agent workloads, dated Workers AI limits and the Unified billing requirement for the higher paid-model limit.
- Explain saved-name references, one-level chains, retry budgets, tool compatibility and the MCP delegation exception. Clarify that ordered failover does not guarantee combined throughput; no runtime behavior changed.

### Unreleased — IDE MCP delegation and native routing recovery

- Restore native Cloud Code routing after proxy restart, bearer refresh or cache expiry by looking up the same account's tier before forwarding generation. Preserve production/daily endpoint selection without retrying generation against another endpoint. Bound discovery time, response size and concurrent cache state; propagate cancellation and explicit discovery failures.
- Add `list_custom_models` and `delegate_to_model` through an authenticated local MCP server. IDE parents can send isolated text tasks to enabled saved custom models with exact selection, paginated discovery, bounded concurrency and cancellation. This is a text-only worker: it does not add the standalone runtime's native `invoke_subagent` tool, child UI, file access or terminal tools to the IDE.
- Add `npm run ide:mcp -- apply/status/restore` with comment-preserving edits, integrity-checked backups and conflict-safe recovery, including the IDE's comment-only starter configuration. Document installation, the verified global config location and [live validation limits](docs/ide.md#validation-boundary).
- Verify the complete flow in Windows IDE 2.5.5: the real Google Gemini 3.8 Flash High parent called both MCP tools after user approval, delegated to a local deterministic custom provider, and displayed its unique verification marker in the final reply. This validates text-only MCP delegation, not native child-agent UI or a paid custom provider.
- Also verify real remote delegation through OpenRouter's `nvidia/nemotron-3.5-lightning:free` endpoint: one successful HTTPS generation, matching response hashes through MCP and the final Gemini reply, and the expected arithmetic result displayed in the actual IDE. The model's input/output prices were zero at test time; provider credentials stay in encrypted local configuration.

### Unreleased — Custom model selection for subagents

- Extend custom subagent model selection to built-in Google/Cloud Code parents. Expose custom selectors in their tool schema, preserve wrapped responses, decode compressed JSON/SSE safely, and report routing errors without forwarding invalid tool calls. Add local HTTP coverage for first-child routing, stream framing and native response compatibility.
- Support enabled configured models in `invoke_subagent` alongside Antigravity's native model tiers. Resolve saved model names without ambiguous aliases or silent fallback from unknown/disabled selections; see [configuration](docs/configuration.md#subagent-model-selection).
- Isolate each spawn with a temporary route established from the child's prompt before the parent tool result arrives. Avoid collisions between parallel ID-less Google calls and restore original tool arguments before provider translation, including Google-to-OpenAI/Anthropic history replay.
- Keep routing state bounded and process-local, with explicit expired-route errors. Add local HTTP regressions for JSON/streaming responses, provider switches, concurrent children, and nested inheritance.

### Unreleased — Settings-surface injection for the Custom Models panel

- Mount the Custom Models panel only on real settings surfaces: the desktop Settings dialog (or `/settings` route) and the owned model-manager page, which now declares `data-testid="settings-view"`. Chat text such as an article or heading mentioning "MCP" or "Models & Usage" no longer attracts the panel.
- Require the mount to be visible settings content: headings inside hidden dialogs, `display: none` subtrees, navigation, articles and code blocks are ignored, and `findRefreshButton` only clicks the settings surface's own refresh button.
- Re-inject instead of leaking: a panel left in a stale parent (or moved into the conversation) is removed and remounted when the Settings dialog reappears; the mutation observer also watches `characterData` and visibility attributes so hiding/showing the dialog reliably adds or removes the panel.

### Unreleased — IDE adapter and direct-proxy diagnostics

- Add an Antigravity IDE settings adapter with recognized-layout preflight, comment-preserving edits, hash-checked backups, conflict-safe restore and managed launch. Recognize the official IDE 2.5.5 hidden core endpoint implementation and report its IDE version separately from VS Code 1.107.0. No vendor code or OS startup tasks are changed.
- Fix native IDE account setup by preserving valid HTTP framing for buffered proxy requests and selecting the production Cloud Code host before applying the account tier's upstream choice. Confirmed live Windows IDE 2.5.5 sign-in, native picker selection and streamed chat through a local OpenAI-compatible provider; see the [IDE validation results](docs/ide.md#validation-boundary).
- Replace colliding native placeholder hashes with a persistent identity registry shared by proxy and model-management transports. Preserve IDs across display-name edits and restarts, reserve native/deleted-model assignments, and report native slot exhaustion while keeping direct API aliases usable.
- Add an owned Node proxy service and authenticated loopback model manager using the same actions as the desktop UI. Service lifecycle verifies its own instance, refuses occupied ports and rejects cross-origin browser requests.
- Add bounded direct-request diagnostics with measured latency, provider token usage and recent models, plus an explicit short generation test. No prompts, response text or credentials are retained in diagnostic history.
- Add optional low/medium/high effort variants with copied encrypted credentials and recent-use ordering in the model manager. Variants of the same upstream model share its account cooldown.
- Add adaptive Google account selection, measured request/latency counters, fresh-quota eligibility and model-scoped cooldowns. Honor typed Google retry/reset details without inventing quota refill times.
- Refresh the [feature comparison](docs/feature-parity.md) against upstream v3.7.3, distinguishing verified source behavior from unavailable implementations and separate products.

### Unreleased — Vision model detection and image forwarding

- Fix [issue #11](https://github.com/vahapogut/antigravity-add-model/issues/11): recognize DeepSeek-VL/VL2, Janus/Janus-Pro and supported Flash model names without excluding an entire provider family. Preserve explicit image-support overrides and read native provider `input_modalities` metadata.
- Advertise image capabilities consistently across model-list response shapes and fallbacks. Forward actual image blocks to OpenAI-compatible and Anthropic-compatible endpoints instead of text placeholders, preserving multiple images, local binary files, public URLs and images alongside tool results.
- Keep image files out of the proxy's UTF-8 text-file resolver. Estimate image context separately from base64 text size, and reject invalid image input without retries or fallback requests. Add translator, discovery, model-list and full desktop HTTP regressions; see [image input setup](docs/configuration.md#image-inputs).

### Unreleased — Complete streamed tool calls

- Adapt the fix discussed in [PR #8](https://github.com/vahapogut/antigravity-add-model/pull/8): validate OpenAI tool arguments with the terminal event's final fragments before emitting any function calls. Valid single and parallel calls complete correctly, while malformed terminal-only calls are rejected without retrying or switching providers.
- Use Gemini's `STOP` finish reason for completed OpenAI-compatible and Anthropic tool calls. Preserve calls when reasoning arrives in the terminal event, and wait for completion before emitting buffered DSML calls.
- Flush pending text and validated calls when an OpenAI-compatible endpoint ends with `[DONE]` without a separate finish event. Add HTTP and translator regressions for fragmented arguments, mixed existing/new calls, invalid arguments, terminal reasoning, and DSML calls split across events.

### Unreleased — Cloudflare Workers AI and tool-schema bounds

- Add a Cloudflare Workers AI preset to the desktop and optional gateway, with account-specific endpoints, API token configuration, and model discovery through Cloudflare's paginated model search API.
- Fix string-encoded integer constraints such as `minLength: "1"` in tool declarations, reported in [issue #10](https://github.com/vahapogut/antigravity-add-model/issues/10). Normalize schema nodes across OpenAI-compatible, Anthropic, and gateway requests while preserving literal data and the original declarations.
- Add bounded, privacy-preserving desktop HTTP 400/422 schema diagnostics and regressions for JSON/streaming function calls. See [Workers AI setup](docs/providers.md#cloudflare-workers-ai) for account configuration and verification limits.

### Unreleased — Tool failure feedback

- Preserve explanatory text beside tool results when converting conversation history for OpenAI-compatible and Anthropic providers. An empty tool result no longer hides an error sent in a sibling text part.
- Keep tool replies grouped before accompanying feedback and preserve OpenAI assistant text beside tool calls. HTTP regressions verify that a later model request receives the failure and can correct the call.
- Apply the same feedback preservation to the optional gateway and retain declared JSON-schema constraints, including `parametersJsonSchema`, when forwarding its tools to providers.

### Unreleased — File-tool parameter preservation

- Fix a proxy bug matching [issue #7](https://github.com/vahapogut/antigravity-add-model/issues/7): valid file-writing calls could acquire an undeclared `AbsolutePath` argument and be rejected repeatedly.
- Preserve unknown/custom tool arguments, prefer each request's declared schema over historical parameter names, and resolve only explicit aliases without guessing paths from file content or descriptions.
- Apply the fix to OpenAI-compatible and Anthropic JSON/streaming responses, retain `parametersJsonSchema` declarations, and keep schema state isolated between concurrent requests.

### Unreleased — More providers and searchable catalogs

- Add desktop and gateway presets for Together AI, Hugging Face Inference Providers, SambaNova, SiliconFlow, Novita AI, and Alibaba Cloud Model Studio.
- Add gateway routing for DeepSeek, Mistral, xAI, Cerebras, and Fireworks AI, with provider settings and selectors generated from one gateway catalog.
- Add model-catalog search, filtered bulk selection, and import of available context/output limits and image/reasoning metadata without replacing explicit overrides.
- Handle provider-specific model listing, including Together's array response and paginated DashScope and Fireworks catalogs; filter unsupported model types and preserve exact model IDs.
- Document [provider endpoints and setup](docs/providers.md). Model availability, billing, and tool capabilities remain provider- and account-dependent.

### Unreleased — Model management and optional gateway

- Add grouped model editing, duplication, enable/disable, provider/local discovery, JSON/base64 import, and credential-redacted export.
- Add explicit protocols, request overrides, fallback chains, circuit breakers, and aggregate diagnostics.
- Add opt-in Google account sign-in with a user-owned OAuth client, encrypted account storage, token refresh, pool selection, and explicit quota checks.
- Add a separate authenticated gateway with provider-priority routing, web dashboard, SQLite history, replay, pricing estimates, and optional context compaction.
- Add saved remote gateway connections, authenticated alias import, and a read-only Doctor command while retaining vendor runtime hooks and transactional deployment.
- See [feature parity and boundaries](docs/feature-parity.md) for pinned source comparisons and verification limits.

### Unreleased — Antigravity 2.17.0 compatibility
- Reproduced the Windows black screen as `ERR_CERT_AUTHORITY_INVALID` with the old runtime overlay.
- Preserve the installed vendor runtime, including its certificate handling, WSL bridge, updater, and host bridge; add custom-model support through validated hooks.
- Recover recorded overlay installations from verified originals and reject unfamiliar runtime layouts before changing application files.
- Verified local UI startup with the official Windows 2.17.0 executable and language server in an isolated test profile. Authenticated model generation was not tested.

### v2.1.1
- **Critical Fix**: Fixed a startup crash (`a.getState is not a function`) when launching with Antigravity v2.12.2.
- **Architecture**: Removed a hardcoded 500ms page reload during startup that interrupted the Antigravity frontend's state hydration.
- **Compatibility**: Injected missing ContextBridge APIs (`getState`, `showOpenMultipleFolderDialog`, `revealInFilePicker`, `ideAPI`) into `preload.ts` that were introduced in Antigravity v2.12 and are required by the newer frontend renderer.

### v2.1.0
- **TypeScript**: Full migration — all 23 source files converted from JavaScript to TypeScript (`dist/*.js` → `src/*.ts`)
- **New Provider**: OpenRouter support (300+ models via unified API, OpenAI-compatible format)
- **OpenRouter UI**: Provider dropdown, auto-filled URL, connection test, icon & color in Settings modal
- **Dev Experience**: ESLint + Prettier configured with automated `lint`, `format`, `lint:fix` scripts
- **Test Coverage**: Expanded to 137 tests across 6 test files (registry, proxy, modelUtils, translators)
- **Cleanup**: Removed 25+ scratch development artifacts, added `.prettierignore`
- **Architecture**: `ideInstall/` wizard extracted to dedicated TypeScript module

### v2.0.3
- **Architecture**: Extracted Google AI Studio translator to dedicated module
- **Architecture**: Managed proxy state cleanup with proper interval lifecycle
- **New**: Model connectivity test in Settings (green/red status indicator)
- **New**: Automatic request retry with exponential backoff (429/5xx)
- **New**: Configurable `maxRetries` per model
- **Security**: Removed automatic SSL bypass for custom providers
- **Security**: Added 10MB request body size limit (413 on overflow)
- **Security**: Masked CSRF token in console output
- **Security**: Added timeouts to all Google proxy requests (30-60s)
- **Error handling**: Added debug logging to 6 previously-silent catch blocks
- **Error handling**: Proper error propagation in streaming response handlers
- **Fixed**: `deploy.ps1` now uses `$PSScriptRoot` (portable, no hardcoded paths)
- **Documentation**: Updated README with TypeScript architecture, security defaults, troubleshooting
- **Package**: Added `Apache-2.0` license field to `package.json`

### v2.0.2
- **Security**: Replaced `eval()` with safe `repairPartialJson()` (code injection fix)
- **Security**: SSL bypass now only when `allowUnauthorized: true` (not all custom providers)
- **Security**: Removed diagnostic `api_response_raw.json` disk writes
- **Security**: Added 10MB request body size limit
- **Security**: Added 120s configurable API request timeout
- **Error handling**: Added error handlers for streaming and non-streaming API responses
- **Fixed**: `deploy.ps1` hardcoded path to now uses `$PSScriptRoot`
- **Documentation**: Added Security Considerations, Troubleshooting, and Developer Guide

### v2.0.2 (2026-05-24)
- **Critical fix**: Antigravity v2.0.6 update hardcoded `fetchAvailableModels` URL to `daily-cloudcode-pa.googleapis.com`, bypassing the local proxy. Custom models disappeared from the chat dropdown.
- **Binary patch**: The Language Server binary is now automatically patched at build time to replace the hardcoded Google URL with the local proxy URL.
- **URL padding handler**: Added regex-based URL cleanup in the proxy to strip binary patch padding.
- **Model API fallbacks**: Added `GetAvailableModels` redirect, preload network interceptors, and forced page reload for robust model loading across Antigravity versions.

### v2.0.0
- Initial release: multi-provider proxy, API key encryption, streaming, tool calls, custom UI
