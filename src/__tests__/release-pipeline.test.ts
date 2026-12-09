import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * The publish workflow must never poll, rebuild, or accept a run from another
 * commit: these tests pin the resolution contract of `.github/scripts/resolve-ci-run.mjs`
 * against a synthetic GitHub API.
 */
interface ResolveModule {
  ReleaseResolutionError: new (message: string) => Error;
  validateVersion(value: string): string;
  isCiRunForCommit(run: unknown, expected: { headSha: string; workflowId: number }): boolean;
  selectSuccessfulRun(runs: unknown[], expected: { headSha: string; workflowId: number }): { id: number };
  writeOutputs(
    result: { runId: number; headSha: string; runUrl: string; tag: string },
    options?: { outputPath?: string; summaryPath?: string },
  ): void;
  resolveReleaseRun(options: {
    version: string;
    ciRunId?: string;
    pushedSha?: string;
    repository: string;
    token: string;
    fetchImpl: (url: string) => Promise<Response>;
  }): Promise<{ runId: number; headSha: string; runUrl: string; tag: string }>;
}

const load = () => import('../../.github/scripts/resolve-ci-run.mjs') as unknown as Promise<ResolveModule>;

const SHA = 'a'.repeat(40);
const OTHER_SHA = 'b'.repeat(40);
const REPOSITORY = 'owner/repo';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

interface ApiOptions {
  tagCommit?: string | null;
  annotatedTag?: string;
  runs?: Record<string, unknown>[];
  runsById?: Record<string, Record<string, unknown>>;
  workflow?: { id: number; path: string } | null;
}

function githubApi(options: ApiOptions = {}) {
  const {
    tagCommit = SHA,
    annotatedTag,
    runs = [],
    runsById = {},
    workflow = { id: 7, path: '.github/workflows/ci.yml' },
  } = options;
  const calls: string[] = [];
  const fetchImpl = async (url: string): Promise<Response> => {
    const { pathname } = new URL(url);
    calls.push(pathname);
    if (pathname === '/repos/owner/repo/actions/workflows/ci.yml') {
      return workflow ? json(workflow) : json({ message: 'Not Found' }, 404);
    }
    if (pathname.startsWith('/repos/owner/repo/git/ref/tags/')) {
      if (tagCommit === null) return json({ message: 'Not Found' }, 404);
      if (annotatedTag) return json({ object: { type: 'tag', sha: annotatedTag } });
      return json({ object: { type: 'commit', sha: tagCommit } });
    }
    if (pathname.startsWith('/repos/owner/repo/git/tags/')) {
      return json({ object: { type: 'commit', sha: tagCommit } });
    }
    if (pathname.startsWith('/repos/owner/repo/actions/workflows/7/runs')) {
      return json({ workflow_runs: runs });
    }
    const runMatch = /^\/repos\/owner\/repo\/actions\/runs\/(\d+)$/.exec(pathname);
    if (runMatch) {
      const run = runsById[runMatch[1]];
      return run ? json(run) : json({ message: 'Not Found' }, 404);
    }
    throw new Error(`Unexpected GitHub API path: ${pathname}`);
  };
  return { fetchImpl, calls };
}

function run(overrides: Record<string, unknown> = {}) {
  return {
    id: 101,
    workflow_id: 7,
    path: '.github/workflows/ci.yml',
    event: 'push',
    head_branch: 'main',
    head_sha: SHA,
    status: 'completed',
    conclusion: 'success',
    created_at: '2026-12-01T00:00:00Z',
    html_url: 'https://github.com/owner/repo/actions/runs/101',
    ...overrides,
  };
}

async function resolve(options: {
  version?: string;
  ciRunId?: string;
  pushedSha?: string;
  api?: ApiOptions;
}) {
  const module = await load();
  const { fetchImpl } = githubApi(options.api);
  return module.resolveReleaseRun({
    version: options.version ?? 'v2.0.3',
    ciRunId: options.ciRunId,
    pushedSha: options.pushedSha,
    repository: REPOSITORY,
    token: 'test-token',
    fetchImpl,
  });
}

describe('release CI run resolution', () => {
  it('selects the newest successful ci push run on main for the tagged commit', async () => {
    const result = await resolve({
      api: {
        runs: [
          run({ id: 90, created_at: '2026-11-30T00:00:00Z' }),
          run({ id: 101, created_at: '2026-12-01T00:00:00Z' }),
          run({ id: 95, conclusion: 'failure' }),
          run({ id: 96, event: 'pull_request', head_branch: 'feature' }),
          run({ id: 97, head_branch: 'topic' }),
        ],
      },
    });
    expect(result).toMatchObject({ runId: 101, headSha: SHA, tag: 'v2.0.3' });
    expect(result.runUrl).toContain('/actions/runs/101');
  });

  it('fails immediately on an unfinished run instead of polling', async () => {
    await expect(resolve({ api: { runs: [run({ status: 'in_progress', conclusion: null })] } }))
      .rejects.toThrow(/no successful ci run|is still running/);
  });

  it('fails when the commit has no ci push run on main', async () => {
    await expect(resolve({ api: { runs: [] } })).rejects.toThrow(/no ci push run on 'main'/);
  });

  it('never accepts a run recorded for another commit', async () => {
    await expect(resolve({ api: { runs: [run({ head_sha: OTHER_SHA })] } }))
      .rejects.toThrow(/no ci push run on 'main'/);
  });

  it('rejects a tag that peels to a different commit than the pushed sha', async () => {
    await expect(resolve({ pushedSha: OTHER_SHA, api: { runs: [run()] } }))
      .rejects.toThrow(/peels to .* but the pushed commit is/);
  });

  it('peels annotated tags to their commit', async () => {
    const result = await resolve({ api: { annotatedTag: 'c'.repeat(40), runs: [run()] } });
    expect(result.headSha).toBe(SHA);
  });

  it('accepts an explicit ci_run_id only when it is the ci main push for this commit', async () => {
    const accepted = await resolve({ ciRunId: '555', api: { runsById: { 555: run({ id: 555 }) } } });
    expect(accepted.runId).toBe(555);

    await expect(resolve({ ciRunId: '556', api: { runsById: { 556: run({ id: 556, head_sha: OTHER_SHA }) } } }))
      .rejects.toThrow(/is not the ci main push/);
    await expect(resolve({ ciRunId: 'abc' })).rejects.toThrow(/ci_run_id must be numeric/);
    await expect(resolve({ ciRunId: '999', api: { runsById: {} } })).rejects.toThrow(/does not exist/);
  });

  it('reports a missing ci workflow and rejects invalid versions', async () => {
    await expect(resolve({ api: { workflow: null } })).rejects.toThrow(/does not exist/);
    for (const version of ['', '-bad', 'bad/version', 'x'.repeat(200)]) {
      await expect(resolve({ version })).rejects.toThrow(/invalid version/);
    }
  });

  it('writes run_id/head_sha outputs and a summary block', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'agy-release-run-'));
    try {
      const module = await load();
      const output = path.join(directory, 'output');
      const summary = path.join(directory, 'summary');
      module.writeOutputs(
        { runId: 101, headSha: SHA, runUrl: 'https://github.com/owner/repo/actions/runs/101', tag: 'v2.0.3' },
        { outputPath: output, summaryPath: summary },
      );
      expect(readFileSync(output, 'utf8')).toBe(`run_id=101\nhead_sha=${SHA}\nrun_url=https://github.com/owner/repo/actions/runs/101\n`);
      expect(readFileSync(summary, 'utf8')).toContain('### CI run resolved');
      expect(module.validateVersion('v2.0.3')).toBe('v2.0.3');
      expect(module.isCiRunForCommit(run(), { headSha: SHA, workflowId: 7 })).toBe(true);
      expect(module.isCiRunForCommit(run({ event: 'workflow_dispatch' }), { headSha: SHA, workflowId: 7 })).toBe(false);
      expect(module.selectSuccessfulRun([run({ id: 8 })], { headSha: SHA, workflowId: 7 })).toMatchObject({ id: 8 });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
