/** Trusted native picker/prepared events → persistent role mirrors. No Electron or application RPC dependency. */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { parseDocument } from 'yaml';
import type { ProviderRuntime, GenerationProvenance } from './providerRuntime';
import { resolveProviderNativeVariant, type ProviderNativeCatalog } from './providerNativeCatalog';
import { isReasoningEffortKey, type ModelTarget, type ProviderConfig, type ReasoningEffort } from './providerConfig';
import { captureModelSelection, getExecutionSelection, SessionModelSnapshotError, type SessionModelRole,
  type SessionModelSnapshot, type SessionModelSnapshotErrorCode, type SessionModelState } from './sessionModelSnapshots';

export interface NativeModelSelection { value: string | number; modelId?: string; effort?: string }
export type NativeSelectionEvent =
  | { kind: 'model-picked'; role: SessionModelRole; conversationId?: string; fallbackConversationId?: string; selection: NativeModelSelection }
  | { kind: 'default-model-picked'; role: 'orchestrator' | 'executor'; selection: NativeModelSelection }
  | { kind: 'defaults-picked'; selections: { orchestrator: NativeModelSelection; executor: NativeModelSelection } }
  | { kind: 'cascade-started'; cascadeId: string; requestedCascadeId?: string; selection?: NativeModelSelection }
  | { kind: 'side-question-prepared'; cascadeId: string; inherited: boolean; selection?: NativeModelSelection; configuredModel?: number }
  | { kind: 'generation-prepared'; cascadeId: string; clientMessageId?: string; mode: 'chat' | 'orchestrator' | 'inherited';
      selections: Partial<Record<SessionModelRole, NativeModelSelection>>;
      configuredModels: { planModel?: number; executionModel?: number }; executorInheritedPlanner?: boolean };
export interface NativeSelectionRecordResult {
  kind: 'prepared' | 'intent' | 'bound' | 'ignored';
  sessionId?: string;
  roles?: SessionModelRole[];
  persisted?: boolean;
  reason?: string;
}
export type NativeSelectionErrorCode = 'invalid-event' | 'invalid-selector' | 'metadata-unavailable'
  | 'selection-unavailable' | 'selection-conflict' | 'role-unresolved' | 'ambiguous-role' | 'session-changed'
  | 'storage-failed' | 'capacity-exceeded';
export class ProviderNativeSelectionError extends Error {
  readonly status = 503;
  constructor(readonly code: NativeSelectionErrorCode, message: string) { super(message); this.name = 'ProviderNativeSelectionError'; }
}
/** A stored choice the current configuration can no longer execute; these keep their own message. */
const selectionUnavailableCodes = new Set<SessionModelSnapshotErrorCode>([
  'missing-provider', 'missing-model', 'provider-disabled', 'model-disabled', 'effort-unavailable', 'effort-required',
]);
interface Registry { assignments: Record<string, number>; reserved: number[] }
interface BoundSelection { selection: NativeModelSelection; aliases: Set<string>; target?: ModelTarget }
interface PreparedSession { scopeId: string; bindings: Partial<Record<SessionModelRole, BoundSelection>> }
interface Intent { selection: NativeModelSelection; expires: number }
export interface ProviderNativeSelectionHostOptions { clock?: () => number; maxPending?: number; maxSessions?: number; intentLifetimeMs?: number }
const ROLES: SessionModelRole[] = ['chat', 'orchestrator', 'executor'];
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const STABLE = new RegExp(`^(?:models/)?(?:custom|record)-(${UUID})(?:-([a-z]+))?$`, 'i');
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const equalId = (left: string, right: string): boolean => left.toLowerCase() === right.toLowerCase();
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
function fail(code: NativeSelectionErrorCode, message: string): never { throw new ProviderNativeSelectionError(code, message); }
function text(value: unknown, optional = false): string | undefined {
  if (value === undefined && optional) return undefined;
  if (typeof value !== 'string' || !value || value.length > 512 || value !== value.trim() || /[\u0000-\u0020\u007f]/.test(value))
    fail('invalid-event', 'A bounded native session or scope identifier is required.');
  return value as string;
}
function keys(value: Record<string, unknown>, allowed: string[]): void {
  if (Object.keys(value).some((key) => !allowed.includes(key))) fail('invalid-event', 'Native selection event contains unsupported fields.');
}
function selection(value: unknown): NativeModelSelection {
  if (!object(value)) fail('invalid-selector', 'A native model selector is required.');
  keys(value, ['value', 'modelId', 'effort']);
  if (!(typeof value.value === 'number' && Number.isSafeInteger(value.value) && value.value > 0)
      && !(typeof value.value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,511}$/.test(value.value)))
    fail('invalid-selector', 'The native model selector is invalid or unspecified.');
  if (value.modelId !== undefined && (typeof value.modelId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,511}$/.test(value.modelId)))
    fail('invalid-selector', 'The native catalog model ID is invalid.');
  if (value.effort !== undefined && (typeof value.effort !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(value.effort)))
    fail('invalid-selector', 'The native reasoning level is invalid.');
  return clone(value) as unknown as NativeModelSelection;
}
function role(value: unknown): SessionModelRole {
  if (!ROLES.includes(value as SessionModelRole)) fail('invalid-event', 'The native selection role is unsupported.');
  return value as SessionModelRole;
}
/** Copy only the witnessed contract; prompts, keys, arbitrary flags and unknown event kinds are refused. */
export function validateNativeSelectionEvent(input: unknown): NativeSelectionEvent {
  if (!object(input) || typeof input.kind !== 'string') fail('invalid-event', 'A native selection event is required.');
  if (input.kind === 'model-picked' || input.kind === 'default-model-picked') {
    const isDefault = input.kind === 'default-model-picked';
    keys(input, isDefault ? ['kind', 'role', 'selection'] : ['kind', 'role', 'selection', 'conversationId', 'fallbackConversationId']);
    const selectedRole = role(input.role);
    if (isDefault && selectedRole === 'chat') fail('invalid-event', 'Chat is not an observed global role default.');
    return { kind: input.kind, role: selectedRole, selection: selection(input.selection),
      ...(!isDefault && input.conversationId !== undefined ? { conversationId: text(input.conversationId) } : {}),
      ...(!isDefault && input.fallbackConversationId !== undefined ? { fallbackConversationId: text(input.fallbackConversationId) } : {}) } as NativeSelectionEvent;
  }
  if (input.kind === 'defaults-picked') {
    keys(input, ['kind', 'selections']);
    if (!object(input.selections)) fail('invalid-event', 'Native role defaults are missing.');
    keys(input.selections, ['orchestrator', 'executor']);
    return { kind: input.kind, selections: { orchestrator: selection(input.selections.orchestrator), executor: selection(input.selections.executor) } };
  }
  if (input.kind === 'cascade-started') {
    keys(input, ['kind', 'cascadeId', 'requestedCascadeId', 'selection']);
    return { kind: input.kind, cascadeId: text(input.cascadeId)!,
      ...(input.requestedCascadeId === undefined ? {} : { requestedCascadeId: text(input.requestedCascadeId) }),
      ...(input.selection === undefined ? {} : { selection: selection(input.selection) }) };
  }
  if (input.kind === 'side-question-prepared') {
    keys(input, ['kind', 'cascadeId', 'inherited', 'selection', 'configuredModel']);
    const cascadeId = text(input.cascadeId)!;
    if (typeof input.inherited !== 'boolean') fail('invalid-event', 'The side question inheritance witness is required.');
    if (input.inherited) {
      if (input.selection !== undefined || input.configuredModel !== undefined)
        fail('invalid-event', 'Inherited side questions cannot claim a witnessed model.');
      return { kind: input.kind, cascadeId, inherited: true };
    }
    const choice = selection(input.selection);
    if (typeof input.configuredModel !== 'number' || !Number.isSafeInteger(input.configuredModel) || input.configuredModel <= 0
      || choice.value !== input.configuredModel)
      fail('selection-conflict', 'The side question selector must match its actual configured model.');
    return { kind: input.kind, cascadeId, inherited: false, selection: choice, configuredModel: input.configuredModel };
  }
  if (input.kind !== 'generation-prepared') fail('invalid-event', 'The native selection event kind is unsupported.');
  keys(input, ['kind', 'cascadeId', 'clientMessageId', 'mode', 'selections', 'configuredModels', 'executorInheritedPlanner']);
  if (!['chat', 'orchestrator', 'inherited'].includes(input.mode as string) || !object(input.selections) || !object(input.configuredModels))
    fail('invalid-event', 'Native generation selection metadata is incomplete.');
  keys(input.selections, ROLES); keys(input.configuredModels, ['planModel', 'executionModel']);
  const selections: Partial<Record<SessionModelRole, NativeModelSelection>> = {};
  for (const [key, value] of Object.entries(input.selections)) selections[role(key)] = selection(value);
  const configuredModels: { planModel?: number; executionModel?: number } = {};
  for (const [key, value] of Object.entries(input.configuredModels)) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) fail('invalid-event', 'Native planner selectors are invalid.');
    configuredModels[key] = value;
  }
  if (input.executorInheritedPlanner !== undefined && input.executorInheritedPlanner !== true)
    fail('invalid-event', 'The collapsed native role witness is invalid.');
  return { kind: input.kind, cascadeId: text(input.cascadeId)!, mode: input.mode as 'chat' | 'orchestrator' | 'inherited', selections,
    configuredModels, ...(input.clientMessageId === undefined ? {} : { clientMessageId: text(input.clientMessageId) }),
    ...(input.executorInheritedPlanner === true ? { executorInheritedPlanner: true } : {}) };
}
function sameTarget(left: Pick<ModelTarget, 'providerRecordId' | 'modelRecordId' | 'effort'>, right: Pick<ModelTarget, 'providerRecordId' | 'modelRecordId' | 'effort'>): boolean {
  return equalId(left.providerRecordId, right.providerRecordId) && equalId(left.modelRecordId, right.modelRecordId) && left.effort === right.effort;
}
function targetOf(snapshot: SessionModelSnapshot): ModelTarget {
  return { kind: 'model', providerRecordId: snapshot.providerRecordId, modelRecordId: snapshot.modelRecordId,
    ...(snapshot.effort === undefined ? {} : { effort: snapshot.effort }) };
}
function stableAliases(target: ModelTarget): string[] {
  const suffix = target.effort === undefined ? '' : `-${target.effort}`, uuid = target.modelRecordId.toLowerCase();
  return [`custom-${uuid}${suffix}`, `models/custom-${uuid}${suffix}`, `record-${uuid}${suffix}`, `models/record-${uuid}${suffix}`];
}
function selectorValues(value: NativeModelSelection): Array<string | number> {
  return value.modelId === undefined ? [value.value] : [value.value, value.modelId];
}
function indexOf(value: string | number): number | undefined {
  const match = typeof value === 'string' ? /^(?:models\/)?MODEL_PLACEHOLDER_M(0|[1-9]\d*)$/.exec(value) : undefined;
  const numeric = typeof value === 'number' ? value : /^\d+$/.test(value) ? Number(value) : undefined;
  const index = match ? Number(match[1]) : numeric === undefined ? undefined : numeric - 1000;
  return Number.isSafeInteger(index) && index >= 0 && index <= 650 ? index : undefined;
}

/** The factory shares provenance with the proxy only inside this host process; persisted custom mirrors also survive restart. */
export class ProviderNativeSelectionHost {
  readonly capabilities = Object.freeze({ preparedConversationGeneration: true, preparedSideQuestionGeneration: true, awaitHostPersistence: true,
    pureNativeInheritedPassthrough: true, inferredSubagentRoles: false, unscopedPickerReselection: false });
  private readonly pending = new Map<string, Map<SessionModelRole, Intent>>();
  private readonly prepared = new Map<string, PreparedSession>();
  private readonly clock: () => number;
  private readonly maxPending: number;
  private readonly maxSessions: number;
  private readonly lifetime: number;
  constructor(readonly runtime: ProviderRuntime, options: ProviderNativeSelectionHostOptions = {}) {
    this.clock = options.clock || Date.now; this.maxPending = options.maxPending ?? 512;
    this.maxSessions = options.maxSessions ?? 2048; this.lifetime = options.intentLifetimeMs ?? 300_000;
    if (![this.maxPending, this.maxSessions, this.lifetime].every((value) => Number.isSafeInteger(value) && value > 0))
      fail('invalid-event', 'Native selection host limits must be positive integers.');
  }

  record(input: unknown, scopeId = 'default'): NativeSelectionRecordResult {
    const event = validateNativeSelectionEvent(input); text(scopeId);
    if (!this.runtime.enabled()) return { kind: 'ignored', reason: 'providers-disabled' };
    this.expire();
    if (event.kind === 'default-model-picked' || event.kind === 'defaults-picked')
      return { kind: 'ignored', reason: 'global-defaults-do-not-update-existing-sessions' };
    if (event.kind === 'model-picked') {
      // A primary draft owns its choice; its parent's fallback ID is not permission to edit the parent session.
      const owner = event.conversationId;
      if (!owner) return { kind: 'ignored', reason: 'picker-has-no-correlatable-session' };
      const key = `${scopeId}\0${owner}`;
      if (!this.pending.has(key) && this.pending.size >= this.maxPending) fail('capacity-exceeded', 'Too many pending native selections.');
      const choices = this.pending.get(key) || new Map<SessionModelRole, Intent>();
      choices.set(event.role, { selection: event.selection, expires: this.clock() + this.lifetime }); this.pending.set(key, choices);
      return { kind: 'intent' };
    }
    if (event.kind === 'cascade-started') {
      if (event.requestedCascadeId && event.requestedCascadeId !== event.cascadeId) {
        const oldKey = `${scopeId}\0${event.requestedCascadeId}`, newKey = `${scopeId}\0${event.cascadeId}`;
        const previous = this.pending.get(oldKey);
        if (previous) {
          if (this.pending.has(newKey)) fail('selection-conflict', 'Two draft selections claim the same actual native session.');
          this.pending.delete(oldKey); this.pending.set(newKey, previous);
        }
      }
      return { kind: 'bound', sessionId: event.cascadeId };
    }
    try {
      if (event.kind === 'side-question-prepared') {
        if (event.inherited) {
          // No parent identifier is accepted here: server-managed inheritance does not prove a role or selection.
          if (Object.keys(this.runtime.sessions.load(event.cascadeId)?.selections || {}).length)
            fail('role-unresolved', 'The side question has no witnessed model; its existing provider mirror cannot be substituted.');
          this.prepared.delete(event.cascadeId);
          return { kind: 'prepared', sessionId: event.cascadeId, roles: [], persisted: false, reason: 'side-question-unresolved-selection' };
        }
        return this.prepare({ kind: 'generation-prepared', cascadeId: event.cascadeId, mode: 'chat',
          selections: { chat: event.selection! }, configuredModels: { planModel: event.configuredModel! } }, scopeId);
      }
      return this.prepare(event, scopeId);
    }
    catch (error) {
      if (error instanceof ProviderNativeSelectionError) throw error;
      // A selection whose record was deleted, disabled, or whose effort was removed is a configuration
      // conflict, not a storage failure: name the cause instead of blaming persistence.
      if (error instanceof SessionModelSnapshotError) {
        const code = selectionUnavailableCodes.has(error.code) ? 'selection-unavailable' : 'storage-failed';
        if (code === 'selection-unavailable') throw new ProviderNativeSelectionError(code, error.message);
      }
      // Codecs and filesystem exceptions may contain private paths or pasted data. Never relay them into a page.
      throw new ProviderNativeSelectionError('storage-failed', 'The native session selection could not be persisted; retry after resolving the session/configuration conflict.');
    }
  }

  /** Only real cascade labels are considered. hashedsession_id, body flags, and a global "last session" are never used. */
  provenance(labels: unknown, selectors: unknown[]): GenerationProvenance | undefined {
    if (!this.runtime.enabled() || !object(labels) || labels.cascade_id === undefined) return undefined;
    const id = text(labels.cascade_id)!;
    if (!Array.isArray(selectors) || selectors.length > 32) fail('invalid-selector', 'A bounded selector list is required.');
    const values = selectors.filter((item): item is string | number => typeof item === 'string' || typeof item === 'number');
    if (typeof labels.model_enum === 'string' || typeof labels.model_enum === 'number') values.push(labels.model_enum);
    const observed = this.prepared.get(id);
    const current = this.runtime.sessions.load(id);
    const registry = this.registry();
    let bindings = observed?.bindings;
    if (!bindings && current) {
      // Restart recovery only recovers exact custom selectors; it cannot invent which native model was picked.
      bindings = {};
      for (const [key, saved] of Object.entries(current.selections)) bindings[key] = this.savedBinding(saved, registry);
    }
    if (!bindings) {
      const ancestors = [labels.root_cascade_id, labels.parent_cascade_id].filter((item): item is string => typeof item === 'string' && !!item);
      if (ancestors.some((ancestor) => this.prepared.has(ancestor) || this.runtime.sessions.load(ancestor))
          && values.some((value) => this.customLooking(value, registry)))
        fail('role-unresolved', 'A child request has no witnessed role selection; its parent session mirror cannot be substituted.');
      return undefined;
    }
    const matches = Object.entries(bindings).filter(([, bound]) => values.some((value) => bound.aliases.has(String(value))))
      .sort(([left], [right]) => ROLES.indexOf(left as SessionModelRole) - ROLES.indexOf(right as SessionModelRole));
    if (!matches.length) return undefined;
    const config = matches.some(([key]) => !!current?.selections[key]) ? this.runtime.config.reload().config : undefined;
    // Validate every matching role before choosing a canonical one; an unavailable secondary role cannot be hidden.
    const executions = matches.map(([key, bound]) => {
      const saved = current?.selections[key];
      if (bound.target ? !saved || !sameTarget(bound.target, saved) : !!saved)
        fail('session-changed', 'The session selection changed after native preparation; prepare the request again.');
      return saved ? getExecutionSelection(saved, config!) : undefined;
    });
    const [selectedRole, bound] = matches[0], execution = executions[0];
    if (matches.length > 1 && !matches.every(([, other], index) => {
      const candidate = executions[index];
      if (!bound.target || !other.target) {
        return !bound.target && !other.target && !execution && !candidate
          && String(bound.selection.value) === String(other.selection.value)
          && bound.selection.effort === other.selection.effort
          && (bound.selection.modelId === undefined || other.selection.modelId === undefined
            || bound.selection.modelId === other.selection.modelId);
      }
      return sameTarget(bound.target, other.target) && !!execution && !!candidate
        && equalId(execution.currentProvider.recordId, candidate.currentProvider.recordId)
        && isDeepStrictEqual({ provider: execution.provider, model: execution.model, effort: execution.effort },
          { provider: candidate.provider, model: candidate.model, effort: candidate.effort });
    })) fail('ambiguous-role', 'The requested selector belongs to multiple session roles with different execution settings; native role provenance is required.');
    // Equivalent roles keep their independent mirrors. This deterministic choice is not a claim about the native caller's role.
    return { sessionId: id, role: selectedRole as SessionModelRole, ...(bound.target ? {} : { explicitlySelectedNative: true }) };
  }

  /**
   * Remote Control and other frontends never run the local preload relay, so a cascade can arrive
   * without a prepared witness. Its own selector is then adopted into that cascade's mirror.
   *
   * A root cascade is authoritative for itself. A descendant is adopted only when one of its
   * ancestors is already a tracked provider session (the orchestrator's executor phase), so an
   * unrelated child never runs a custom model. Nothing is ever borrowed from the ancestor mirror:
   * the descendant gets its own entry, and only reachability is shared.
   */
  adoptUnwitnessedSelection(labels: unknown, selectors: unknown[]): GenerationProvenance | undefined {
    if (!this.runtime.enabled() || !object(labels)) return undefined;
    const cascadeId = text(labels.cascade_id, true);
    if (!cascadeId) return undefined;
    const root = text(labels.root_cascade_id, true), parent = text(labels.parent_cascade_id, true);
    const isRoot = (root === undefined || root === cascadeId) && (parent === undefined || parent === cascadeId);
    if (!isRoot) {
      const ancestors = [root, parent].filter((id): id is string => !!id && id !== cascadeId);
      if (!ancestors.some((id) => !!this.runtime.sessions.load(id))) return undefined;
    }
    if (this.prepared.has(cascadeId)) return undefined;
    try {
      const catalog = this.runtime.nativeCatalog(), config = this.runtime.config.reload().config;
      const state = this.runtime.sessions.load(cascadeId), registry = this.registry();
      let chosen: BoundSelection | undefined;
      for (const selector of selectors) {
        if (typeof selector !== 'string' || !selector) continue;
        // Adoption needs a target this runtime knows, including a renamed model's previous ID.
        if (!resolveProviderNativeVariant(catalog, selector) && !this.runtime.retiredTarget(selector)) continue;
        const bound = this.bind({ value: selector }, catalog, config, state, registry);
        if (bound.target) { chosen = bound; break; }
      }
      if (!chosen?.target) return undefined;
      const next: SessionModelState = state ? clone(state)
        : { schemaVersion: 1, sessionId: cascadeId, revision: 'new', selections: {} };
      const entries = Object.entries(next.selections) as [SessionModelRole, SessionModelSnapshot][];
      const existing = entries.find(([, saved]) => sameTarget(saved, chosen!.target!));
      const role: SessionModelRole = existing ? existing[0] : 'chat';
      if (!existing) {
        next.selections[role] = captureModelSelection(config, chosen.target);
        this.runtime.sessions.save(next, state?.revision ?? null);
      }
      return { sessionId: cascadeId, role };
    } catch (error) {
      if (error instanceof ProviderNativeSelectionError) throw error;
      throw new ProviderNativeSelectionError('storage-failed',
        'The native session selection could not be persisted; retry after resolving the session/configuration conflict.');
    }
  }

  /** A renderer's lifetime does not own durable custom mirrors. It only owns its uncommitted intentions and witnesses. */
  releaseScope(scopeId: string): void {
    text(scopeId);
    for (const key of this.pending.keys()) if (key.startsWith(`${scopeId}\0`)) this.pending.delete(key);
    for (const [id, value] of this.prepared) if (value.scopeId === scopeId) this.prepared.delete(id);
  }

  private prepare(event: Extract<NativeSelectionEvent, { kind: 'generation-prepared' }>, scopeId: string): NativeSelectionRecordResult {
    const catalog = this.runtime.nativeCatalog(), config = this.runtime.config.reload().config;
    const state = this.runtime.sessions.load(event.cascadeId), registry = this.registry();
    if (!event.selections.chat) fail('role-unresolved', 'The native prepared generation has no witnessed chat selector.');
    const bindings: PreparedSession['bindings'] = {};
    for (const [key, value] of Object.entries(event.selections)) bindings[key] = this.bind(value, catalog, config, state, registry);
    const involvesCustom = Object.values(bindings).some((bound) => !!bound.target) || Object.keys(state?.selections || {}).length > 0;
    if (event.mode === 'inherited') {
      if (involvesCustom) fail('role-unresolved', 'Inherited native role configuration is unresolved for this provider session.');
      this.remember(event.cascadeId, { scopeId, bindings: { chat: bindings.chat } });
      return { kind: 'prepared', sessionId: event.cascadeId, roles: [], persisted: false, reason: 'pure-native-inherited' };
    }
    if (event.mode === 'chat' && (bindings.orchestrator || bindings.executor)) fail('role-unresolved', 'Chat preparation contains unsupported role selections.');
    if (event.mode === 'orchestrator') {
      const witnessed = !!bindings.orchestrator && !!bindings.executor && event.configuredModels.planModel === event.selections.orchestrator?.value
        && (event.configuredModels.executionModel === event.selections.executor?.value
          || (event.executorInheritedPlanner === true && event.configuredModels.executionModel === undefined
            && event.selections.orchestrator?.value === event.selections.executor?.value));
      if (!witnessed) {
        if (involvesCustom) fail('role-unresolved', 'Native orchestrator/executor selectors are incomplete; provider role mirrors were not changed.');
        this.remember(event.cascadeId, { scopeId, bindings: { chat: bindings.chat } });
        return { kind: 'prepared', sessionId: event.cascadeId, roles: [], persisted: false, reason: 'pure-native-unresolved-roles' };
      }
    }
    const intentKey = `${scopeId}\0${event.cascadeId}`, intentions = this.pending.get(intentKey);
    const next: SessionModelState = state ? clone(state) : { schemaVersion: 1, sessionId: event.cascadeId, revision: 'new', selections: {} };
    let changed = false;
    const applied: SessionModelRole[] = [];
    for (const [key, bound] of Object.entries(bindings)) {
      const selectedRole = key as SessionModelRole, saved = next.selections[selectedRole], intent = intentions?.get(selectedRole);
      const explicitReselection = !!intent && this.sameSelection(intent.selection, bound.selection, catalog, config, state, registry);
      if (bound.target) {
        if (saved && sameTarget(saved, bound.target) && !explicitReselection) getExecutionSelection(saved, config);
        else { next.selections[selectedRole] = captureModelSelection(config, bound.target); changed = true; }
      } else if (saved) { delete next.selections[selectedRole]; changed = true; }
      if (explicitReselection) applied.push(selectedRole);
    }
    // One session-wide CAS commits every role together, or none; never leave half of an orchestrator pair saved.
    if (changed) this.runtime.sessions.save(next, state?.revision ?? null);
    else if ((this.runtime.sessions.load(event.cascadeId)?.revision ?? null) !== (state?.revision ?? null))
      fail('session-changed', 'Another client changed the session during native preparation.');
    this.remember(event.cascadeId, { scopeId, bindings });
    for (const selectedRole of applied) intentions!.delete(selectedRole);
    if (intentions && !intentions.size) this.pending.delete(intentKey);
    return { kind: 'prepared', sessionId: event.cascadeId, roles: Object.keys(bindings) as SessionModelRole[], persisted: changed };
  }

  private sameSelection(left: NativeModelSelection, right: NativeModelSelection, catalog: ProviderNativeCatalog,
    config: ProviderConfig, state: SessionModelState | null, registry: Registry): boolean {
    const a = this.bind(left, catalog, config, state, registry), b = this.bind(right, catalog, config, state, registry);
    return a.target && b.target ? sameTarget(a.target, b.target) : !a.target && !b.target
      && selectorValues(a.selection).some((value) => b.aliases.has(String(value)));
  }
  private bind(value: NativeModelSelection, catalog: ProviderNativeCatalog, config: ProviderConfig,
    state: SessionModelState | null, registry: Registry): BoundSelection {
    const values = selectorValues(value), found: ModelTarget[] = [], native: Array<string | number> = [];
    for (const candidate of values) {
      const variant = resolveProviderNativeVariant(catalog, candidate);
      if (variant) { found.push({ kind: 'model', providerRecordId: variant.providerRecordId, modelRecordId: variant.modelRecordId,
        ...(variant.effort === undefined ? {} : { effort: variant.effort }) }); continue; }
      // A renamed model still answers its previous readable ID.
      const retired = this.runtime.retiredTarget(candidate);
      if (retired) { found.push(retired); continue; }
      const index = indexOf(candidate);
      if (index !== undefined && registry.reserved.includes(index)) { native.push(candidate); continue; }
      const owner = index === undefined ? undefined : Object.entries(registry.assignments).find(([, assigned]) => assigned === index)?.[0];
      const stable = typeof (owner || candidate) === 'string' ? STABLE.exec(String(owner || candidate)) : undefined;
      if (stable) {
        const saved = Object.values(state?.selections || {}).find((item) => equalId(item.modelRecordId, stable[1]));
        const provider = Object.values(config.providers).find((item) => item.models.some((model) => equalId(model.recordId, stable[1])));
        const effort = stable[2]?.toLowerCase() as ReasoningEffort | undefined;
        if (!provider && !saved || effort !== undefined && !isReasoningEffortKey(effort))
          fail('selection-unavailable', 'The selected provider model or effort is unavailable; reselect it.');
        found.push({ kind: 'model', providerRecordId: provider?.recordId || saved!.providerRecordId,
          modelRecordId: stable[1].toLowerCase(), ...(effort === undefined ? {} : { effort }) }); continue;
      }
      if (owner || this.customLooking(candidate, registry)) fail('selection-unavailable', 'The selected custom model identity is unavailable; reselect it.');
      native.push(candidate);
    }
    // A readable model ID changes when the model is renamed, so a page or pending intent can resend
    // the old spelling beside the current enum. An unresolvable string cannot own a published ID, so
    // the enum stays authoritative; a published selector naming another model still conflicts below.
    if (found.length && native.length && found.every((item) => sameTarget(item, found[0]))
      && native.every((item) => typeof item === 'string'))
      native.length = 0;
    if (found.length && (native.length || found.some((item) => !sameTarget(item, found[0]))))
      fail('selection-conflict', 'Native selector aliases disagree about the selected model.');
    const target = found[0];
    if (target && value.effort !== undefined && value.effort !== target.effort)
      fail('selection-conflict', 'Native family effort metadata disagrees with the selected variant.');
    const aliases = new Set(values.map(String));
    if (target) {
      for (const alias of stableAliases(target)) aliases.add(alias);
      for (const alias of this.runtime.knownAliases(target)) aliases.add(alias);
      for (const item of catalog.variants) if (sameTarget(target, item)) {
        [item.identityName, item.catalogId, `models/${item.catalogId}`, item.placeholderId, `models/${item.placeholderId}`, String(item.placeholderValue)].forEach((alias) => aliases.add(alias));
      }
      for (const [name, assigned] of Object.entries(registry.assignments)) if (stableAliases(target).some((alias) => equalId(alias, name)))
        [String(1000 + assigned), `MODEL_PLACEHOLDER_M${assigned}`, `models/MODEL_PLACEHOLDER_M${assigned}`].forEach((alias) => aliases.add(alias));
    }
    return { selection: clone(value), aliases, ...(target ? { target } : {}) };
  }
  private savedBinding(saved: SessionModelSnapshot, registry: Registry): BoundSelection {
    const target = targetOf(saved), aliases = new Set(stableAliases(target));
    // Model IDs are readable now, so a stored mirror must match the catalog's current spellings.
    try {
      for (const item of this.runtime.nativeCatalog().variants)
        if (sameTarget(target, item))
          [item.catalogId, `models/${item.catalogId}`, item.identityName].forEach((alias) => aliases.add(alias));
      // A renamed model keeps answering its previous readable ID for this same mirror.
      for (const alias of this.runtime.knownAliases(target)) aliases.add(alias);
    } catch {
      // An unreadable catalog is reported where the generation is resolved.
    }
    for (const [name, index] of Object.entries(registry.assignments)) if ([...aliases].some((alias) => equalId(alias, name)) && !registry.reserved.includes(index))
      [String(1000 + index), `MODEL_PLACEHOLDER_M${index}`, `models/MODEL_PLACEHOLDER_M${index}`].forEach((alias) => aliases.add(alias));
    return { target, aliases, selection: { value: stableAliases(target)[0], ...(target.effort === undefined ? {} : { effort: target.effort }) } };
  }
  private customLooking(value: string | number, registry: Registry): boolean {
    const index = indexOf(value);
    if (index !== undefined) return !registry.reserved.includes(index);
    if (typeof value !== 'string') return false;
    if (/^(?:models\/)?(?:custom-|record-|MODEL_PLACEHOLDER_M)/i.test(value)) return true;
    // Readable catalog IDs carry no prefix, so ownership comes from the published catalog itself.
    try {
      return !!resolveProviderNativeVariant(this.runtime.nativeCatalog(), value);
    } catch {
      return false;
    }
  }
  private registry(): Registry {
    try {
      const filename = path.join(this.runtime.directory, 'custom_model_identities.json');
      const stat = fs.lstatSync(filename);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4 * 1024 * 1024) throw new Error();
      const raw = fs.readFileSync(filename, 'utf8');
      if (parseDocument(raw, { version: '1.2', uniqueKeys: true }).errors.length) throw new Error();
      const value: unknown = JSON.parse(raw);
      if (!object(value) || value.version !== 1 || !object(value.assignments) || !Array.isArray(value.reserved)) throw new Error();
      const valid = (item: unknown): boolean => typeof item === 'number' && Number.isInteger(item) && item >= 0 && item <= 650;
      const assignments = Object.entries(value.assignments);
      if (assignments.some(([key, item]) => !key || ['__proto__', 'constructor', 'prototype'].includes(key) || !valid(item))
        || value.reserved.some((item) => !valid(item)) || new Set(assignments.map(([, item]) => item)).size !== assignments.length) throw new Error();
      return value as unknown as Registry;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { assignments: {}, reserved: [] };
      throw new ProviderNativeSelectionError('metadata-unavailable', 'Native identity metadata is invalid or unavailable.');
    }
  }
  private remember(id: string, value: PreparedSession): void {
    if (!this.prepared.has(id) && this.prepared.size >= this.maxSessions) this.prepared.delete(this.prepared.keys().next().value!);
    this.prepared.set(id, value);
  }
  private expire(): void {
    for (const [key, choices] of this.pending) {
      for (const [selectedRole, intent] of choices) if (intent.expires <= this.clock()) choices.delete(selectedRole);
      if (!choices.size) this.pending.delete(key);
    }
  }
}

const hosts = new WeakMap<ProviderRuntime, ProviderNativeSelectionHost>();
export function getProviderNativeSelectionHost(runtime: ProviderRuntime): ProviderNativeSelectionHost {
  let host = hosts.get(runtime);
  if (!host) { host = new ProviderNativeSelectionHost(runtime); hosts.set(runtime, host); }
  return host;
}

export interface NativeSelectionRelayHost {
  record(input: unknown, scopeId: string): NativeSelectionRecordResult | Promise<NativeSelectionRecordResult>;
  releaseScope(scopeId: string): void;
}
export type NativeSelectionJavaScriptRunner = (source: string) => Promise<unknown>;
export interface NativeSelectionRelay {
  readonly scopeId: string;
  readonly ready: Promise<void>;
  readonly done: Promise<void>;
  close(): Promise<void>;
}
export interface NativeSelectionRelayOptions { scopeId?: string; maxPendingEvents?: number; onError?: (error: Error) => void }

/** Serialized into main world. There is no publish method and no API for application transports, tokens, or core. */
function installRelay(namespace: string, maximum: number): Promise<boolean> {
  type Realm = Record<string, unknown> & {
    __agyNativeSelectionBridge?: { capabilities?: { awaitPreparedObservers?: boolean };
      subscribe(listener: (event: unknown) => Promise<void>): () => void };
    addEventListener?: (name: string, callback: () => void, options?: { once: boolean }) => void;
    removeEventListener?: (name: string, callback: () => void) => void;
  };
  const realm = globalThis as unknown as Realm;
  const prior = realm[namespace];
  if (prior !== undefined) {
    if (prior && typeof prior === 'object' && (prior as { cancelled?: boolean }).cancelled === true) {
      delete realm[namespace];
      return Promise.reject(new Error('NATIVE_SELECTION_RELAY_CANCELLED'));
    }
    return Promise.reject(new Error('NATIVE_SELECTION_RELAY_ALREADY_INSTALLED'));
  }
  const readyEvent = 'agy-native-selection-ready';
  const queued: Array<{ token: string; event: unknown }> = [];
  const waiting = new Map<string, { resolve: () => void; reject: (error: Error) => void }>();
  let take: ((entry: unknown) => void) | undefined, closed = false, counter = 0;
  let unsubscribe: (() => void) | undefined, installed = false;
  let resolveReady!: (value: boolean) => void, rejectReady!: (error: Error) => void;
  const ready = new Promise<boolean>((resolve, rejectEntry) => { resolveReady = resolve; rejectReady = rejectEntry; });
  const reject = () => new Error('NATIVE_SELECTION_HOST_REJECTED');
  const observer = (event: unknown): Promise<void> => {
    if (closed) throw reject();
    if (waiting.size >= maximum) throw new Error('NATIVE_SELECTION_RELAY_CAPACITY');
    // The subscribe-only native bridge produces a bounded metadata DTO. No request/prompt is forwarded.
    const raw = JSON.stringify(event);
    if (typeof raw !== 'string' || raw.length > 16_384) throw new Error('NATIVE_SELECTION_RELAY_EVENT_INVALID');
    const dto = JSON.parse(raw), token = `${namespace}:${++counter}`;
    const entry = { token, event: dto };
    const acknowledgement = new Promise<void>((resolve, rejectEntry) => waiting.set(token, { resolve, reject: rejectEntry }));
    if (take) { const receiver = take; take = undefined; receiver(entry); } else queued.push(entry);
    return acknowledgement;
  };
  function close(): void {
    if (closed) return;
    closed = true;
    realm.removeEventListener?.(readyEvent, attach);
    realm.removeEventListener?.('pagehide', close);
    unsubscribe?.();
    if (!installed) rejectReady(new Error('NATIVE_SELECTION_RELAY_CANCELLED'));
    for (const entry of waiting.values()) entry.reject(reject());
    waiting.clear(); queued.length = 0;
    if (take) { const receiver = take; take = undefined; receiver(null); }
    delete realm[namespace];
  }
  function attach(): void {
    if (closed || installed) return;
    const bridge = realm.__agyNativeSelectionBridge;
    if (bridge === undefined) return;
    if (!bridge || typeof bridge.subscribe !== 'function' || bridge.capabilities?.awaitPreparedObservers !== true) {
      rejectReady(new Error('NATIVE_SELECTION_BRIDGE_UNAVAILABLE')); close(); return;
    }
    try {
      const release = bridge.subscribe(observer);
      if (typeof release !== 'function') throw new Error('Invalid native observer subscription.');
      unsubscribe = release;
      installed = true;
      realm.removeEventListener?.(readyEvent, attach);
      resolveReady(true);
    } catch {
      rejectReady(new Error('NATIVE_SELECTION_BRIDGE_UNAVAILABLE')); close();
    }
  }
  const relay = Object.freeze({
    take() {
      if (closed) return Promise.resolve(null);
      if (!installed) return Promise.reject(new Error('NATIVE_SELECTION_RELAY_NOT_READY'));
      if (take) return Promise.reject(new Error('NATIVE_SELECTION_RELAY_CONCURRENT_TAKE'));
      if (queued.length) return Promise.resolve(queued.shift());
      return new Promise((resolve) => { take = resolve; });
    },
    ack(token: string, ok: boolean) {
      if (typeof token !== 'string' || typeof ok !== 'boolean') throw reject();
      const entry = waiting.get(token);
      if (!entry) throw new Error('NATIVE_SELECTION_RELAY_UNKNOWN_ACK');
      waiting.delete(token);
      if (ok) entry.resolve(); else entry.reject(reject());
    },
    close,
  });
  Object.defineProperty(realm, namespace, { value: relay, configurable: true, enumerable: false, writable: false });
  realm.addEventListener?.('pagehide', close, { once: true });
  if (realm.__agyNativeSelectionBridge === undefined) {
    if (typeof realm.addEventListener !== 'function' || typeof realm.removeEventListener !== 'function') {
      rejectReady(new Error('NATIVE_SELECTION_BRIDGE_UNAVAILABLE')); close();
    } else realm.addEventListener(readyEvent, attach);
  }
  attach();
  return ready;
}

/** One pending take per window. No timer polls; prepared RPC awaits a successful durable host acknowledgement. */
export function connectNativeSelectionRelay(
  host: NativeSelectionRelayHost,
  executeJavaScript: NativeSelectionJavaScriptRunner,
  options: NativeSelectionRelayOptions = {},
): NativeSelectionRelay {
  const namespace = `__agyNativeSelectionRelay_${randomUUID().replace(/-/g, '')}`;
  const scopeId = options.scopeId || namespace;
  text(scopeId);
  const maximum = options.maxPendingEvents ?? 64;
  if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > 4096) fail('invalid-event', 'Invalid native relay queue limit.');
  let stopped = false;
  const access = `globalThis[${JSON.stringify(namespace)}]`;
  const ready = executeJavaScript(`(${installRelay.toString()})(${JSON.stringify(namespace)},${maximum})`).then((installed) => {
    if (installed !== true) throw new Error('NATIVE_SELECTION_RELAY_INSTALL_FAILED');
  });
  async function pageClose(cancelIfAbsent = false): Promise<void> {
    await executeJavaScript(cancelIfAbsent
      ? `(()=>{const relay=${access};if(relay&&typeof relay.close==='function')relay.close();else if(relay===undefined)Object.defineProperty(globalThis,${JSON.stringify(namespace)},{value:Object.freeze({cancelled:true}),configurable:true,enumerable:false,writable:false});})()`
      : `${access}?.close()`);
  }
  const done = (async () => {
    try {
      await ready;
      while (!stopped) {
        const entry = await executeJavaScript(`${access}?.take() ?? null`);
        if (entry === null || entry === undefined || stopped) break;
        if (!object(entry) || typeof entry.token !== 'string' || !entry.token.startsWith(`${namespace}:`) || entry.token.length > 128)
          throw new Error('NATIVE_SELECTION_RELAY_ENTRY_INVALID');
        let ok = false;
        try { await host.record(entry.event, scopeId); ok = true; }
        catch { options.onError?.(new Error('Native selection persistence was rejected; generation was blocked.')); }
        await executeJavaScript(`${access}.ack(${JSON.stringify(entry.token)},${ok})`);
      }
    } catch (error) {
      if (!stopped && (error as { message?: unknown })?.message !== 'NATIVE_SELECTION_RELAY_CANCELLED')
        options.onError?.(new Error('Native selection relay disconnected; pending generation was blocked.'));
    } finally {
      stopped = true;
      try { await pageClose(); } catch { /* Renderer reload already rejects its pending preparation. */ }
      host.releaseScope(scopeId);
    }
  })();
  return { scopeId, ready, done, async close() {
    stopped = true;
    try { await pageClose(true); } catch { /* A destroyed/reloaded renderer has no remaining subscription. */ }
    await done;
  } };
}
