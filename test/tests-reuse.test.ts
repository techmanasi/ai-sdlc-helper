import { describe, expect, test, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { reusableTests, saveTestsState, worktreeFingerprint } from '../src/pipeline/tests-reuse.js';
import { checkAgent } from '../src/pipeline/agent.js';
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
  return { root, ctx, out, git, testsLog };
}

describe('a test result is reused while the code is unchanged', () => {
  test('the fingerprint follows edits, untracked files, HEAD and the test list, not the logs folder', () => {
    const r = repo();
    const first = worktreeFingerprint(r.ctx);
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

  test('a restart with nothing changed reuses the recorded result; an edit, a new tests.log or the env stops it', () => {
    const r = repo();
    expect(reusableTests(r.ctx)).toBeNull();
    r.testsLog('FAIL 2 of 10\n');
    saveTestsState(r.ctx, 'gate');
    expect(reusableTests(r.ctx)).toMatchObject({ by: 'gate' });
    r.ctx.env = { SDLC_FRESH_BASELINE: '1' };
    expect(reusableTests(r.ctx)).toBeNull();
    r.ctx.env = {};
    r.testsLog('FAIL 1 of 10\n');
    expect(reusableTests(r.ctx)).toBeNull();
    saveTestsState(r.ctx, 'baseline');
    expect(reusableTests(r.ctx)).toMatchObject({ by: 'baseline' });
    fs.writeFileSync(path.join(r.root, 'src/a.ts'), 'export const a = 3;\n');
    expect(reusableTests(r.ctx)).toBeNull();
  });

  test('an unreadable record runs the tests and says so', () => {
    const r = repo();
    r.testsLog('ok\n');
    fs.writeFileSync(path.join(r.root, 'items/s/logs/tests-state.json'), '{not json');
    expect(reusableTests(r.ctx)).toBeNull();
    expect(r.out.join('\n')).toContain('could not read items/s/logs/tests-state.json');
    expect(fs.readFileSync(path.join(r.root, 'items/s/logs/errors.log'), 'utf8')).toContain('read the recorded test result');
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
    expect(e.reason).toContain('hit the usage limit before the tests ran: Usage limit reached. Resets in 126h57m57s.');
  });

  test('a failing agent stops as an error naming its message; SDLC_AGENT_CHECK=off skips the check', async () => {
    const c = check({ rc: 2, err: 'Error: model not found: opus-9' });
    const e = await checkAgent(c.ctx, 'implement').catch(x => x);
    expect(e).toMatchObject({ code: 1, cause: 'error' });
    expect(e.reason).toMatch(/failed before the tests ran: .*model not found/);
    const off = check({ rc: 2 }, { SDLC_AGENT_CHECK: 'off' });
    await checkAgent(off.ctx, 'implement');
    expect(off.spawn).not.toHaveBeenCalled();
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
