import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { commitFinalCostLog } from '../src/pipeline/cost-log.js';
import { Git } from '../src/pipeline/git.js';
import type { Ctx } from '../src/pipeline/context.js';
import { DOCS, LOG, SLUG, fixture, git, pipeline, read, type Fixture } from './pipeline-fixture.js';
import { tmp } from './helpers.js';

afterEach(() => new Promise<void>(resolve => { setImmediate(resolve); }));
vi.setConfig({ testTimeout: 300_000 });

const BRANCH = `feature/${SLUG}`;
const CHANGES = '{"verdict":"changes","blockers":[{"file":"src/sum.mjs","criterion":"sum handles empty","reason":"missing check"}],"missingTests":[]}';

const statusLines = (dir: string): string[] =>
  spawnSync('git', ['-C', dir, 'status', '--porcelain'], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean).sort();

function withOrigin(f: Fixture): string {
  const origin = tmp('sdlc-cost-origin-');
  git(origin, 'init', '--bare', '-q');
  git(f.dir, 'remote', 'add', 'origin', origin);
  git(f.dir, 'push', '-q', '-u', 'origin', 'main');
  return origin;
}

function configureReview(f: Fixture, review: Record<string, unknown>): void {
  const file = path.join(f.dir, 'sdlc.config.json');
  fs.writeFileSync(file, `${JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), review }, null, 2)}\n`);
  git(f.dir, 'commit', '-q', '-am', 'review settings');
}

describe('final cost record at the end of a run', () => {
  test('a Review stop leaves a committed cost.json holding the Implement and Review rounds', async () => {
    const f = fixture({
      review: `echo "reviewed" > "$FAKE_DOCS/review-1.md"\nprintf '%s\\n' '${CHANGES}' > "$FAKE_DOCS/review.json"`,
    });
    configureReview(f, { maxLoops: 0 });
    const r = await pipeline(f);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('REVIEW NOT RESOLVED');
    const cost = JSON.parse(git(f.dir, 'show', `HEAD:${DOCS}/cost/cost.json`));
    expect(cost.stages.map((s: { stage: string; usage: { rounds: number } }) => [s.stage, s.usage.rounds])).toEqual([
      ['Spec', 1],
      ['Plan', 1],
      ['Red tests', 1],
      ['Implement', 1],
      ['Review', 1],
    ]);
    expect(cost.usage.rounds).toBe(5);
    expect(git(f.dir, 'status', '--porcelain', '--', `${DOCS}/cost`)).toBe('');
  });

  test('commits the record on a Review fix-loop stop without publishing local commits or taking unrelated user changes', async () => {
    const f = fixture({
      'red-tests': `echo "cases" > "$FAKE_DOCS/test-cases-1.md"
printf "import { test } from 'node:test';\\nimport assert from 'node:assert/strict';\\nimport { sum } from './sum.mjs';\\ntest('sum adds', () => assert.equal(sum(2, 3), 5));\\n" > src/sum.test.mjs
n=$(grep -c '^red-tests$' "$FAKE_DIR/calls.txt")
if [ "$n" -gt 1 ]; then printf "import { test } from 'node:test';\\nimport assert from 'node:assert/strict';\\nimport { extra$n } from './extra$n.mjs';\\ntest('extra $n', () => assert.equal(extra$n(), $n));\\n" > src/extra$n.test.mjs; fi`,
      implement: `printf 'export const sum = (a, b) => a + b;\\n' > src/sum.mjs
n=$(grep -c '^implement$' "$FAKE_DIR/calls.txt")
i=2; while [ "$i" -le "$n" ]; do printf "export const extra$i = () => $i;\\n" > src/extra$i.mjs; i=$((i+1)); done`,
      review: `echo "reviewed" > "$FAKE_DOCS/review-1.md"\nprintf '%s\\n' '${CHANGES}' > "$FAKE_DOCS/review.json"`,
    });
    const origin = withOrigin(f);
    configureReview(f, { maxLoops: 1 });
    git(f.dir, 'push', '-q', 'origin', 'main');

    // Unrelated modified and untracked user changes must stay untouched and out of the cost commit.
    fs.writeFileSync(path.join(f.dir, 'src/existing.mjs'), 'export const one = () => 1; // local edit\n');
    fs.writeFileSync(path.join(f.dir, 'mine.txt'), 'untracked\n');

    const r = await pipeline(f, { SDLC_AGENT_CHECK: 'off' });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('REVIEW NOT RESOLVED after 1 fix loop(s)');
    expect(git(f.dir, 'log', '--format=%s', '-1')).toBe(`chore(${SLUG}): cost log`);
    expect(git(f.dir, 'show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean).sort()).toEqual([
      `${DOCS}/cost/cost.json`,
      `${DOCS}/cost/cost.md`,
    ]);
    expect(r.stdout).toContain('not pushed: the branch holds commits origin does not have');
    expect(git(origin, 'log', '--format=%s', BRANCH)).not.toContain('cost log');
    const cost = JSON.parse(git(f.dir, 'show', `HEAD:${DOCS}/cost/cost.json`));
    expect(cost.stages.map((s: { stage: string; usage: { rounds: number } }) => [s.stage, s.usage.rounds])).toEqual([
      ['Spec', 1],
      ['Plan', 1],
      ['Red tests', 2],
      ['Implement', 2],
      ['Review', 2],
    ]);
    expect(cost.usage.rounds).toBe(8);
    expect(statusLines(f.dir)).toEqual([
      ' M src/existing.mjs',
      '?? mine.txt',
      '?? src/extra2.mjs',
      '?? src/sum.mjs',
    ].sort());
  });

  test('an Implement stop leaves a committed cost.json holding the Implement round', async () => {
    const f = fixture();
    const r = await pipeline(f, { MAX_ATTEMPTS: '1', FAKE_NO_IMPL: '1', SDLC_AGENT_CHECK: 'off' });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('GREEN GATE FAILED');
    const cost = JSON.parse(git(f.dir, 'show', `HEAD:${DOCS}/cost/cost.json`));
    expect(cost.stages.map((s: { stage: string; usage: { rounds: number } }) => [s.stage, s.usage.rounds])).toEqual([
      ['Spec', 1],
      ['Plan', 1],
      ['Red tests', 1],
      ['Implement', 1],
    ]);
    expect(cost.usage.rounds).toBe(4);
  });

  /** A run branch that origin holds in full, with one agent round not yet in a committed cost record. */
  function pushedBranch(): { f: Fixture; origin: string; ctx: Ctx; said: string[]; errs: string[] } {
    const f = fixture();
    const origin = withOrigin(f);
    git(f.dir, 'checkout', '-q', '-b', BRANCH);
    git(f.dir, 'push', '-q', '-u', 'origin', BRANCH);
    fs.mkdirSync(path.join(f.dir, LOG), { recursive: true });
    fs.writeFileSync(path.join(f.dir, LOG, 'attempts.jsonl'), `${JSON.stringify({
      kind: 'agent', at: '2026-12-06T00:00:00', stage: 'implement', agent: 'impl-1',
      durationSec: 1, exitCode: 0, responseChars: 10, turns: 1, tokens: 100, denied: [], filesChanged: [], warnings: [],
    })}\n`);
    const said: string[] = [];
    const errs: string[] = [];
    const ctx = {
      root: f.dir, slug: SLUG, docs: DOCS, log: LOG, branch: BRANCH, offline: false,
      env: process.env, git: new Git(f.dir, process.env), out: (l: string) => { said.push(l); }, err: (l: string) => { errs.push(l); },
    } as unknown as Ctx;
    return { f, origin, ctx, said, errs };
  }

  test('pushes the cost commit when it is the only commit origin lacks', async () => {
    const { origin, ctx, errs } = pushedBranch();
    await commitFinalCostLog(ctx);
    expect(errs).toEqual([]);
    expect(git(origin, 'log', '--format=%s', '-1', BRANCH)).toBe(`chore(${SLUG}): cost log`);
    expect(JSON.parse(git(origin, 'show', `${BRANCH}:${DOCS}/cost/cost.json`)).usage.rounds).toBe(1);
  });

  test('a push origin rejects is shown and kept', async () => {
    const { f, origin, ctx, errs } = pushedBranch();
    fs.writeFileSync(path.join(origin, 'hooks', 'pre-receive'), '#!/bin/bash\necho "rejected cost push" >&2\nexit 1\n', { mode: 0o755 });
    await commitFinalCostLog(ctx);
    expect(errs.join('\n')).toContain(`WARNING: could not push the cost log on ${BRANCH}`);
    expect(read(f.dir, `${LOG}/errors.log`)).toContain('rejected cost push');
  });

  test('a commit git refuses is shown and kept', async () => {
    const { f, ctx, errs } = pushedBranch();
    const hooks = tmp('sdlc-cost-hooks-');
    fs.writeFileSync(path.join(hooks, 'pre-commit'), '#!/bin/bash\necho "blocked cost commit" >&2\nexit 1\n', { mode: 0o755 });
    git(f.dir, 'config', 'core.hooksPath', hooks);
    await commitFinalCostLog(ctx);
    expect(errs.join('\n')).toContain(`WARNING: could not commit the cost log in ${DOCS}/cost`);
    expect(read(f.dir, `${LOG}/errors.log`)).toContain('blocked cost commit');
  });

  test('does not push when the branch holds commits origin does not have', async () => {
    const { f, origin, ctx, said } = pushedBranch();
    git(f.dir, 'commit', '-q', '--allow-empty', '-m', 'kept local');
    const before = git(origin, 'rev-parse', BRANCH);
    await commitFinalCostLog(ctx);
    expect(git(f.dir, 'log', '--format=%s', '-1')).toBe(`chore(${SLUG}): cost log`);
    expect(git(origin, 'rev-parse', BRANCH)).toBe(before);
    expect(said.join('\n')).toContain('not pushed');
  });

  test('never commits on the wrong branch or takes staged user files', async () => {
    const f = fixture();
    fs.mkdirSync(path.join(f.dir, LOG), { recursive: true });
    fs.writeFileSync(path.join(f.dir, LOG, 'attempts.jsonl'), `${JSON.stringify({
      kind: 'agent', at: '2026-12-06T00:00:00', stage: 'implement', agent: 'impl-1',
      durationSec: 1, exitCode: 0, responseChars: 10, turns: 1, tokens: 100, denied: [], filesChanged: [], warnings: [],
    })}\n`);

    const mainHead = git(f.dir, 'rev-parse', 'HEAD');
    const errs: string[] = [];
    const ctx = {
      root: f.dir, slug: SLUG, docs: DOCS, log: LOG, branch: BRANCH,
      env: process.env, git: new Git(f.dir, process.env),
      out: () => {}, err: (l: string) => { errs.push(l); },
    } as unknown as Ctx;

    await commitFinalCostLog(ctx);
    expect(git(f.dir, 'rev-parse', 'HEAD')).toBe(mainHead);
    expect(errs.join('\n')).toContain(`checked out at 'main', expected '${BRANCH}'`);
    expect(read(f.dir, `${LOG}/errors.log`)).toContain('cost log: commit');

    // On the run branch with an unrelated staged file: only cost.json and cost.md are committed.
    git(f.dir, 'checkout', '-q', '-b', BRANCH);
    fs.writeFileSync(path.join(f.dir, 'staged.txt'), 'keep staged\n');
    git(f.dir, 'add', 'staged.txt');
    errs.length = 0;
    await commitFinalCostLog(ctx);
    expect(errs).toEqual([]);
    expect(git(f.dir, 'log', '--format=%s', '-1')).toBe(`chore(${SLUG}): cost log`);
    expect(git(f.dir, 'show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean).sort()).toEqual([
      `${DOCS}/cost/cost.json`,
      `${DOCS}/cost/cost.md`,
    ]);
    expect(statusLines(f.dir)).toEqual(['A  staged.txt']);
  });
});
