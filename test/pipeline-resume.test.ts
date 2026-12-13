import fs from 'node:fs';
import path from 'node:path';
import { spawnAgentProcess } from '../src/pipeline/agent.js';
import { runTimeline } from '../src/runs/timeline.js';
import { tileAgentText } from '../web/ui/src/tileAgent.js';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  DOCS, LOG, SLUG, filesIn, fixture, git, pipeline, read, statusOf, subjects,
} from './pipeline-fixture.js';

// The runs are long chains of synchronous git and test runs: yield between tests so the runner's messages get through.
afterEach(() => new Promise<void>(resolve => { setImmediate(resolve); }));
// A run takes seconds, and many more on a loaded machine.
vi.setConfig({ testTimeout: 300_000 });

describe('resuming', () => {
  test.each([
    { source: 'stage pick', pick: 'opus', force: '', expected: 'opus' },
    { source: 'forced model', pick: 'opus', force: 'haiku', expected: 'haiku' },
    { source: 'built-in model', pick: '', force: '', expected: 'sonnet' },
  ])('a running Implement tile follows the resumed agent with a $source', async ({ pick, force, expected }) => {
    const f = fixture();
    fs.writeFileSync(path.join(f.bin, 'codex'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const first = await pipeline(f, { AGENT_IMPLEMENT: 'codex', SDLC_AGENT_CHECK: 'off' });
    expect(first.status).toBe(1);
    const rounds = () => {
      const rows = read(f.dir, `${LOG}/attempts.jsonl`).trim().split('\n').map(line => JSON.parse(line));
      return runTimeline(rows).stages.find(stage => stage.stage === 'Implement')!.rounds;
    };
    expect(tileAgentText({ key: 'implement', rounds: rounds() })).toBe('codex · default');

    let tile = '';
    const resumed = await pipeline(f, { MODEL_IMPLEMENT: pick }, {
      from: 'implement', model: force, spawnAgent: req => {
        const status = statusOf(f.dir);
        if (status.stage === 'Implement') {
          expect(req.args.slice(req.args.indexOf('--model'), req.args.indexOf('--model') + 2)).toEqual(['--model', expected]);
          expect(status.models.implement.harnessModel).toBe(expected);
          tile = tileAgentText({ key: 'implement', running: true, rounds: rounds(), models: status.models });
        }
        return spawnAgentProcess(req);
      },
    });
    expect(resumed.status).toBe(0);
    expect(rounds().slice(-1)[0]).toMatchObject({ startedBy: 'resume', agent: 'claude', model: expected });
    expect(tile).toBe(`claude · ${expected}`);
  });

  test('a resumed Implement reads a fresh tests.log, and tests the developer committed meanwhile are not a guard failure', async () => {
    const f = fixture();
    let r = await pipeline(f, { MAX_ATTEMPTS: '1', FAKE_NO_IMPL: '1' });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain(`GREEN GATE FAILED after 1 attempts and no test defect was claimed. See ${LOG}/tests.log`);
    // a stale log, and the branch brought up to date with a change to an existing test
    fs.writeFileSync(path.join(f.dir, LOG, 'tests.log'), 'STALE: everything passed\n');
    fs.appendFileSync(path.join(f.dir, 'src/existing.test.mjs'), "test('one is still 1', () => assert.equal(one(), 1));\n");
    git(f.dir, 'commit', '-qam', `Merge branch 'main' into feature/${SLUG}`);
    for (const x of fs.readdirSync(f.fake).filter(x => x.startsWith('seen-tests-'))) fs.rmSync(path.join(f.fake, x));

    r = await pipeline(f, { FROM: 'implement' });
    expect([r.status, r.stderr]).toEqual([0, '']);
    expect(r.stdout).toMatch(/Resuming at implement from tests commit [0-9a-f]{7}\n/);
    expect(r.stdout).not.toContain('GUARD FAILED');
    // The agent check (a read-only prompt the fake answers without counting it as a stage's call) starts each agent stage.
    expect(r.calls).toEqual(['implement', 'review']);
    expect(read(f.fake, 'checks.txt').trim().split('\n')).toEqual(['check', 'check']);
    expect(r.stdout).toMatch(/agent check: .* answered in \d+s/);
    const seen = read(f.fake, 'seen-tests-0.log');
    expect(seen).not.toContain('STALE');
    expect(seen).toContain('ERROR src/sum.test.mjs: failed to run');
    // The earlier run's log was moved aside, not deleted.
    const aside = fs.readdirSync(path.join(f.dir, LOG, 'previous')).map(d => path.join(f.dir, LOG, 'previous', d, 'tests.log')).filter(x => fs.existsSync(x));
    expect(aside.map(x => fs.readFileSync(x, 'utf8'))).toContain('STALE: everything passed\n');
  });

  test('FROM=implement without a red-tests commit fails, and FROM=plan without a spec fails', async () => {
    const f = fixture();
    let r = await pipeline(f, { FROM: 'implement' });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain(`WARNING: no baseline from the original run`);
    expect(r.stdout).toContain(`FROM=implement but no red-tests commit found for ${SLUG}`);
    r = await pipeline(f, {}, { from: 'plan' });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain(`FROM=plan but ${DOCS}/specs-1.md is missing: run Spec first`);
    expect(r.calls).toEqual([]);
  });

  test('resuming from Plan/Red tests multiple times keeps existing red tests, injects dynamic prompt, strips implement commits for red gate, and tracks cumulative red tests', async () => {
    const f = fixture();
    // Run 1: full run creates [red-tests] #1 (src/sum.test.mjs) and [finalise] (src/sum.mjs)
    let r = await pipeline(f);
    expect([r.status, r.stderr]).toEqual([0, '']);
    expect(r.prompts).not.toContain('## Existing Red Tests on This Branch');

    // Run 2: resume from Plan, Red tests expands coverage with src/sub.test.mjs while keeping src/sum.test.mjs
    fs.writeFileSync(
      path.join(f.fake, 'red-tests.sh'),
      `set -e\necho "cases v2" > "$FAKE_DOCS/test-cases-1.md"\nprintf "import { test } from 'node:test';\\nimport assert from 'node:assert/strict';\\nimport { sub } from './sub.mjs';\\ntest('sub subtracts', () => assert.equal(sub(5, 2), 3));\\n" > src/sub.test.mjs\n`,
    );
    fs.writeFileSync(
      path.join(f.fake, 'implement.sh'),
      `set -e\nprintf 'export const sum = (a, b) => a + b;\\n' > src/sum.mjs\nprintf 'export const sub = (a, b) => a - b;\\n' > src/sub.mjs\n`,
    );
    r = await pipeline(f, { FROM: 'plan' });
    expect([r.status, r.stderr]).toEqual([0, '']);
    expect(r.calls).toEqual(['plan', 'red-tests', 'implement', 'review']);
    expect(r.prompts).toContain('## Existing Red Tests on This Branch');
    expect(r.prompts).toContain('- src/sum.test.mjs');
    // The Review agent still sees the whole feature: it diffs from the first red-tests commit, not from the one this
    // resume added above the implementation.
    const redShas = git(f.dir, 'log', '--format=%H', '--reverse', `--grep=^\\[red-tests\\] test(${SLUG}): add failing tests`).split('\n');
    expect(redShas).toHaveLength(2);
    const reviewPrompt = r.prompts.slice(r.prompts.indexOf('== review'));
    expect(reviewPrompt).toContain(`git diff ${redShas[0]}`);
    expect(reviewPrompt).not.toContain(redShas[1]);
    const redAfter2 = JSON.parse(read(f.dir, `${LOG}/red.json`));
    expect(redAfter2.suiteErrors.map((e: { file: string }) => e.file).sort()).toEqual(['src/sub.test.mjs', 'src/sum.test.mjs']);

    // Run 3: resume from Red tests where existing tests are already sufficient (no test or doc edits)
    fs.writeFileSync(path.join(f.fake, 'red-tests.sh'), 'set -e\n');
    r = await pipeline(f, { FROM: 'red-tests' });
    expect([r.status, r.stderr]).toEqual([0, '']);
    expect(r.stdout).toMatch(/existing red tests in [0-9a-f]{7} are sufficient; no new test commit needed/);
    expect(r.prompts).toContain('- src/sum.test.mjs');
    expect(r.prompts).toContain('- src/sub.test.mjs');
    const redAfter3 = JSON.parse(read(f.dir, `${LOG}/red.json`));
    expect(redAfter3.suiteErrors.map((e: { file: string }) => e.file).sort()).toEqual(['src/sub.test.mjs', 'src/sum.test.mjs']);
  });

  test('resuming at Red tests fails the red gate if a modified test passes even with implement commits removed, and guards against source edits', async () => {
    const f = fixture();
    let r = await pipeline(f);
    expect([r.status, r.stderr]).toEqual([0, '']);

    // Vacuous test that passes even when implementation commits are removed -> RED GATE FAILED
    fs.writeFileSync(
      path.join(f.fake, 'red-tests.sh'),
      `set -e\nprintf "import { test } from 'node:test';\\ntest('vacuous', () => {});\\n" > src/sum.test.mjs\n`,
    );
    r = await pipeline(f, { FROM: 'red-tests' });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain(`RED GATE FAILED: new tests pass before implementation. See ${LOG}/tests.log`);

    // Restore valid red test, then make the red-tests agent touch a production source file -> GUARD FAILED
    git(f.dir, 'checkout', '--', 'src/sum.test.mjs');
    fs.writeFileSync(
      path.join(f.fake, 'red-tests.sh'),
      `set -e\necho "// touched by red-tests" >> src/existing.mjs\n`,
    );
    r = await pipeline(f, { FROM: 'red-tests' });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('GUARD FAILED: source files were modified during Red tests');
  });
});

describe('a re-attempt', () => {
  const runLines = (dir: string): Record<string, any>[] => read(dir, `${LOG}/attempts.jsonl`).split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(r => r.kind === 'run');

  test('the first start is number 1 with no previous; the second says how the first ended, in the log, status.json and the run line', async () => {
    const f = fixture();
    let r = await pipeline(f, { MAX_ATTEMPTS: '1', FAKE_NO_IMPL: '1' });
    expect(r.status).toBe(1);
    expect(r.stdout).not.toMatch(/Start \d+ of this item/);
    expect(runLines(f.dir)).toMatchObject([{ n: 1, trigger: 'cli' }]);
    expect(runLines(f.dir)[0].previous).toBeUndefined();
    expect(statusOf(f.dir)).toMatchObject({ run_number: 1 });

    r = await pipeline(f, { FROM: 'implement', SDLC_RUN_TRIGGER: 'ui' });
    expect(r.stdout).toMatch(/Start 2 of this item, started from the web UI: the previous start ended failed at .*\(/);
    expect(r.stdout.indexOf(`SDLC: ${SLUG} on branch`)).toBeLessThan(r.stdout.indexOf('Start 2 of this item'));
    const second = runLines(f.dir)[1];
    expect(second).toMatchObject({ n: 2, trigger: 'ui', previous: { state: 'failed' } });
    expect(second.previous.stage).toBeTruthy();
    expect(statusOf(f.dir)).toMatchObject({ run_number: 2, previous_run: { state: 'failed' } });
  });

  test('a start from Spec sets aside an earlier pull request\'s CI failure, merge failure and review comments; a resume at Implement keeps them', async () => {
    const f = fixture();
    const feedback = { 'ci-failure.md': '# CI failure of the pull request\n\nSTALE-CI no-useless-escape\n', 'merge-failure.md': 'STALE-MERGE conflict\n', 'pr-comments.md': 'STALE-COMMENT rename the button\n' };
    fs.mkdirSync(path.join(f.dir, DOCS), { recursive: true });
    for (const [name, body] of Object.entries(feedback)) fs.writeFileSync(path.join(f.dir, DOCS, name), body);
    git(f.dir, 'add', '-A');
    git(f.dir, 'commit', '-qm', 'an earlier run left its pull request feedback');

    let r = await pipeline(f);
    expect([r.status, r.stderr]).toEqual([0, '']);
    expect(r.prompts).not.toMatch(/STALE-(CI|MERGE|COMMENT)/);
    for (const name of Object.keys(feedback)) expect(fs.existsSync(path.join(f.dir, DOCS, name))).toBe(false);
    const aside = fs.readdirSync(path.join(f.dir, LOG, 'previous')).flatMap(d => fs.readdirSync(path.join(f.dir, LOG, 'previous', d)));
    expect(aside).toEqual(expect.arrayContaining(Object.keys(feedback)));

    // "Restart Implement with the CI failure": a resume at Implement is given the failure.
    fs.writeFileSync(path.join(f.dir, DOCS, 'ci-failure.md'), '# CI failure of the pull request\n\nCURRENT-CI check (18)\n');
    r = await pipeline(f, { FROM: 'implement' });
    expect(r.prompts).toContain('CURRENT-CI check (18)');
  });
});

describe('Test repair', () => {
  // The red test expects sum(2, 3) to be 6; the Implement agent claims it contradicts the spec.
  const CLAIMING = { FAKE_EXPECT: '6', FAKE_CLAIM: '1', MAX_ATTEMPTS: '1' };

  test('a failed repair agent says how to resume; the resumed run locks the tests at the branch head and finalises', async () => {
    const f = fixture();
    let r = await pipeline(f, { ...CLAIMING, FAKE_REPAIR_FAILS: '1' });
    expect(r.status).toBe(1);
    expect(r.calls).toEqual(['spec', 'plan', 'red-tests', 'implement', 'test-repair']);
    expect(r.stdout).toContain(`== Test repair (only because the Implement agent claimed test defects)\n`);
    expect(r.stdout).toContain(`   !! agent 'test-repair' failed, see ${LOG}/test-repair.log\nResume at Test repair once fixed: ai-sdlc-helper pipeline ${SLUG} --from test-repair\n`);
    expect(statusOf(f.dir)).toMatchObject({ state: 'failed', stage: 'Test repair' });

    // the developer brings the branch up to date: a commit that changes another test
    fs.appendFileSync(path.join(f.dir, 'src/existing.test.mjs'), "test('one is still 1', () => assert.equal(one(), 1));\n");
    git(f.dir, 'commit', '-qam', `Merge branch 'main' into feature/${SLUG}`);
    r = await pipeline(f, { MAX_ATTEMPTS: '1' }, { from: 'test-repair' });
    expect([r.status, r.stderr]).toEqual([0, '']);
    expect(r.calls).toEqual(['test-repair', 'test-audit', 'review']);
    expect(r.stdout).toMatch(/ test repair accepted; tests locked again at [0-9a-f]{7}\n/);
    expect(subjects(f.dir)).toEqual([
      `chore(backlog): mark ${SLUG} done`, `[finalise] feat(${SLUG}): implement per ${DOCS}/specs-1.md`,
      `[test-repair] test(${SLUG}): repair invalid tests (mechanically checked and audited)`, `Merge branch 'main' into feature/${SLUG}`,
      `chore(${SLUG}): cost log`, `[red-tests] test(${SLUG}): add failing tests`,
      `[plan] docs(${SLUG}): add the plan`, `[spec] docs(${SLUG}): add the spec`,
    ]);
    expect(filesIn(f.dir, 'HEAD~2')).toEqual(['src/sum.test.mjs', `${DOCS}/cost/cost.json`, `${DOCS}/cost/cost.md`, `${DOCS}/test-audit.md`, `${DOCS}/test-issues.md`, `${DOCS}/test-repair-1.md`]);
    expect(read(f.dir, `${LOG}/test-repair.diff`)).toContain('+test(\'sum adds\', () => assert.equal(sum(2, 3), 5));');
    expect(read(f.dir, `${DOCS}/test-audit.md`)).toBe('VERDICT: VALID\n');
    // the auditor runs read-only, with its own model
    const audit = read(f.fake, 'args-test-audit.txt').split('\n');
    expect(audit.slice(audit.indexOf('--model'))).toEqual(['--model', 'opus', '--effort', 'medium', '--allowedTools', 'Read', 'Glob', 'Grep', '--max-turns', '15', '']);
  });

  test('an auditor that does not say VALID rejects the repair and restores the tests', async () => {
    const f = fixture();
    fs.writeFileSync(path.join(f.fake, 'test-audit.out'), 'The new test asserts what the code returns.\nVERDICT: INVALID\n');
    const r = await pipeline(f, CLAIMING);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('TEST REPAIR REJECTED: independent auditor did not return VERDICT: VALID\n   tests restored to ');
    expect(read(f.dir, 'src/sum.test.mjs')).toContain('sum(2, 3), 6');
    expect(subjects(f.dir)).toEqual([`chore(${SLUG}): cost log`, `[red-tests] test(${SLUG}): add failing tests`, `[plan] docs(${SLUG}): add the plan`, `[spec] docs(${SLUG}): add the spec`]);
  });

  test('FROM=test-repair checks its preconditions first: no red-tests commit means no agent and no change', async () => {
    const f = fixture();
    fs.writeFileSync(path.join(f.dir, DOCS, 'test-issues.md'), 'src/sum.test.mjs :: sum adds :: contradicts the spec decision\n');
    const head = git(f.dir, 'rev-parse', 'HEAD');
    const r = await pipeline(f, { FROM: 'test-repair' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`REJECT: no red-tests commit found for ${SLUG}`);
    expect(r.calls).toEqual([]);
    expect(git(f.dir, 'rev-parse', 'HEAD')).toBe(head);
    expect(read(f.dir, `${DOCS}/test-issues.md`)).toContain('sum adds');
  });
});
