/** Atomic YAML repository. Constructing it never reads, migrates, or writes any user directory. */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { parseDocument } from 'yaml';
import {
  normalizeProviderConfig, parseProviderConfig, serializeProviderConfig, ProviderConfigError,
  type ProviderConfig, type ProviderConfigDiagnostic, type RoutingTarget, type DefaultRoutingTarget,
} from './providerConfig';
import { mergeProviderEdit, type ProviderEdit, type ProviderMergeConflict } from './providerConfigMerge';

export const PROVIDER_CONFIG_FILE = 'providers.yaml';
export interface ProviderConfigSnapshot {
  revision: string;
  config: ProviderConfig;
  diagnostics: ProviderConfigDiagnostic[];
  status: 'current' | 'stale';
  error?: string;
}
export class ProviderRevisionConflict extends Error {
  constructor(readonly currentRevision: string) { super('Configuration changed; reload before applying this edit.'); }
}
export class ProviderEditConflict extends Error {
  constructor(readonly conflicts: ProviderMergeConflict[]) { super('The same provider fields were edited concurrently.'); }
}
const hash = (value: string): string => createHash('sha256').update(value).digest('hex');
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const sameId = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
const find = (config: ProviderConfig, id: string): ProviderEdit | null => {
  const found = Object.entries(config.providers).find(([, provider]) => sameId(provider.recordId, id));
  return found ? { providerId: found[0], provider: found[1] } : null;
};
function summary(error: unknown): string {
  if (error instanceof ProviderConfigError) {
    // A YAML parser's source excerpt may contain a pasted secret: only expose our structural diagnostics.
    return error.issues.map((issue) => issue.code === 'yaml-syntax'
      ? 'YAML syntax is invalid; correct the configuration file.' : `${issue.path}: ${issue.message}`).join('; ');
  }
  const code = (error as NodeJS.ErrnoException)?.code;
  return code ? `Configuration file is unavailable (${code}).` : 'Configuration could not be loaded.';
}

/** Preserve a dangling global default; only deleted concrete rule targets become dynamic default references. */
function reconcileDeletions(previous: ProviderConfig, next: ProviderConfig): ProviderConfig {
  const result = clone(next);
  const deleted = new Set<string>();
  for (const provider of Object.values(previous.providers)) {
    const current = find(next, provider.recordId)?.provider;
    for (const model of provider.models) {
      if (!current?.models.some((item) => sameId(item.recordId, model.recordId)))
        deleted.add(`${provider.recordId.toLowerCase()}/${model.recordId.toLowerCase()}`);
    }
  }
  for (const rule of result.routing.rules) {
    const target = rule.target;
    if (typeof target !== 'string' && deleted.has(
      `${target.providerRecordId.toLowerCase()}/${target.modelRecordId.toLowerCase()}`,
    )) rule.target = 'default';
  }
  return result;
}

export class ProviderConfigStore {
  readonly filename: string;
  private current?: ProviderConfigSnapshot;
  private watcher?: fs.FSWatcher;
  private timer?: ReturnType<typeof setTimeout>;
  private readonly subscribers = new Set<(state: ProviderConfigSnapshot) => void>();

  constructor(filename: string) { this.filename = path.resolve(filename); }

  /** Explicit first-time initialization. Migration must supply its confirmed preview, never happen here implicitly. */
  initialize(config: ProviderConfig): ProviderConfigSnapshot {
    return this.locked(() => {
      if (fs.existsSync(this.filename)) throw new Error('Configuration already exists; initialization was not applied.');
      return this.persist(normalizeProviderConfig(config).config);
    });
  }

  /** A failed external update is visible but cannot replace the last known valid configuration. */
  reload(): ProviderConfigSnapshot {
    try {
      const original = fs.readFileSync(this.filename, 'utf8');
      let parsed = parseProviderConfig(original);
      const reconciled = this.current ? reconcileDeletions(this.current.config, parsed.config) : parsed.config;
      const repairedRules = !isDeepStrictEqual(reconciled.routing.rules, parsed.config.routing.rules);
      if (repairedRules) parsed = { ...normalizeProviderConfig(reconciled), needsWriteback: true };
      let raw = original;
      if (parsed.needsWriteback) {
        raw = this.locked(() => {
          if (fs.readFileSync(this.filename, 'utf8') !== original)
            throw new Error('Configuration changed while allocating record IDs; retry loading.');
          // Only materialize UUIDs in the user's YAML AST, retaining comments and unrelated formatting.
          const document = parseDocument(original, { version: '1.2', uniqueKeys: true });
          for (const [id, provider] of Object.entries(parsed.config.providers)) {
            document.setIn(['providers', id, 'recordId'], provider.recordId);
            provider.models.forEach((model, index) =>
              document.setIn(['providers', id, 'models', index, 'recordId'], model.recordId));
          }
          if (!document.has('routing')) document.set('routing', parsed.config.routing);
          else {
            if (!document.hasIn(['routing', 'defaultTarget'])) document.setIn(['routing', 'defaultTarget'], 'origin');
            if (!document.hasIn(['routing', 'rules'])) document.setIn(['routing', 'rules'], []);
            parsed.config.routing.rules.forEach((rule, index) => {
              document.setIn(['routing', 'rules', index, 'sourceModel'], rule.sourceModel);
              if (repairedRules) document.setIn(['routing', 'rules', index, 'target'], rule.target);
            });
          }
          const nextRaw = document.toString();
          this.writeAtomic(nextRaw, hash(original));
          return nextRaw;
        });
      }
      return this.accept(raw, parsed.config, parsed.diagnostics);
    } catch (error) {
      if (!this.current) throw new Error(summary(error));
      const previous = this.current;
      this.current = { ...previous, status: 'stale', error: summary(error) };
      if (previous.status !== 'stale' || previous.error !== this.current.error) this.notify();
      return this.snapshot();
    }
  }

  /** Returns a copy. Neither clients nor callbacks can mutate the service's last valid state. */
  snapshot(): ProviderConfigSnapshot {
    if (!this.current) throw new Error('No valid provider configuration has been loaded.');
    return clone(this.current);
  }

  replace(config: ProviderConfig, expectedRevision: string): ProviderConfigSnapshot {
    return this.mutate((current) => {
      if (current.revision !== expectedRevision) throw new ProviderRevisionConflict(current.revision);
      return config;
    });
  }

  /** Three-way merge affects only this provider; concurrent edits in other cards and automatic mappings survive. */
  saveProvider(base: ProviderEdit | null, draft: ProviderEdit | null): ProviderConfigSnapshot {
    if (!base && !draft) throw new Error('No provider edit was supplied.');
    const id = base?.provider.recordId || draft!.provider.recordId;
    if (draft && !sameId(draft.provider.recordId, id)) throw new Error('A provider record UUID cannot be changed.');
    return this.mutate((current) => {
      const live = find(current.config, id);
      const merged = mergeProviderEdit(base, live, draft);
      if (merged.conflicts.length) throw new ProviderEditConflict(merged.conflicts);
      const next = clone(current.config);
      if (live) delete next.providers[live.providerId];
      if (merged.value) {
        if (Object.prototype.hasOwnProperty.call(next.providers, merged.value.providerId))
          throw new Error('That Provider ID already belongs to another record.');
        next.providers[merged.value.providerId] = merged.value.provider;
      }
      return next;
    });
  }

  setDefaultTarget(target: DefaultRoutingTarget, expectedRevision: string): ProviderConfigSnapshot {
    return this.mutate((current) => {
      if (current.revision !== expectedRevision) throw new ProviderRevisionConflict(current.revision);
      const next = clone(current.config);
      next.routing.defaultTarget = clone(target);
      return next;
    });
  }

  setDescendantNativeTarget(target: DefaultRoutingTarget, expectedRevision: string): ProviderConfigSnapshot {
    return this.mutate((current) => {
      if (current.revision !== expectedRevision) throw new ProviderRevisionConflict(current.revision);
      const next = clone(current.config);
      next.routing.descendantNativeTarget = clone(target);
      return next;
    });
  }

  setRule(sourceModel: string, target: RoutingTarget, expectedRevision: string): ProviderConfigSnapshot {
    return this.mutate((current) => {
      if (current.revision !== expectedRevision) throw new ProviderRevisionConflict(current.revision);
      const next = clone(current.config);
      const source = sourceModel.replace(/^models\//, '');
      const rule = next.routing.rules.find((item) => item.sourceModel === source);
      if (rule) rule.target = clone(target);
      else next.routing.rules.push({ sourceModel: source, target: clone(target) });
      return next;
    });
  }

  deleteRule(sourceModel: string, expectedRevision: string): ProviderConfigSnapshot {
    return this.mutate((current) => {
      if (current.revision !== expectedRevision) throw new ProviderRevisionConflict(current.revision);
      const next = clone(current.config);
      next.routing.rules = next.routing.rules.filter((rule) => rule.sourceModel !== sourceModel.replace(/^models\//, ''));
      return next;
    });
  }

  /** Call only after classifying a request as internal generation, never merely because its model ID is unknown. */
  registerInternalModel(sourceModel: string): ProviderConfigSnapshot {
    return this.mutate((current) => {
      const source = sourceModel.replace(/^models\//, '');
      if (current.config.routing.rules.some((rule) => rule.sourceModel === source)) return current.config;
      const next = clone(current.config);
      next.routing.rules.push({ sourceModel: source, target: 'default' });
      return next;
    });
  }

  subscribe(callback: (state: ProviderConfigSnapshot) => void): () => void {
    this.subscribers.add(callback);
    return () => { this.subscribers.delete(callback); };
  }

  /** Directory watch handles editors which save via rename, rather than losing an inode-only file watch. */
  watch(debounceMs = 80): void {
    if (this.watcher) return;
    this.watcher = fs.watch(path.dirname(this.filename), (_event, filename) => {
      if (filename && String(filename) !== path.basename(this.filename)) return;
      if (this.timer) clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        this.timer = undefined;
        try { this.reload(); } catch { /* No valid initial config: explicit load reports it to the caller. */ }
      }, debounceMs);
      this.timer.unref?.();
    });
    this.watcher.on('error', () => {
      if (this.current) {
        this.current = { ...this.current, status: 'stale', error: 'Configuration watcher failed; reload to resume updates.' };
        this.notify();
      }
    });
    this.watcher.unref();
  }

  close(): void {
    this.watcher?.close(); this.watcher = undefined;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined; this.subscribers.clear();
  }

  private mutate(transform: (state: ProviderConfigSnapshot) => ProviderConfig): ProviderConfigSnapshot {
    return this.locked(() => {
      const raw = fs.readFileSync(this.filename, 'utf8');
      const parsed = parseProviderConfig(raw);
      if (parsed.needsWriteback) throw new Error('Load configuration to allocate missing UUIDs before editing.');
      const state: ProviderConfigSnapshot = {
        revision: hash(raw), config: parsed.config, diagnostics: parsed.diagnostics, status: 'current',
      };
      const next = normalizeProviderConfig(reconcileDeletions(parsed.config, transform(clone(state))));
      if (next.needsWriteback) throw new Error('New records must have UUIDs before submitting an edit.');
      if (isDeepStrictEqual(parsed.config, next.config)) return this.accept(raw, parsed.config, parsed.diagnostics);
      return this.persist(next.config, state.revision);
    });
  }

  private persist(config: ProviderConfig, expectedRevision?: string): ProviderConfigSnapshot {
    const raw = serializeProviderConfig(config);
    this.writeAtomic(raw, expectedRevision);
    const parsed = parseProviderConfig(raw);
    return this.accept(raw, parsed.config, parsed.diagnostics);
  }

  private accept(raw: string, config: ProviderConfig, diagnostics: ProviderConfigDiagnostic[]): ProviderConfigSnapshot {
    const next: ProviderConfigSnapshot = { revision: hash(raw), config: clone(config), diagnostics: clone(diagnostics), status: 'current' };
    const changed = !this.current || this.current.revision !== next.revision || this.current.status !== 'current';
    this.current = next;
    if (changed) this.notify();
    return this.snapshot();
  }

  private notify(): void {
    for (const callback of this.subscribers) {
      try { callback(this.snapshot()); } catch { /* A client callback cannot roll back or misreport a persisted commit. */ }
    }
  }

  private locked<T>(operation: () => T): T {
    const lockname = `${this.filename}.lock`;
    fs.mkdirSync(path.dirname(this.filename), { recursive: true, mode: 0o700 });
    let descriptor: number;
    try { descriptor = fs.openSync(lockname, 'wx', 0o600); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('Configuration is being edited by another writer; retry.');
      throw error;
    }
    try { return operation(); }
    finally { fs.closeSync(descriptor); fs.unlinkSync(lockname); }
  }

  private writeAtomic(raw: string, expectedRevision?: string): void {
    const temporary = `${this.filename}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporary, raw, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      if (expectedRevision !== undefined && hash(fs.readFileSync(this.filename, 'utf8')) !== expectedRevision)
        throw new ProviderRevisionConflict(hash(fs.readFileSync(this.filename, 'utf8')));
      fs.renameSync(temporary, this.filename);
    } finally {
      if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    }
  }
}
