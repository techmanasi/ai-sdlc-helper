// A pipeline killed before it closed its own logs (Stop's SIGKILL while a test run blocked it): the closer finishes them.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { describe, expect, test } from 'vitest';
import { closeRunLogs } from '../src/runs/close-logs.js';
import { closeIfGone, type RunContext } from '../src/runs/index.js';
import { readRecord, writeRecord } from '../src/runs/records.js';
import { previousState } from '../src/pipeline/status.js';
import { runTimeline } from '../src/runs/timeline.js';
import { tmp } from './helpers.js';

async function deadPid(): Promise<number> {
  const c = spawn(process.execPath, ['-e', '0'], { stdio: 'ignore' });
  await new Promise(r => c.on('exit', r));
  return c.pid!;
}

function logs(status: object, rows: object[]) {
  const root = tmp('close-logs-');
  const log = 'Docs/backlog/s1/logs';
  const dir = path.join(root, log);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify(status));
  fs.writeFileSync(path.join(dir, 'attempts.jsonl'), rows.map(r => `${JSON.stringify(r)}\n`).join(''));
  const read = (f: string) => fs.readFileSync(path.join(dir, f), 'utf8');
  const rowsNow = () => read('attempts.jsonl').trim().split('\n').map(l => JSON.parse(l));
  return { root, log, dir, read, rowsNow };
}

const killedInBaseline = (pid: number) => logs(
  { stage: 'Implement', state: 'running', pid, agent: 'impl-1', model: 'm', step: { key: 'baseline', label: 'x', at: 'x' } },
  [
    { kind: 'run', at: '2026-11-29T19:47:44', from: 'implement', n: 11 },
    { kind: 'stage', at: '2026-11-29T19:47:48', stage: 'Implement' },
    { kind: 'step', at: '2026-11-29T19:47:55', stage: 'Implement', key: 'baseline', label: 'Running the tests' },
  ],
);

describe('a run killed before it closed its logs', () => {
  test('status.json says failed, the round ends stopped with the reason, the start ends; once', async () => {
    const l = killedInBaseline(await deadPid());
    expect(closeRunLogs(l.root, l.log, 'You stopped the run; it was killed before it could record the stop')).toBe(true);
    const status = JSON.parse(l.read('status.json'));
    expect(status).toMatchObject({ stage: 'Implement', state: 'failed', agent: '', model: '' });
    expect(status.step).toBeUndefined();
    // The next start reads how this one ended: no longer "running".
    expect(previousState(path.join(l.dir, 'status.json'))).toBe('failed');
    const rows = l.rowsNow();
    expect(rows.slice(-2)).toMatchObject([
      { kind: 'round', stage: 'Implement', cause: 'stopped', next: 'stop', error: 'You stopped the run; it was killed before it could record the stop' },
      { kind: 'end', state: 'failed', stage: 'Implement' },
    ]);
    const round = runTimeline(rows).stages.find(s => s.stage === 'Implement')!.rounds!.at(-1)!;
    expect(round).toMatchObject({ cause: 'stopped', next: 'stop' });
    expect(l.read('errors.log')).toContain('killed before it could record the stop');
    expect(l.read('run.out')).toContain('killed before it could record the stop');
    const before = l.read('attempts.jsonl');
    expect(closeRunLogs(l.root, l.log, 'again')).toBe(false);
    expect(l.read('attempts.jsonl')).toBe(before);
  });

  test('a round the pipeline already closed is not closed twice; a closed start gets no second end', async () => {
    const pid = await deadPid();
    const l = logs({ stage: 'Implement', state: 'running', pid }, [
      { kind: 'run', at: 'a', n: 1 }, { kind: 'stage', at: 'b', stage: 'Implement' }, { kind: 'round', at: 'c', stage: 'Implement', cause: 'stopped' },
    ]);
    closeRunLogs(l.root, l.log, 'r');
    expect(l.rowsNow().map(r => r.kind)).toEqual(['run', 'stage', 'round', 'end']);
    const ended = logs({ stage: 'Implement', state: 'running', pid }, [{ kind: 'run', at: 'a', n: 1 }, { kind: 'end', at: 'b', state: 'failed' }]);
    expect(closeRunLogs(ended.root, ended.log, 'r')).toBe(true);
    expect(ended.rowsNow().map(r => r.kind)).toEqual(['run', 'end']);
    expect(JSON.parse(ended.read('status.json')).state).toBe('failed');
  });

  test('never touches logs whose pipeline is alive, or that are not running', () => {
    const l = killedInBaseline(process.pid);
    const before = l.read('status.json');
    expect(closeRunLogs(l.root, l.log, 'r')).toBe(false);
    expect(l.read('status.json')).toBe(before);
    const done = logs({ stage: 'Ship', state: 'done' }, []);
    expect(closeRunLogs(done.root, done.log, 'r')).toBe(false);
  });

  test('closeIfGone closes the logs too, and the wrapper log says the run finished', async () => {
    const l = killedInBaseline(await deadPid());
    const reg = path.join(l.root, 'reg');
    const ctx = { root: l.root, reg, backlogDir: 'Docs/backlog' } as RunContext;
    writeRecord(reg, { slug: 's1', worktree: l.root, pid: await deadPid(), started: '2026-01-01T00:00:00', state: 'running', exit_code: '', interrupted: false, finished: '', message: '' });
    expect(closeIfGone(ctx, 's1')).toBe(true);
    expect(readRecord(reg, 's1')).toMatchObject({ state: 'exited', stoppedBy: 'gone' });
    expect(JSON.parse(l.read('status.json')).state).toBe('failed');
    expect(l.rowsNow().at(-1)).toMatchObject({ kind: 'end', state: 'failed' });
    expect(fs.readFileSync(path.join(reg, 's1.wrapper.log'), 'utf8')).toMatch(/finished s1: supervisor \d+ is gone/);
    expect(l.read('errors.log').split('is gone (killed or crashed)').length).toBe(2);
  });
});
