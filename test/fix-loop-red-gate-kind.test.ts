import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { judgeFixTests } from '../src/pipeline/gates.js';
import type { Ctx } from '../src/pipeline/context.js';
import { stageRecoveryHint } from '../src/pipeline/hints.js';
import { LOG, fixture, git, pipeline, read, STAGES } from './pipeline-fixture.js';

const finding = { file: 'src/sum.mjs', criterion: 'sum coverage', reason: 'cover addition' };
const blocker = { file: 'src/sum.mjs', criterion: 'zero', reason: 'handle zero' };
const report = (blockers: object[], missingTests: object[]) => JSON.stringify({ verdict: 'changes', blockers, missingTests });
const review = (first: string) => `n=$(grep -c '^review$' "$FAKE_DIR/calls.txt")
if [ "$n" -eq 1 ]; then printf '%s\\n' '${first}' > "$FAKE_DOCS/review.json"; else printf '%s\\n' '{"verdict":"pass","blockers":[],"missingTests":[]}' > "$FAKE_DOCS/review.json"; fi`;
const red = (body: string) => `${STAGES['red-tests']}
n=$(grep -c '^red-tests$' "$FAKE_DIR/calls.txt")
if [ "$n" -gt 1 ]; then ${body}; fi`;
const passing = `printf "import { test } from 'node:test';\\nimport assert from 'node:assert/strict';\\nimport { sum } from './sum.mjs';\\ntest('addition coverage', () => assert.equal(sum(1, 2), 3));\\n" > src/coverage.test.mjs`;
const vacuous = `printf "import { test } from 'node:test';\\nimport assert from 'node:assert/strict';\\nimport { one } from './existing.mjs';\\ntest('existing coverage', () => assert.equal(one(), 1));\\n" > src/coverage.test.mjs`;
const failing = `printf "import { test } from 'node:test';\\nimport assert from 'node:assert/strict';\\nimport { zero } from './zero.mjs';\\ntest('zero blocker', () => assert.equal(zero(), 0));\\n" > src/zero.test.mjs`;
const implement = `${STAGES.implement}\nn=$(grep -c '^implement$' "$FAKE_DIR/calls.txt")\nif [ "$n" -gt 1 ]; then printf 'export const zero = () => 0;\\n' > src/zero.mjs; fi`;

describe('Review fix-loop red gate', () => {
  it('C1 accepts missing-test coverage and skips Implement before the next Review', async () => {
    const f = fixture({ 'red-tests': red(passing), review: review(report([], [finding])) });
    const decisions = path.join(f.dir, 'work/items/add-sum/decisions.md');
    await fs.writeFile(decisions, '# Decisions for add-sum\n\nan earlier answer\n');
    const r = await pipeline(f);
    expect(r.status).toBe(0);
    const kept = await fs.readFile(decisions, 'utf8');
    expect(kept).toContain('an earlier answer');
    expect(kept).toMatch(/Review round 1: Implement skipped[\s\S]*missing-test/);
    expect(r.calls).toEqual(['spec', 'plan', 'red-tests', 'implement', 'review', 'red-tests', 'review']);
    expect(r.stdout).toMatch(/Implement skipped.*missing-test/i);
    expect(git(f.dir, 'log', '--format=%s', 'main..HEAD').match(/\[red-tests\]/g)).toHaveLength(2);
    expect(read(f.dir, `${LOG}/test-list.json`)).toContain('addition coverage');
    expect((await fs.readdir(path.join(f.dir, LOG))).filter(x => /^fix-red-.*\.json$/.test(x))).toEqual([]);
  });

  it('C2 rejects a missing-test that also passes before Implement and identifies the finding', async () => {
    const f = fixture({ 'red-tests': red(vacuous), review: review(report([], [finding])) });
    const r = await pipeline(f);
    expect(r.status).toBe(1);
    for (const output of [r.stdout, read(f.dir, `${LOG}/errors.log`)]) {
      expect(output).toContain('src/coverage.test.mjs :: existing coverage');
      expect(output).toContain('cover addition');
      expect(output).not.toContain('already fixed');
    }
    expect(JSON.parse(read(f.dir, `${LOG}/status.json`)).resume_from).toBe('red-tests');
  });

  it('C16 resumes a stopped fix loop with its findings and skips Implement for valid coverage', async () => {
    const f = fixture({ 'red-tests': red(vacuous), review: review(report([], [finding])) });
    const stopped = await pipeline(f);
    expect(stopped.status).toBe(1);
    expect(stopped.stdout).toContain('src/coverage.test.mjs :: existing coverage');
    await fs.writeFile(path.join(f.fake, 'red-tests.sh'), `set -e\n${STAGES['red-tests']}\n${passing}\n`);
    await fs.writeFile(path.join(f.fake, 'review.sh'), `set -e\n${STAGES.review}\n`);
    await fs.writeFile(path.join(f.fake, 'prompts.txt'), '');
    const resumed = await pipeline(f, { FROM: 'red-tests' });
    expect(resumed.prompts.split('== red-tests\n').at(-1)).toContain('cover addition');
    expect(resumed.status).toBe(0);
    expect(resumed.calls).toEqual(['red-tests', 'review']);
    expect(resumed.stdout).toMatch(/Implement skipped.*missing-test/i);
    expect(resumed.stdout).not.toMatch(/red-passing\.md|resume at plan/i);
  });

  it('C19 resumes Red tests as usual once the fix loop\'s tests are committed', async () => {
    const broken = `n=$(grep -c '^review$' "$FAKE_DIR/calls.txt")
if [ "$n" -eq 1 ]; then printf '%s\\n' '${report([], [finding])}' > "$FAKE_DOCS/review.json"; else printf 'not json' > "$FAKE_DOCS/review.json"; fi`;
    const f = fixture({ 'red-tests': red(passing), review: broken });
    const stopped = await pipeline(f);
    expect(stopped.status).not.toBe(0);
    await fs.writeFile(path.join(f.fake, 'red-tests.sh'), `set -e\n${STAGES['red-tests']}\n`);
    await fs.writeFile(path.join(f.fake, 'review.sh'), `set -e\n${STAGES.review}\n`);
    const resumed = await pipeline(f, { FROM: 'red-tests' });
    expect(resumed.stdout).not.toMatch(/added or changed no test file/i);
    expect(resumed.status).toBe(0);
  });

  it('C17 rejects passing coverage when the first red commit is unavailable', async () => {
    const f = fixture();
    const log = path.join(f.dir, LOG);
    await fs.mkdir(log, { recursive: true });
    await fs.writeFile(path.join(log, 'tests.json'), JSON.stringify({ tests: [{ file: 'src/coverage.test.mjs', name: 'addition coverage', status: 'passed' }] }));
    const ctx = { root: f.dir, log: LOG, git: { tryRun: vi.fn(() => null) } } as unknown as Ctx;
    const result = judgeFixTests(ctx, '', 'HEAD', ['src/coverage.test.mjs']);
    expect(result.rejected).toEqual([{ file: 'src/coverage.test.mjs', name: 'addition coverage' }]);
  });

  it('C18 stops a fix loop when its current test results have no tests list', async () => {
    const f = fixture({ 'red-tests': red(passing), review: review(report([], [finding])) });
    const original = fsSync.readFileSync.bind(fsSync);
    const spy = vi.spyOn(fsSync, 'readFileSync').mockImplementation(((...args: Parameters<typeof fsSync.readFileSync>) => {
      const result = original(...args);
      if (String(args[0]).endsWith(`${LOG}/tests.json`) && String(result).includes('addition coverage')) return '{}';
      return result;
    }) as typeof fsSync.readFileSync);
    try {
      const r = await pipeline(f);
      expect(r.status).toBe(1);
      expect(r.stdout).toMatch(/RED GATE FAILED: could not read the per-test results:.*no tests list/i);
      expect(JSON.parse(read(f.dir, `${LOG}/status.json`)).resume_from).toBe('red-tests');
    } finally {
      spy.mockRestore();
    }
  });

  it('C4 stops a blocker round with no current failure and names the finding', async () => {
    const f = fixture({ 'red-tests': red(passing), review: review(report([blocker], [])) });
    const r = await pipeline(f);
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/blocker.*no failing test/i);
    expect(r.stdout).toContain('handle zero');
    expect(r.calls.filter(x => x === 'implement')).toHaveLength(1);
  });

  it('C5 accepts a mixed round and asks Implement to fix the failing test', async () => {
    const f = fixture({ 'red-tests': red(`${passing}; ${failing}`), implement, review: review(report([blocker], [finding])) });
    const r = await pipeline(f);
    expect(r.status).toBe(0);
    expect(r.calls.slice(-3)).toEqual(['red-tests', 'implement', 'review']);
    expect(read(f.dir, `${LOG}/test-list.json`)).toContain('addition coverage');
  });

  it('C6 gives both finding kinds their distinct instructions in the next Red tests prompt', async () => {
    const f = fixture({ 'red-tests': red(`${passing}; ${failing}`), implement, review: review(report([blocker], [finding])) });
    const r = await pipeline(f);
    const prompt = r.prompts.split('== red-tests\n')[2];
    expect(prompt).toMatch(/blocker[\s\S]*fail/i);
    expect(prompt).toMatch(/missing[ -]test[\s\S]*pass[\s\S]*fail/i);
    expect(prompt).toContain('cover addition');
    expect(prompt).toContain('handle zero');
  });

  it('C7 stops when the Red tests agent changes no test file in a fix loop', async () => {
    const f = fixture({ 'red-tests': `${STAGES['red-tests']}`, review: review(report([], [finding])) });
    const r = await pipeline(f);
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/added or changed no test file/i);
    expect(r.stdout).toContain('cover addition');
  });
});

describe('fix-loop recovery hints', () => {
  it.each([
    { id: 'C8', head: '1 new test(s) pass on the current tree and are not shown to fail before Implement:', detail: '  test: src/a.test.ts :: coverage', named: 'src/a.test.ts :: coverage', log: 'logs/tests.log' },
    { id: 'C9', head: 'blocker finding(s) with no failing test on the current tree', detail: '  blocker: handle zero', named: 'blocker', log: 'logs/tests.log' },
    { id: 'C10', head: 'the Red tests agent added or changed no test file', detail: '', named: 'no test file', log: 'logs/tests.log' },
    { id: 'C11', head: '1 static check failure(s) in the new test files (lint):', detail: '', named: 'static check', log: 'logs/red-checks.log' },
  ])('$id diagnoses the fix-loop stop and resumes Red tests', ({ head, detail, named, log }) => {
    const result = stageRecoveryHint({ slug: 'item', stage: 'Red tests', state: 'failed', exitCode: 1, runOut: [
      'SDLC: item on branch b', `RED GATE FAILED: ${head}`, detail,
      'Review fix loop (round 2) findings:', '  finding: [missing test] src/a.ts: edge: cover addition',
    ] });
    expect(result.stage).toBe('Red tests');
    expect(result.diagnosis).toContain(named);
    expect(result.diagnosis).toContain('cover addition');
    expect(result.autoAction).toEqual({ label: 'Resume at Red tests', command: 'ai-sdlc-helper pipeline item --from red-tests' });
    expect(result.manualAction.file).toBe(log);
    expect(result.escapeHatch).toBeUndefined();
  });
});

describe('run-wide Review fix-loop limit', () => {
  it.each([
    { id: 'C12', outcome: 'fix loop 1 of 1', fixLoop: undefined },
    { id: 'C13', outcome: 'fixed', fixLoop: true },
  ])('$id counts a prior $outcome round on resume', async ({ outcome, fixLoop }) => {
    const f = fixture({ review: review(report([blocker], [])), 'red-tests': red(failing), implement });
    const initial = await pipeline(f, { SDLC_REVIEW_MAX_LOOPS: '1' });
    expect(initial.status).toBe(0);
    const roundsPath = path.join(f.dir, LOG, 'review-rounds.json');
    const rounds = JSON.parse(await fs.readFile(roundsPath, 'utf8'));
    rounds[0].outcome = outcome;
    if (fixLoop === undefined) delete rounds[0].fixLoop;
    else rounds[0].fixLoop = fixLoop;
    await fs.writeFile(roundsPath, JSON.stringify(rounds));
    const resumed = await pipeline(f, { FROM: 'review', SDLC_REVIEW_MAX_LOOPS: '1' });
    expect(resumed.status).toBe(1);
    expect(resumed.stdout).toContain('REVIEW NOT RESOLVED after 1 fix loop(s)');
    expect(resumed.calls).toEqual(['review']);
    const updated = JSON.parse(await fs.readFile(roundsPath, 'utf8'));
    expect(updated.at(-1).outcome).toBe('stopped: 1 fix loop(s) used, findings still open');
  });

  it.each([{ id: 'C14', from: 'spec' }, { id: 'C15', from: 'plan' }])('$id archives prior rounds on restart from $from', async ({ from }) => {
    const f = fixture({ review: review(report([blocker], [])), 'red-tests': red(failing), implement });
    const log = path.join(f.dir, LOG);
    await fs.mkdir(log, { recursive: true });
    await fs.writeFile(path.join(log, 'review-rounds.json'), JSON.stringify([{ round: 1, verdict: 'changes', findings: [], outcome: 'fix loop 1 of 1' }]));
    if (from === 'plan') await fs.writeFile(path.join(f.dir, 'work/items/add-sum/specs-1.md'), 'spec');
    const r = await pipeline(f, { FROM: from, SDLC_REVIEW_MAX_LOOPS: '1' });
    expect(r.calls.filter(x => x === 'red-tests')).toHaveLength(2);
    expect(r.status).toBe(0);
    const previous = path.join(log, 'previous');
    const archived = (await Promise.all((await fs.readdir(previous)).map(dir => fs.readdir(path.join(previous, dir))))).flat();
    expect(archived.some(name => name.includes('review-rounds'))).toBe(true);
  });
});
