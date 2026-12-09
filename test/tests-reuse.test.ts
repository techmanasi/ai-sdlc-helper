import { describe, expect, test, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { beginBaseline, endBaseline, restoreBaseline, reusableBaseline, worktreeFingerprint } from '../src/pipeline/tests-reuse.js';
import { checkAgent, checkStageAgent } from '../src/pipeline/agent.js';
import { beginStageRound, endStageRound } from '../src/pipeline/round-record.js';
import { Exit } from '../src/pipeline/context.js';
import { Git } from '../src/pipeline/git.js';
import { runTimeline } from '../src/runs/timeline.js';
import { implementRoundError, roundError } from '../web/ui/src/stagePane.js';
import { tmp } from './helpers.js';

function repo() {
  const root = tmp('ai-sdlc-reuse-');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 't');
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src/a.ts'), 'export const a = 1;\n');
  git('add', '.');
  git('commit', '-qm', 'one');
  fs.mkdirSync(path.join(root, 'items/s/logs'), { recursive: true });
  const out: string[] = [];
  const ctx: any = {
    root, log: 'items/s/logs', docs: 'items/s', env: {}, git: new Git(root, process.env),
    config: { suites: [{ dir: '.' }], tests: { preliminary: 'scoped' }, lint: null, integration: null, node: {} },
    out: (l: string) => out.push(l),
  };
  const testsLog = (text: string) => fs.writeFileSync(path.join(root, 'items/s/logs/tests.log'), text);
  const logFile = (name: string) => path.join(root, ctx.log, name);
  const record = (id: string) => JSON.parse(fs.readFileSync(logFile(`baselines/${id}.json`), 'utf8'));
  return { root, ctx, out, git, testsLog, logFile, record };
}

describe('a test result is reused while the code is unchanged', () => {
  test('the fingerprint follows edits, untracked files, HEAD and the test list, not the docs folder', () => {
    const r = repo();
    const doc = path.join(r.root, 'items/s/ci-failure.md');
    fs.writeFileSync(doc, 'previous failure');
    r.git('add', 'items/s/ci-failure.md');
    r.git('commit', '-qm', 'record failure');
    const first = worktreeFingerprint(r.ctx);
    fs.writeFileSync(doc, 'new failure');
    fs.writeFileSync(path.join(r.root, 'items/s/pr-comments.md'), 'comment');
    fs.writeFileSync(path.join(r.root, 'items/s/logs/impl-1.json'), '{}');
    expect(worktreeFingerprint(r.ctx)).toBe(first);
    fs.writeFileSync(path.join(r.root, 'src/a.ts'), 'export const a = 2;\n');
    const edited = worktreeFingerprint(r.ctx);
    expect(edited).not.toBe(first);
    fs.writeFileSync(path.join(r.root, 'src/b.ts'), 'export const b = 1;\n');
    const added = worktreeFingerprint(r.ctx);
    expect(added).not.toBe(edited);
    fs.writeFileSync(path.join(r.root, 'src/b.ts'), 'export const b = 2;\n');
    expect(worktreeFingerprint(r.ctx)).not.toBe(added);
    const before = worktreeFingerprint(r.ctx);
    fs.writeFileSync(path.join(r.root, 'items/s/logs/test-list.json'), '["x"]');
    expect(worktreeFingerprint(r.ctx)).not.toBe(before);
    const listed = worktreeFingerprint(r.ctx);
    r.git('add', 'src');
    r.git('commit', '-qm', 'two');
    expect(worktreeFingerprint(r.ctx)).not.toBe(listed);
  });

  test('restores the failing baseline and its counts byte for byte after a gate', () => {
    const r = repo();
    const start = beginBaseline(r.ctx)!;
    const log = Buffer.from('ERROR src/a.test.ts: failed to run\r\nFAIL ×\r\n');
    const results = '{"tests":[{"status":"skipped"},{"status":"failed"}],"suiteErrors":[{}]}\r\n';
    fs.writeFileSync(r.logFile('tests.log'), log);
    fs.writeFileSync(r.logFile('tests.json'), results);
    endBaseline(r.ctx, start);
    r.testsLog('gate output');
    fs.writeFileSync(r.logFile('tests.json'), '{}');
    const match = reusableBaseline(r.ctx)!;
    expect(match).toMatchObject({ id: start.id, completed: true, counts: { total: 2, failed: 2 }, durationSec: expect.any(Number) });
    expect(restoreBaseline(r.ctx, match)).toBe(true);
    expect(fs.readFileSync(r.logFile('tests.log'))).toEqual(log);
    expect(fs.readFileSync(r.logFile('tests.json'), 'utf8')).toBe(results);
  });

  test('interrupted runs, missing output, and runner errors are never reused', () => {
    const r = repo();
    r.testsLog('old result');
    fs.writeFileSync(r.logFile('tests.json'), '{"tests":[]}');
    const start = beginBaseline(r.ctx)!;
    expect(r.record(start.id)).toMatchObject({ completed: false });
    expect(reusableBaseline(r.ctx)).toBeNull();
    endBaseline(r.ctx, start);
    expect(r.record(start.id)).toMatchObject({ completed: false, reason: 'no test output' });
    expect(fs.existsSync(r.logFile(`baselines/${start.id}.tests.json`))).toBe(false);
    const error = beginBaseline(r.ctx)!;
    r.testsLog('ERROR: runner missing\n');
    endBaseline(r.ctx, error);
    expect(r.record(error.id)).toMatchObject({ completed: false, reason: 'the test runner failed' });
    expect(fs.readFileSync(r.logFile(`baselines/${error.id}.log`), 'utf8')).toBe('ERROR: runner missing\n');
    expect(reusableBaseline(r.ctx)).toBeNull();
  });

  test('an edit during the tests marks their result incomplete', () => {
    const r = repo();
    const start = beginBaseline(r.ctx)!;
    fs.appendFileSync(path.join(r.root, 'src/a.ts'), '// edited');
    r.testsLog('PASS');
    endBaseline(r.ctx, start);
    expect(r.record(start.id)).toMatchObject({ completed: false, reason: 'the code changed while the tests ran' });
    expect(reusableBaseline(r.ctx)).toBeNull();
  });

  test('a fresh baseline override, edits and HEAD moves prevent reuse', () => {
    const r = repo();
    const start = beginBaseline(r.ctx)!;
    r.testsLog('PASS');
    endBaseline(r.ctx, start);
    r.ctx.env.SDLC_FRESH_BASELINE = '1';
    expect(reusableBaseline(r.ctx)).toBeNull();
    delete r.ctx.env.SDLC_FRESH_BASELINE;
    expect(reusableBaseline(r.ctx)?.id).toBe(start.id);
    fs.appendFileSync(path.join(r.root, 'src/a.ts'), '// edited');
    expect(reusableBaseline(r.ctx)).toBeNull();
    r.git('checkout', '--', 'src/a.ts');
    r.git('commit', '--allow-empty', '-qm', 'new head');
    expect(reusableBaseline(r.ctx)).toBeNull();
  });

  test('keeps all records and reuses the newest matching intact log', () => {
    const r = repo();
    const ids = [];
    for (let i = 0; i < 11; i++) {
      const start = beginBaseline(r.ctx)!;
      ids.push(start.id);
      r.testsLog(String(i));
      if (i !== 9) fs.writeFileSync(r.logFile('tests.json'), '{"tests":[]}');
      endBaseline(r.ctx, start);
    }
    const files = fs.readdirSync(r.logFile('baselines'));
    expect(files.filter(f => f.endsWith('.json') && !f.endsWith('.tests.json'))).toHaveLength(11);
    expect(fs.readFileSync(r.logFile(`baselines/${ids[0]}.log`), 'utf8')).toBe('0');
    const unrelated = { ...r.record(ids[10]), fingerprint: 'different worktree' };
    for (let i = 0; i < 500; i++) {
      fs.writeFileSync(r.logFile(`baselines/9999-${i}.json`), JSON.stringify(unrelated));
    }
    expect(reusableBaseline(r.ctx)?.id).toBe(ids[10]);
    fs.writeFileSync(r.logFile(`baselines/${ids[10]}.log`), 'changed');
    const match = reusableBaseline(r.ctx)!;
    expect(match.id).toBe(ids[9]);
    r.testsLog('before restore');
    expect(restoreBaseline(r.ctx, match)).toBe(true);
    const kept = fs.readdirSync(r.logFile('previous')).map(dir => r.logFile(`previous/${dir}/tests.log`))
      .filter(file => fs.existsSync(file)).map(file => fs.readFileSync(file, 'utf8'));
    expect(kept).toEqual(expect.arrayContaining(['0', '1', '9', 'before restore']));
    expect(fs.existsSync(r.logFile('tests.json'))).toBe(false);
  });

  test('skips a corrupt record, recording the error once', () => {
    const r = repo();
    const good = beginBaseline(r.ctx)!;
    r.testsLog('PASS');
    endBaseline(r.ctx, good);
    const broken = beginBaseline(r.ctx)!;
    fs.writeFileSync(r.logFile(`baselines/${broken.id}.json`), '{not json');
    expect(reusableBaseline(r.ctx)?.id).toBe(good.id);
    expect(reusableBaseline(r.ctx)?.id).toBe(good.id);
    const errors = fs.readFileSync(r.logFile('errors.log'), 'utf8');
    expect(errors.split(`read baseline ${broken.id}.json`)).toHaveLength(2);
    expect(r.out.join('\n')).toContain('WARNING:');
  });

  test('an attempt check on unchanged code is reused like a baseline, newest first', () => {
    const r = repo();
    const base = beginBaseline(r.ctx)!;
    r.testsLog('baseline: 3 failed');
    endBaseline(r.ctx, base);
    fs.writeFileSync(r.logFile('tests.json'), '{"tests":[{"status":"failed","file":"src/a.test.ts"}]}');
    const check = beginBaseline(r.ctx, 'gate')!;
    expect(fs.existsSync(r.logFile('tests.json'))).toBe(true);
    expect(fs.existsSync(r.logFile('tests.log'))).toBe(false);
    r.testsLog('gate: 1 failed');
    fs.writeFileSync(r.logFile('tests.json'), '{"tests":[{"status":"failed"},{"status":"passed"}]}');
    endBaseline(r.ctx, check);
    r.testsLog('overwritten later');
    const match = reusableBaseline(r.ctx)!;
    expect(match).toMatchObject({ id: check.id, by: 'gate', completed: true, counts: { total: 2, failed: 1 } });
    expect(restoreBaseline(r.ctx, match)).toBe(true);
    expect(fs.readFileSync(r.logFile('tests.log'), 'utf8')).toBe('gate: 1 failed');
  });

  test('a check that wrote no new tests.json keeps no copy of the previous one', () => {
    const r = repo();
    fs.writeFileSync(r.logFile('tests.json'), '{"tests":[]}');
    const check = beginBaseline(r.ctx, 'gate')!;
    r.testsLog('lint failed before the tests');
    endBaseline(r.ctx, check);
    expect(fs.existsSync(r.logFile(`baselines/${check.id}.tests.json`))).toBe(false);
  });

  test('retains every attempt check alongside the baseline', () => {
    const r = repo();
    const base = beginBaseline(r.ctx)!;
    r.testsLog('baseline');
    endBaseline(r.ctx, base);
    for (let i = 0; i < 12; i++) {
      const check = beginBaseline(r.ctx, 'gate')!;
      r.testsLog(`gate ${i}`);
      endBaseline(r.ctx, check);
    }
    const records = fs.readdirSync(r.logFile('baselines')).filter(f => f.endsWith('.json') && !f.endsWith('.tests.json'));
    expect(records).toHaveLength(13);
    expect(records).toContain(`${base.id}.json`);
  });
});

describe('the agent check before the baseline', () => {
  function check(reply: { rc: number; err?: string }, env: Record<string, string> = {}) {
    const r = repo();
    const spawn = vi.fn(async (req: any) => {
      fs.writeFileSync(req.stdout, '');
      fs.writeFileSync(req.stderr, reply.err ?? '');
      return reply.rc;
    });
    const ctx = { ...r.ctx, env, config: { ...r.ctx.config, agent: { harness: 'claude' } }, spawnAgent: spawn, status: { write() {} } };
    return { ctx, spawn, out: r.out, root: r.root };
  }

  test('an agent that answers lets the tests run', async () => {
    const c = check({ rc: 0 });
    await checkAgent(c.ctx, 'implement');
    expect(c.spawn).toHaveBeenCalledTimes(1);
    expect(c.spawn.mock.calls[0][0]).toMatchObject({ timeoutMs: 120_000, stdout: path.join(c.root, 'items/s/logs/agent-check.json') });
    expect(c.out.at(-1)).toMatch(/agent check: claude.* answered in \d+s/);
  });

  test('a usage limit stops at once as a limit, with the provider\'s reset', async () => {
    const c = check({ rc: 1, err: 'Usage limit reached. Resets in 126h57m57s.' });
    const e = await checkAgent(c.ctx, 'implement').catch(x => x);
    expect(e).toBeInstanceOf(Exit);
    expect(e).toMatchObject({ code: 1, cause: 'limit' });
    expect(e.reason).toContain('hit the usage limit before the stage started: Usage limit reached. Resets in 126h57m57s.');
  });

  test('a failing agent stops as an error naming its message; SDLC_AGENT_CHECK=off skips the check', async () => {
    const c = check({ rc: 2, err: 'Error: model not found: opus-9' });
    const e = await checkAgent(c.ctx, 'implement').catch(x => x);
    expect(e).toMatchObject({ code: 1, cause: 'error' });
    expect(e.reason).toMatch(/failed before the stage started: .*model not found/);
    expect(fs.readFileSync(path.join(c.root, 'items/s/logs/errors.log'), 'utf8')).toContain('model not found: opus-9');
    const off = check({ rc: 2 }, { SDLC_AGENT_CHECK: 'off' });
    await checkAgent(off.ctx, 'implement');
    expect(off.spawn).not.toHaveBeenCalled();
  });

  test('with SDLC_LIMIT_RETRY set, a usage limit does not stop: the stage\'s agent waits for the reset', async () => {
    const c = check({ rc: 1, err: 'Usage limit reached. Resets in 126h57m57s.' }, { SDLC_LIMIT_RETRY: '60' });
    await checkAgent(c.ctx, 'implement');
    expect(c.out.at(-1)).toMatch(/agent check: claude.* hit the usage limit .*the stage's agent waits for the reset/);
  });

  test('checkStageAgent starts the check-agent step, and SDLC_AGENT_CHECK=off skips the step too', async () => {
    const steps: string[] = [];
    const c = check({ rc: 0 });
    await checkStageAgent({ ...c.ctx, status: { write() {}, beginStep: (k: string) => { steps.push(k); } } } as never, 'spec');
    expect([steps, c.spawn.mock.calls.length]).toEqual([['check-agent'], 1]);
    const off = check({ rc: 0 }, { SDLC_AGENT_CHECK: 'off' });
    await checkStageAgent({ ...off.ctx, status: { write() {}, beginStep: (k: string) => { steps.push(k); } } } as never, 'spec');
    expect([steps, off.spawn.mock.calls.length]).toEqual([['check-agent'], 0]);
  });
});

describe('each round keeps its error', () => {
  test('the round record carries the stop reason, and the run page shows it after the next round', () => {
    const r = repo();
    const ctx = { ...r.ctx, from: 'implement' };
    const file = path.join(r.root, 'items/s/logs/attempts.jsonl');
    const row = (x: object) => fs.appendFileSync(file, `${JSON.stringify(x)}\n`);
    row({ kind: 'stage', at: '2026-11-29T18:00:00', stage: 'Implement' });
    beginStageRound(ctx, 'Implement');
    endStageRound(ctx, { cause: 'limit', next: 'stop', error: `agent 'impl-1' hit the usage limit: Resets in 3h ${'x'.repeat(3000)}` });
    row({ kind: 'end', at: '2026-11-29T18:01:00', state: 'failed', stage: 'Implement' });
    row({ kind: 'stage', at: '2026-11-29T18:05:00', stage: 'Implement' });
    beginStageRound({ ...ctx }, 'Implement');
    endStageRound({ ...ctx }, { cause: 'passed', next: 'next-stage' });
    const rows = fs.readFileSync(file, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    const rounds = runTimeline(rows).stages.find(s => s.stage === 'Implement')!.rounds;
    expect(rounds).toHaveLength(2);
    expect(rounds[0].error).toMatch(/^agent 'impl-1' hit the usage limit: Resets in 3h x+$/);
    expect(rounds[0].error!.length).toBe(2000);
    expect(rounds[1].error).toBeUndefined();
    expect(implementRoundError(rounds[0] as never, [])).toBe(rounds[0].error);
    expect(roundError(rounds[0] as never, 'implement', [])).toBe(rounds[0].error);
  });

  test('Implement leaves an error its attempt row already shows to that row', () => {
    const round = { started: '2026-11-29T18:00:00', ended: '2026-11-29T18:10:00', steps: [], error: 'the run stopped' };
    const attempt = { kind: 'agent', at: '2026-11-29T18:05:00', stage: 'implement', agent: 'impl-1', error: 'quota' } as never;
    expect(implementRoundError(round, [attempt])).toBe('');
    expect(roundError(round, 'implement', [attempt])).toBe('quota');
  });
});
