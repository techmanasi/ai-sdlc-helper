// getCompletedTaskDetailAsync gathers git facts asynchronously without blocking the event loop, and returns the same detail as getCompletedTaskDetail.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, test } from 'vitest';
import { getCompletedTaskDetail, getCompletedTaskDetailAsync } from '../src/runs/completed.js';
import { runContext } from '../src/runs/index.js';
import { forgetPrStatuses } from '../src/pipeline/finalise.js';
import { TRACE_DEFAULTS, startTrace, stopTrace, type TraceLine } from '../src/trace.js';
import { tmp } from './helpers.js';

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test Author',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test Author',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};

const savedPath = process.env.PATH;
afterEach(() => {
  process.env.PATH = savedPath;
  stopTrace();
});

function gitCmd(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: GIT_ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}

function makeFakeGh(dir: string, prs: { url: string; state: 'OPEN' | 'MERGED' | 'CLOSED'; branch: string }[]): string {
  const bin = path.join(dir, 'gh-bin');
  fs.mkdirSync(bin, { recursive: true });
  const prsFile = path.join(dir, 'prs.json');
  fs.writeFileSync(prsFile, JSON.stringify(prs));
  fs.writeFileSync(path.join(bin, 'gh'), `#!/usr/bin/env node
const fs = require('fs');
const a = process.argv.slice(2);
const prs = JSON.parse(fs.readFileSync(${JSON.stringify(prsFile)}, 'utf8'));
if (a[0] === 'pr' && a[1] === 'view') {
  const p = prs.find(x => x.url === a[2] || x.branch === a[2]);
  if (p) {
    process.stdout.write(JSON.stringify({ url: p.url, state: p.state, number: 1, isDraft: false, headRefOid: '${'a'.repeat(40)}', mergeable: 'UNKNOWN', statusCheckRollup: [] }) + '\\n');
    process.exit(0);
  }
  process.stderr.write('no pull requests found for branch "' + a[2] + '"\\n');
  process.exit(1);
}
process.exit(1);
`, { mode: 0o755 });
  return bin;
}

describe('getCompletedTaskDetailAsync', () => {
  test('matches getCompletedTaskDetail across local branch, remote-only branch, branch PR lookup, and missing branch', async () => {
    const base = fs.realpathSync(tmp('completed-detail-'));
    const repo = path.join(base, 'repo');
    fs.mkdirSync(path.join(repo, 'Docs/backlog/alpha'), { recursive: true });
    fs.mkdirSync(path.join(repo, 'Docs/backlog/bravo'), { recursive: true });
    fs.mkdirSync(path.join(repo, 'Docs/backlog/charlie'), { recursive: true });
    fs.mkdirSync(path.join(repo, 'Docs/backlog/missing-branch'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'Docs/backlog/index.md'), [
      '# Backlog',
      '',
      '- [ ] `open-item` - Feature: Open item',
      '- [x] `alpha` - Feature: Alpha feature',
      '- [x] `bravo` - Bug: Bravo remote only',
      '',
      '## Archive',
      '',
      '- [x] `charlie` - Feature: Charlie archived',
      '- [x] `missing-branch` - Feature: Missing branch',
      '',
    ].join('\n'));
    fs.writeFileSync(path.join(repo, 'Docs/backlog/alpha/brief.md'), '---\npr: https://github.com/o/r/pull/1\n---\n\n# Alpha\nPriority: P1\n');
    fs.writeFileSync(path.join(repo, 'Docs/backlog/bravo/brief.md'), '---\npr: https://github.com/o/r/pull/2\n---\n\n# Bravo\nType: bug\nPriority: P2\n');
    fs.writeFileSync(path.join(repo, 'Docs/backlog/charlie/brief.md'), '# Charlie\n\nPriority: P0\n');
    fs.writeFileSync(path.join(repo, 'Docs/backlog/missing-branch/brief.md'), '---\npr: https://github.com/o/r/pull/4\n---\n\n# Missing\n');
    fs.writeFileSync(path.join(repo, 'sdlc.config.json'), JSON.stringify({ suites: [], agent: { codeSearch: 'none' } }));
    fs.writeFileSync(path.join(repo, 'keep.txt'), 'v1\n');
    fs.writeFileSync(path.join(repo, 'remove.txt'), 'bye\n');
    gitCmd(repo, 'init', '-q', '-b', 'main');
    gitCmd(repo, 'remote', 'add', 'origin', 'https://github.com/o/r.git');
    gitCmd(repo, 'add', '-A');
    gitCmd(repo, 'commit', '-q', '-m', 'init');

    // alpha: local branch with modified, added, deleted files + worktree pr-comments.md + run record
    gitCmd(repo, 'checkout', '-q', '-b', 'sdlc/alpha');
    fs.writeFileSync(path.join(repo, 'keep.txt'), 'v1\nv2\n');
    fs.writeFileSync(path.join(repo, 'added.ts'), 'export const a = 1;\n');
    fs.rmSync(path.join(repo, 'remove.txt'));
    gitCmd(repo, 'add', '-A');
    gitCmd(repo, 'commit', '-q', '-m', 'feat(alpha): changes');

    // bravo: remote-only branch with pr-comments.md committed on the remote ref, no run record
    gitCmd(repo, 'checkout', '-q', 'main');
    gitCmd(repo, 'checkout', '-q', '-b', 'sdlc/bravo');
    fs.writeFileSync(path.join(repo, 'bravo.ts'), 'export const b = 2;\n');
    fs.writeFileSync(path.join(repo, 'Docs/backlog/bravo/pr-comments.md'), 'Please add a unit test.\n');
    gitCmd(repo, 'add', '-A');
    gitCmd(repo, 'commit', '-q', '-m', 'fix(bravo): remote branch fix');
    const bravoSha = gitCmd(repo, 'rev-parse', 'HEAD');
    gitCmd(repo, 'checkout', '-q', 'main');
    gitCmd(repo, 'branch', '-D', 'sdlc/bravo');
    gitCmd(repo, 'update-ref', 'refs/remotes/origin/sdlc/bravo', bravoSha);

    // charlie: local branch without PR in brief.md (resolved via branch PR lookup)
    gitCmd(repo, 'checkout', '-q', '-b', 'sdlc/charlie');
    fs.writeFileSync(path.join(repo, 'charlie.ts'), 'export const c = 3;\n');
    gitCmd(repo, 'add', '-A');
    gitCmd(repo, 'commit', '-q', '-m', 'feat(charlie): archived');
    gitCmd(repo, 'checkout', '-q', 'main');

    const wt = path.join(base, 'wt-alpha');
    gitCmd(repo, 'worktree', 'add', '-q', wt, 'sdlc/alpha');
    fs.mkdirSync(path.join(wt, 'Docs/backlog/alpha'), { recursive: true });
    fs.writeFileSync(path.join(wt, 'Docs/backlog/alpha/pr-comments.md'), 'Worktree review note.\n');

    const reg = path.join(repo, '.git', 'sdlc-runs');
    fs.mkdirSync(reg, { recursive: true });
    fs.writeFileSync(path.join(reg, 'alpha.json'), JSON.stringify({
      slug: 'alpha', worktree: wt, started: '2026-10-01T10:00:00Z', finished: '2026-10-01T11:00:00Z',
      branch: 'sdlc/alpha', base: 'main', exit_code: '0',
    }));

    const ghBin = makeFakeGh(base, [
      { url: 'https://github.com/o/r/pull/1', state: 'MERGED', branch: 'sdlc/alpha' },
      { url: 'https://github.com/o/r/pull/2', state: 'MERGED', branch: 'sdlc/bravo' },
      { url: 'https://github.com/o/r/pull/3', state: 'MERGED', branch: 'sdlc/charlie' },
      { url: 'https://github.com/o/r/pull/4', state: 'MERGED', branch: 'sdlc/missing-branch' },
    ]);
    const ctx = runContext(repo, { ...GIT_ENV, PATH: `${ghBin}:${savedPath}` });

    for (const slug of ['alpha', 'bravo', 'charlie', 'missing-branch']) {
      forgetPrStatuses();
      const syncDetail = getCompletedTaskDetail(ctx, slug);
      forgetPrStatuses();
      const asyncDetail = await getCompletedTaskDetailAsync(ctx, slug);
      expect(asyncDetail).toEqual(syncDetail);
    }

    // Sanity check key derived fields
    const bravo = await getCompletedTaskDetailAsync(ctx, 'bravo');
    expect(bravo.prComments).toBe('Please add a unit test.\n');
    expect(bravo.files.map(f => f.path)).toContain('bravo.ts');
    const charlie = await getCompletedTaskDetailAsync(ctx, 'charlie');
    expect(charlie.pr).toBe('https://github.com/o/r/pull/3');
    expect(charlie.archived).toBe(true);
  });

  test('with a slow git stand-in on PATH, a timer keeps ticking and no synchronous git call runs', async () => {
    const base = fs.realpathSync(tmp('completed-detail-slow-'));
    const repo = path.join(base, 'repo');
    fs.mkdirSync(path.join(repo, 'Docs/backlog/slow-task'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'Docs/backlog/index.md'), '# Backlog\n\n- [ ] `open` - Feature: Open\n- [x] `slow-task` - Feature: Slow task\n');
    fs.writeFileSync(path.join(repo, 'Docs/backlog/slow-task/brief.md'), '# Slow task\n');
    fs.writeFileSync(path.join(repo, 'sdlc.config.json'), JSON.stringify({ suites: [], agent: { codeSearch: 'none' } }));
    gitCmd(repo, 'init', '-q', '-b', 'main');
    gitCmd(repo, 'remote', 'add', 'origin', 'https://github.com/o/r.git');
    gitCmd(repo, 'add', '-A');
    gitCmd(repo, 'commit', '-q', '-m', 'init');
    gitCmd(repo, 'checkout', '-q', '-b', 'sdlc/slow-task');
    fs.writeFileSync(path.join(repo, 'Docs/backlog/slow-task/pr-comments.md'), 'Async comment\n');
    fs.writeFileSync(path.join(repo, 'work.ts'), 'export const x = 1;\n');
    gitCmd(repo, 'add', '-A');
    gitCmd(repo, 'commit', '-q', '-m', 'feat(slow-task): work');
    gitCmd(repo, 'checkout', '-q', 'main');

    const realGit = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8', env: { PATH: savedPath } }).stdout.trim();
    const slowBin = path.join(base, 'slow-bin');
    fs.mkdirSync(slowBin, { recursive: true });
    fs.writeFileSync(path.join(slowBin, 'git'), `#!/bin/sh
sleep 0.08
exec "${realGit}" "$@"
`, { mode: 0o755 });
    const ghBin = makeFakeGh(base, [{ url: 'https://github.com/o/r/pull/9', state: 'MERGED', branch: 'sdlc/slow-task' }]);

    const ctx = runContext(repo, { ...GIT_ENV, PATH: `${slowBin}:${ghBin}:${savedPath}` });
    forgetPrStatuses();

    const traceFile = path.join(base, 'ui-trace.jsonl');
    stopTrace();
    startTrace({ file: traceFile, settings: TRACE_DEFAULTS });
    let ticks = 0;
    const timer = setInterval(() => { ticks++; }, 15);
    let detail;
    try {
      detail = await getCompletedTaskDetailAsync(ctx, 'slow-task');
    } finally {
      clearInterval(timer);
      stopTrace();
    }

    expect(ticks).toBeGreaterThanOrEqual(3);
    expect(detail.prComments).toBe('Async comment\n');
    expect(detail.files.map(f => f.path)).toContain('work.ts');

    const traceLines = fs.readFileSync(traceFile, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as TraceLine);
    const gitSpawns = traceLines.filter(l => l.action === 'spawn:git');
    expect(gitSpawns.length).toBeGreaterThan(0);
    expect(gitSpawns.filter(l => !l.why?.startsWith('async '))).toEqual([]);

    // Matches synchronous getCompletedTaskDetail using real git
    const syncCtx = runContext(repo, { ...GIT_ENV, PATH: `${ghBin}:${savedPath}` });
    forgetPrStatuses();
    expect(detail).toEqual(getCompletedTaskDetail(syncCtx, 'slow-task'));
  });
});
