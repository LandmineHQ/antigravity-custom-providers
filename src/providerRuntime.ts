/** Shared host runtime for the YAML provider catalog, routing, credentials, and explicit session mirrors. */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseDocument } from 'yaml';
import { ProviderConfigStore, PROVIDER_CONFIG_FILE } from './providerConfigStore';
import { ProviderCredentialStore } from './providerCredentials';
import { SessionModelSnapshots, SessionModelSnapshotError, getExecutionSelection, type SessionModelRole,
  type SessionModelSnapshot } from './sessionModelSnapshots';
import { isReasoningEffortKey, resolveModelTarget, type ProviderRecord, type ProviderModel, type ModelTarget,
  type ProviderConfig, type ReasoningEffort } from './providerConfig';
import { enumerateNativeVariants, buildProviderNativeCatalog, readableFamilyId, resolveProviderNativeVariant,
  type NativeVariantSpec, type ProviderNativeCatalog } from './providerNativeCatalog';
import { allocateModelIdentities } from './modelIdentity';
import type { SecretCodec } from './modelStore';
import type { CustomModel } from './proxy';

export class ProviderRoutingError extends Error {
  readonly status = 503;
}
export interface GenerationProvenance {
  /** Supplied only from a verified selection boundary, never inferred from model names or prompt text. */
  explicitlySelectedNative?: boolean;
  sessionId?: string;
  role?: SessionModelRole;
  requestType?: string;
  /** Set only from request labels that place the request in a child cascade; never inferred from a model name. */
  descendant?: boolean;
  /** Additional internal purposes require positive provenance from the host, never an arbitrary request-body flag. */
  isInternal?: boolean;
}
export type ProviderGenerationResolution =
  | { kind: 'custom'; model: CustomModel; source: 'session' | 'selector' | 'internal-rule' | 'descendant-rule' }
  | { kind: 'origin'; source: 'explicit-native' | 'internal-rule' | 'unclassified' };

/** These native request purposes are intrinsically auxiliary; agent/plan/chat are deliberately not guessed. */
const AUXILIARY_PURPOSES = new Set(['checkpoint', 'context_check', 'generate_commit_message', 'agent_monitoring', 'antigravity_review']);

/**
 * Resolve a readable catalog ID (or `models/<id>`) back to its configured model, including models
 * that are currently disabled. That keeps "the model is disabled" reportable after a rename or a
 * restart, where the published catalog no longer contains the ID.
 */
function readableTargetIn(config: ProviderConfig, selector: string): ModelTarget | undefined {
  const wanted = selector.replace(/^models\//, '');
  for (const provider of Object.values(config.providers)) {
    for (const model of provider.models) {
      const base = readableFamilyId(model);
      if (wanted === base) return { kind: 'model', providerRecordId: provider.recordId, modelRecordId: model.recordId };
      for (const effort of Object.keys(model.reasoningEfforts || {})) {
        if (wanted === `${base}-${effort}`)
          return { kind: 'model', providerRecordId: provider.recordId, modelRecordId: model.recordId,
            effort: effort as ReasoningEffort };
      }
    }
  }
  return undefined;
}
const apiFormat = (api: ProviderRecord['api']): CustomModel['apiFormat'] =>
  api === 'openai-completions' ? 'openai' : api === 'openai-responses' ? 'openai-responses' :
    api === 'anthropic-messages' ? 'anthropic' : 'google';
const UUID_SOURCE = '[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const UUID = new RegExp(`^${UUID_SOURCE}$`, 'i');
const STABLE_SELECTOR = new RegExp(`^(?:models/)?(?:custom|record)-(${UUID_SOURCE})(?:-(.*))?$`, 'i');
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const sameId = (left: string, right: string): boolean => left.toLowerCase() === right.toLowerCase();
interface IdentityRegistry { assignments: Record<string, number>; reserved: number[] }

/** These metadata files contain routing ownership only; reading them must never open the credential store. */
function routingMetadata(filename: string, label: string): unknown {
  try {
    const stat = fs.lstatSync(filename);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4 * 1024 * 1024) throw new Error();
    const raw = fs.readFileSync(filename, 'utf8'), parsed: unknown = JSON.parse(raw);
    // JSON.parse silently accepts duplicate keys, which could silently replace an alias target or enum owner.
    if (parseDocument(raw, { version: '1.2', uniqueKeys: true }).errors.length) throw new Error();
    return parsed;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new ProviderRoutingError(`${label} is invalid or unavailable; repair it before generation.`);
  }
}
function readLegacyAliases(directory: string): Map<string, ModelTarget> {
  const raw = routingMetadata(path.join(directory, 'provider_legacy_aliases.json'), 'Legacy model aliases');
  const result = new Map<string, ModelTarget>();
  if (raw === undefined) return result;
  const invalid = (): never => { throw new ProviderRoutingError('Legacy model aliases are invalid; repair them before generation.'); };
  if (!object(raw) || raw.schemaVersion !== 1 || Object.keys(raw).some((key) => !['schemaVersion', 'aliases'].includes(key))
    || !object(raw.aliases)) throw new ProviderRoutingError('Legacy model aliases are invalid; repair them before generation.');
  for (const [selector, target] of Object.entries(raw.aliases)) {
    if (!selector.trim() || selector !== selector.trim() || selector.length > 4096 || /[\u0000-\u001f\u007f]/.test(selector)
      || ['__proto__', 'prototype', 'constructor'].includes(selector) || !object(target)
      || Object.keys(target).some((key) => !['kind', 'providerRecordId', 'modelRecordId', 'effort'].includes(key))
      || target.kind !== 'model' || typeof target.providerRecordId !== 'string' || !UUID.test(target.providerRecordId)
      || typeof target.modelRecordId !== 'string' || !UUID.test(target.modelRecordId)
      || (target.effort !== undefined && !isReasoningEffortKey(target.effort))) invalid();
    result.set(selector, target as unknown as ModelTarget);
  }
  return result;
}
function readIdentityRegistry(directory: string): IdentityRegistry {
  const raw = routingMetadata(path.join(directory, 'custom_model_identities.json'), 'Native model identity metadata');
  if (raw === undefined) return { assignments: {}, reserved: [] };
  const invalid = (): never => { throw new ProviderRoutingError('Native model identity metadata is invalid; repair it before generation.'); };
  const index = (value: unknown): value is number => Number.isInteger(value) && Number(value) >= 0 && Number(value) <= 650;
  if (!object(raw) || raw.version !== 1 || !object(raw.assignments) || !Array.isArray(raw.reserved))
    throw new ProviderRoutingError('Native model identity metadata is invalid; repair it before generation.');
  const assignments = Object.entries(raw.assignments);
  if (assignments.some(([name, value]) => !name || ['__proto__', 'prototype', 'constructor'].includes(name) || !index(value))
    || raw.reserved.some((value) => !index(value)) || new Set(assignments.map(([, value]) => value)).size !== assignments.length) invalid();
  return { assignments: raw.assignments as Record<string, number>, reserved: raw.reserved as number[] };
}
function enumIndex(selector: unknown): number | undefined {
  const match = typeof selector === 'string' ? /^(?:models\/)?MODEL_PLACEHOLDER_M(0|[1-9]\d*)$/.exec(selector) : undefined;
  const value = typeof selector === 'number' ? selector : typeof selector === 'string' && /^\d+$/.test(selector) ? Number(selector) : undefined;
  const index = match ? Number(match[1]) : value === undefined ? undefined : value - 1000;
  return Number.isInteger(index) && index >= 0 && index <= 650 ? index : undefined;
}
function stableSelection(selector: unknown): { modelRecordId: string; effort?: ReasoningEffort } | undefined {
  if (typeof selector !== 'string') return undefined;
  const match = STABLE_SELECTOR.exec(selector);
  if (!match) return undefined;
  if (match[2] !== undefined && !isReasoningEffortKey(match[2]))
    throw new ProviderRoutingError('Selected custom model reasoning effort is unavailable; reselect the model and effort.');
  return { modelRecordId: match[1].toLowerCase(), ...(match[2] === undefined ? {} : { effort: match[2] as ReasoningEffort }) };
}

const retiredAliasCache = new Map<string, Map<string, ModelTarget>>();
/** Retired spellings grow with every rename; keep the file small by dropping the oldest entries. */
const MAX_RETIRED_ALIASES = 256;

/**
 * Persist a spelling that the catalog stopped publishing so a selection made before the rename or a
 * model-ID change still resolves after a restart. Best-effort: a read-only or corrupt alias file must
 * never break catalog publication, and the in-memory alias keeps working for this process.
 */
function persistRetiredAlias(directory: string, alias: string, target: ModelTarget): void {
  try {
    const filename = path.join(directory, 'provider_legacy_aliases.json');
    const aliases = readLegacyAliases(directory);
    if (aliases.has(alias)) return;
    aliases.set(alias, target);
    const entries = [...aliases.entries()].slice(-MAX_RETIRED_ALIASES);
    const content = JSON.stringify(
      { schemaVersion: 1, aliases: Object.fromEntries(entries) },
      null,
      2,
    ) + '\n';
    const temporary = `${filename}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, content, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(temporary, filename);
  } catch {
    /* Routing metadata is optional; resolution reports a corrupt file on its own. */
  }
}

export class ProviderRuntime {
  readonly config: ProviderConfigStore;
  readonly credentials: ProviderCredentialStore;
  readonly sessions: SessionModelSnapshots;
  private catalog?: ProviderNativeCatalog;
  private catalogRevision?: string;
  private catalogUpstream: unknown;
  private activated = false;
  private readonly observedLegacyAliases = new Set<string>();
  /** Spellings that a previous catalog published; they must keep reporting their own failure. */
  private readonly retiredAliases: Map<string, ModelTarget>;
  private readonly closeSubscription: () => void;

  constructor(readonly directory: string, codec: SecretCodec) {
    this.config = new ProviderConfigStore(path.join(directory, PROVIDER_CONFIG_FILE));
    this.credentials = new ProviderCredentialStore(path.join(directory, 'provider_credentials.json'), codec);
    this.sessions = new SessionModelSnapshots({ directory: path.join(directory, 'session_models'), codec });
    this.closeSubscription = this.config.subscribe(() => { this.catalogRevision = undefined; this.activated = true; });
    // A replacement runtime in the same process must still recognize spellings the previous one published.
    const shared = path.resolve(this.directory);
    this.retiredAliases = retiredAliasCache.get(shared) ?? new Map<string, ModelTarget>();
    retiredAliasCache.set(shared, this.retiredAliases);
  }

  /** Once YAML is observed, deleting it cannot silently reactivate old JSON in this runtime. */
  enabled(): boolean {
    if (fs.existsSync(this.config.filename)) this.activated = true;
    return this.activated;
  }

  nativeCatalog(upstream: unknown = {}): ProviderNativeCatalog {
    const snapshot = this.config.reload();
    // Validate before the allocator can persist any new ownership over corrupt existing metadata.
    readIdentityRegistry(this.directory);
    if (this.catalog && this.catalogRevision === snapshot.revision && this.catalogUpstream === upstream) return this.catalog;
    const specs = enumerateNativeVariants(snapshot.config);
    const identities = allocateModelIdentities(this.directory, specs.map((variant) => ({
      name: variant.identityName, displayName: variant.model.name || variant.model.id,
      externalModelName: variant.model.id,
    })), upstream);
    const result = buildProviderNativeCatalog(snapshot.config, identities, upstream as Record<string, unknown>);
    // Readable IDs change with the model name and disappear when it is disabled or deleted, so keep
    // the previous spellings reachable: resolving them must still report disabled/deleted, not origin.
    if (this.catalog) {
      for (const [alias, variant] of this.catalog.routing) {
        if (result.routing.has(alias)) continue;
        const previous = {
          kind: 'model' as const,
          providerRecordId: variant.providerRecordId,
          modelRecordId: variant.modelRecordId,
          ...(variant.effort === undefined ? {} : { effort: variant.effort }),
        };
        if (!this.retiredAliases.has(alias)) persistRetiredAlias(this.directory, alias, previous);
        this.retiredAliases.set(alias, previous);
      }
    }
    this.catalog = result; this.catalogRevision = snapshot.revision; this.catalogUpstream = upstream;
    return result;
  }

  models(): CustomModel[] { return this.nativeCatalog().variants.map((variant) => this.variantModel(variant, false)); }

  /**
   * Re-attach credentials to a catalog model immediately before it is sent. `models()` deliberately
   * omits them so the enumerated catalog can be handed to the native client without secrets, but a
   * dispatch path that selects straight from that list would otherwise send an unauthenticated request.
   */
  withCredentials(model: CustomModel): CustomModel {
    if (model.apiKey || model.rawUrl || model.allowUnauthorized) return model;
    try {
      const provider = Object.values(this.config.reload().config.providers)
        .find((entry) => sameId(entry.recordId, model.providerRecordId))
        // A catalog entry can outlive the provider record; its own UUID still identifies the secret.
        ?? ({ recordId: model.providerRecordId } as ProviderRecord);
      const authentication = this.credentials.resolve(provider);
      if (!authentication.apiKey) return model;
      return { ...model, apiKey: authentication.apiKey,
        customHeaders: { ...authentication.headers, ...(model.customHeaders || {}) } };
    } catch {
      // A malformed configuration is reported by the transport's own fail-closed check.
      return model;
    }
  }

  /** The target a previously published spelling belongs to, if this runtime ever published it. */
  retiredTarget(selector: unknown): ModelTarget | undefined {
    return typeof selector === 'string' ? this.retiredAliases.get(selector) : undefined;
  }

  /** Every spelling this runtime still recognizes for a target, including retired catalog IDs. */
  knownAliases(target: ModelTarget): string[] {
    const aliases: string[] = [];
    for (const [alias, item] of this.retiredAliases)
      if (sameId(item.providerRecordId, target.providerRecordId)
        && sameId(item.modelRecordId, target.modelRecordId) && item.effort === target.effort)
        aliases.push(alias);
    return aliases;
  }

  resolve(selectors: unknown[], provenance: GenerationProvenance = {}): ProviderGenerationResolution {
    const internal = provenance.isInternal === true || AUXILIARY_PURPOSES.has(provenance.requestType || '');
    // Explicit native applies to user-selected generation; auxiliary calls use their own latest mapping.
    if (!internal && provenance.explicitlySelectedNative === true) return { kind: 'origin', source: 'explicit-native' };
    try {
      let state = this.config.reload();
      const aliases = readLegacyAliases(this.directory);
      for (const selector of aliases.keys()) this.observedLegacyAliases.add(selector);
      const direct = this.nativeCatalog();
      const registry = readIdentityRegistry(this.directory);
      const mirror = !internal && provenance.sessionId
        ? this.sessions.load(provenance.sessionId)?.selections[provenance.role || 'chat'] : undefined;
      let reservedNative = false;
      for (const selector of internal ? [] : selectors) {
        // Native ownership wins even if an older runtime had published this enum as custom.
        const index = enumIndex(selector);
        if (index !== undefined && registry.reserved.includes(index)) { reservedNative = true; continue; }
        const published = resolveProviderNativeVariant(direct, selector);
        const legacy = typeof selector === 'string' ? aliases.get(selector) : undefined;
        if (published && legacy && (!sameId(published.providerRecordId, legacy.providerRecordId)
          || !sameId(published.modelRecordId, legacy.modelRecordId) || published.effort !== legacy.effort))
          throw new ProviderRoutingError('Legacy model alias conflicts with native custom model ownership; reselect after repairing the aliases.');
        if (!legacy && typeof selector === 'string' && this.observedLegacyAliases.has(selector))
          throw new ProviderRoutingError('Legacy model alias is no longer available; reselect the model.');
        let target = legacy || (published ? { kind: 'model' as const, providerRecordId: published.providerRecordId,
          modelRecordId: published.modelRecordId, ...(published.effort === undefined ? {} : { effort: published.effort }) } : undefined);
        if (!target) {
          const owner = index === undefined ? undefined : Object.entries(registry.assignments).find(([, value]) => value === index)?.[0];
          if (owner) target = aliases.get(owner);
          const stable = stableSelection(owner || selector);
          if (!target && stable) {
            const provider = Object.values(state.config.providers).find((entry) => entry.models.some((model) => sameId(model.recordId, stable.modelRecordId)));
            const providerRecordId = provider?.recordId || (mirror && sameId(mirror.modelRecordId, stable.modelRecordId) ? mirror.providerRecordId : undefined);
            if (!providerRecordId) throw new ProviderRoutingError('Selected custom model was deleted or is unavailable; reselect the model.');
            target = { kind: 'model', providerRecordId, ...stable };
          }
          if (!target && owner) throw new ProviderRoutingError('Selected custom model alias is unavailable; reselect the model.');
          // A renamed/disabled/deleted model keeps its previous readable ID resolvable to its own
          // failure, so an old page reports "disabled" or "deleted" instead of falling through to native.
          if (!target && typeof selector === 'string')
            target = this.retiredAliases.get(selector) || readableTargetIn(state.config, selector);
        }
        if (target) {
          if (mirror && sameId(mirror.providerRecordId, target.providerRecordId)
            && sameId(mirror.modelRecordId, target.modelRecordId) && mirror.effort === target.effort)
            return this.mirroredModel(mirror, state.config);
          const resolved = resolveModelTarget(state.config, target);
          if (resolved.ok === false) throw new ProviderRoutingError(resolved.diagnostic.message);
          return { kind: 'custom', source: 'selector', model: this.executionModel(resolved.provider,
            resolved.model, resolved.effort, resolved.provider, published?.identityName) };
        }
      }
      if (!internal) {
        if (mirror && !reservedNative) return this.mirroredModel(mirror, state.config);
        // A child cascade inherited no witnessed selection and carries no configured selector: the
        // only remaining decision is the explicit descendant policy, which is off by default.
        if (provenance.descendant === true) {
          const policy = state.config.routing.descendantNativeTarget;
          if (policy !== undefined && policy !== 'origin') {
            const resolved = resolveModelTarget(state.config, policy, 'routing.descendantNativeTarget');
            if (resolved.ok === false) throw new ProviderRoutingError(resolved.diagnostic.message);
            return { kind: 'custom', source: 'descendant-rule', model: this.executionModel(resolved.provider,
              resolved.model, resolved.effort, resolved.provider) };
          }
        }
        return { kind: 'origin', source: 'unclassified' };
      }
      const sourceModel = selectors.find((selector): selector is string => typeof selector === 'string' && selector.length > 0)?.replace(/^models\//, '');
      if (!sourceModel || !/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(sourceModel) || sourceModel.startsWith('models/'))
        throw new ProviderRoutingError('Internal generation has no usable source model ID.');
      let rule = state.config.routing.rules.find((item) => item.sourceModel === sourceModel);
      if (!rule && state.status === 'current') {
        try { state = this.config.registerInternalModel(sourceModel); }
        catch {
          state = this.config.reload();
          if (state.status === 'current') throw new ProviderRoutingError('Internal model mapping could not be registered; retry after the configuration is available.');
        }
        rule = state.config.routing.rules.find((item) => item.sourceModel === sourceModel);
      }
      // Do not overwrite an invalid external YAML update merely to add an observed source ID.
      // Until it is repaired, a new source follows the last valid dynamic default without persistence.
      const selected = rule?.target ?? 'default';
      const target = selected === 'default' ? state.config.routing.defaultTarget : selected;
      if (target === 'origin') {
        // Custom model IDs do not exist on Google Cloud Code; 'origin' for a custom source means its own provider.
        const published = resolveProviderNativeVariant(direct, sourceModel)
          || resolveProviderNativeVariant(direct, `models/${sourceModel}`);
        const customSource = published || aliases.get(sourceModel) || readableTargetIn(state.config, sourceModel);
        if (customSource) {
          const resolved = resolveModelTarget(state.config, {
            kind: 'model',
            providerRecordId: customSource.providerRecordId,
            modelRecordId: customSource.modelRecordId,
            ...(customSource.effort === undefined ? {} : { effort: customSource.effort }),
          });
          if (resolved.ok === false) throw new ProviderRoutingError(resolved.diagnostic.message);
          return { kind: 'custom', source: 'internal-rule', model: this.executionModel(resolved.provider,
            resolved.model, resolved.effort, resolved.provider, published?.identityName) };
        }
        return { kind: 'origin', source: 'internal-rule' };
      }
      const resolved = resolveModelTarget(state.config, target);
      if (resolved.ok === false) throw new ProviderRoutingError(resolved.diagnostic.message);
      return { kind: 'custom', source: 'internal-rule', model: this.executionModel(resolved.provider,
        resolved.model, resolved.effort, resolved.provider) };
    } catch (error) {
      if (error instanceof ProviderRoutingError) throw error;
      if (error instanceof SessionModelSnapshotError) throw new ProviderRoutingError(error.message);
      // Never include arbitrary codec, parser, or filesystem details that might contain credential values.
      throw new ProviderRoutingError('Provider configuration or credentials are unavailable; repair them before generation.');
    }
  }

  /** Management/native selection adapters explicitly invoke this on selection or effort changes. */
  selectSession(sessionId: string, role: SessionModelRole, target: ModelTarget, expectedRevision: string | null) {
    return this.sessions.select(sessionId, role, target, this.config.reload().config, expectedRevision);
  }

  /** The verified native-selection owner calls this once per selection event, not once per generation request. */
  clearSessionSelection(sessionId: string, role: SessionModelRole, expectedRevision: string | null) {
    return this.sessions.clearSelection(sessionId, role, expectedRevision);
  }

  watch(): void { this.config.reload(); this.config.watch(); }
  close(): void { this.closeSubscription(); this.config.close(); }

  private mirroredModel(mirror: SessionModelSnapshot, config: ProviderConfig): ProviderGenerationResolution {
    const execution = getExecutionSelection(mirror, config);
    return { kind: 'custom', source: 'session', model: this.executionModel(execution.provider as ProviderRecord,
      execution.model, execution.effort, execution.currentProvider as ProviderRecord) };
  }

  private variantModel(variant: NativeVariantSpec, resolveCredentials = true): CustomModel {
    return this.executionModel(variant.provider, variant.model, variant.effort, variant.provider, variant.identityName, resolveCredentials);
  }

  private executionModel(provider: ProviderRecord, model: ProviderModel, effort: string | undefined,
    credentialProvider: ProviderRecord, identityName?: string, resolveCredentials = true): CustomModel {
    const authentication = resolveCredentials ? this.credentials.resolve(credentialProvider) : { apiKey: '', headers: {} };
    const protocol = apiFormat(provider.api);
    const efforts = model.reasoningEfforts;
    const wire = effort !== undefined && efforts ? efforts[effort] : undefined;
    const options = { ...provider, ...model } as Record<string, unknown>;
    for (const key of ['recordId', 'models', 'id', 'name', 'api', 'baseURL', 'apiKeyEnv', 'displayName',
      'input', 'reasoningEfforts', 'defaultReasoningEffort', 'nativeRoles', 'enabled']) delete options[key];
    return {
      ...options,
      name: identityName || `models/record-${model.recordId.toLowerCase()}${effort === undefined ? '' : `-${effort}`}`,
      displayName: model.name || model.id, description: String(model.description || ''),
      provider: protocol === 'openai-responses' ? 'openai' : protocol,
      apiFormat: protocol, apiUrl: provider.baseURL, apiKey: authentication.apiKey,
      externalModelName: model.id, providerRecordId: provider.recordId, modelRecordId: model.recordId,
      customHeaders: authentication.headers, encrypted: false, encryptedHeaders: false,
      nativeRoles: model.nativeRoles, enabled: provider.enabled !== false && model.enabled !== false,
      supportsVision: (model.input || ['text']).includes('image'), supportsThinking: !!efforts && Object.keys(efforts).length > 0,
      contextWindow: model.contextWindow, maxOutputTokens: model.maxTokens,
      // Absence also omits any stale native effort. Selection keys are never sent as assumed wire spellings.
      reasoningEffortWire: typeof wire === 'string' && wire.length > 0 ? wire : null,
    } as CustomModel;
  }
}

const runtimes = new Map<string, ProviderRuntime>();
export function getProviderRuntime(directory: string, codec: SecretCodec): ProviderRuntime {
  const resolved = path.resolve(directory);
  let runtime = runtimes.get(resolved);
  if (!runtime) { runtime = new ProviderRuntime(resolved, codec); runtimes.set(resolved, runtime); }
  return runtime;
}
export function closeProviderRuntimes(): void {
  for (const runtime of runtimes.values()) runtime.close();
  runtimes.clear();
}
export const isKnownInternalRequestType = (value: unknown): boolean => typeof value === 'string' && AUXILIARY_PURPOSES.has(value);
