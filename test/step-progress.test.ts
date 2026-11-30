import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { Status } from '../src/pipeline/status.js';
import { STEPS } from '../src/pipeline/steps.js';
import { stepOf } from '../src/runs/view.js';
import { elapsedText, stepBanner } from '../web/ui/src/stages.js';
import { fixture, pipeline, statusOf } from './pipeline-fixture.js';

afterEach(() => { vi.restoreAllMocks(); return new Promise<void>(resolve => { setImmediate(resolve); }); });
vi.setConfig({ testTimeout: 300_000 });

const tmpStatus = (stage: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'step-'));
  const s = new Status(path.join(dir, 'status.json'), 'x', 1);
  s.stage = stage;
  return { s, file: s.file, dir };
};

describe('the table of steps', () => {
  test('keys are unique within a stage and no label shows an internal name', () => {
    for (const [stage, list] of Object.entries(STEPS)) {
      expect(new Set(list.map(d => d.key)).size, stage).toBe(list.length);
      for (const d of list) expect(d.label, `${stage}/${d.key}`).not.toMatch(/precheck|namecheck|redcheck|diffcheck|resultsNow|\.json|\.sh\b/);
    }
    expect(STEPS['Test repair']).toHaveLength(15);
    expect(STEPS['Resolve conflicts']).toHaveLength(7);
  });
});

describe('Status.beginStep', () => {
  test('writes the step i of n with its label, and an unknown key or the same step again writes nothing', () => {
    const { s, file } = tmpStatus('Test repair');
    const write = vi.spyOn(s, 'write');
    s.beginStep('nope');
    expect(write).not.toHaveBeenCalled();
    s.beginStep('precheck');
    s.beginStep('precheck');
    expect(write).toHaveBeenCalledTimes(1);
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(j.step).toMatchObject({ i: 4, n: 15, label: 'Checking each claimed test really fails', key: 'precheck' });
    expect(typeof j.step.started).toBe('string');
  });

  test('a stage with no table writes nothing, and a failing write never throws', () => {
    const { s } = tmpStatus('No such stage');
    const write = vi.spyOn(s, 'write');
    s.beginStep('agent');
    expect(write).not.toHaveBeenCalled();
    s.stage = 'Spec';
    write.mockImplementation(() => { throw new Error('disk full'); });
    expect(() => s.beginStep('agent')).not.toThrow();
  });

  test('a detail is part of the label, a new detail writes again, the same one does not, and started is UTC', () => {
    const { s, file } = tmpStatus('Resolve conflicts');
    const write = vi.spyOn(s, 'write');
    s.beginStep('review', '1/3 reviewers finished');
    s.beginStep('review', '1/3 reviewers finished');
    expect(write).toHaveBeenCalledTimes(1);
    s.beginStep('review', '2/3 reviewers finished');
    expect(write).toHaveBeenCalledTimes(2);
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(j.step).toMatchObject({ i: 4, n: 7, label: 'Independent review of a doubted resolution: 2/3 reviewers finished' });
    expect(j.step.started).toMatch(/Z$/);
    expect(Number.isFinite(Date.parse(j.step.started))).toBe(true);
  });

  test('with a history dir each accepted step appends a step row; without one, or with a missing dir, nothing breaks', () => {
    const { s, dir } = tmpStatus('Test repair');
    const withLog = new Status(path.join(dir, 'status.json'), 'x', 1, path.join(dir, 'logs'));
    withLog.stage = 'Test repair';
    withLog.beginStep('precheck');
    withLog.beginStep('precheck');
    withLog.beginStep('nope');
    const rows = fs.readFileSync(path.join(dir, 'logs', 'attempts.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'step', stage: 'Test repair', key: 'precheck', label: 'Checking each claimed test really fails' });
    s.beginStep('precheck');
    expect(fs.existsSync(path.join(dir, 'attempts.jsonl'))).toBe(false);
    const bad = new Status(path.join(dir, 'status.json'), 'x', 1, path.join(dir, 'status.json', 'nope'));
    bad.stage = 'Spec';
    expect(() => bad.beginStep('agent')).not.toThrow();
  });

  test('a status line without a step has no step key', () => {
    const { s } = tmpStatus('Spec');
    expect('step' in s.line()).toBe(false);
  });

  test('performance: a write carrying the step takes well under a millisecond of CPU', () => {
    const { s } = tmpStatus('Test repair');
    s.step = { i: 5, n: 12, label: 'Repairing the claimed tests', started: '2026-01-01T00:00:00' };
    const N = 300;
    s.write(); // the first write also looks up this process's start time, once; what is timed is every write after it
    // CPU time, not wall time: this guards what the write costs, and a write waits on the disk. A loaded CI runner can
    // wait a millisecond between a write and its rename, which says nothing about the code and used to fail this test.
    const wall = performance.now();
    const before = process.cpuUsage();
    for (let k = 0; k < N; k++) s.write();
    const used = process.cpuUsage(before);
    const perWrite = (used.user + used.system) / 1000 / N;
    console.log(`Status.write() with a step: ${perWrite.toFixed(3)} ms of CPU per write (${((performance.now() - wall) / N).toFixed(3)} ms wall)`);
    expect(perWrite).toBeLessThan(1);
  });
});

describe('what the run view and banner do with a step', () => {
  const step = { i: 3, n: 12, label: 'Checking each claimed test really fails', started: '2026-01-01T10:00:00' };

  test('stepOf keeps a well-formed step and drops a missing or malformed one', () => {
    expect(stepOf(step)).toEqual({ step });
    expect(stepOf(undefined)).toEqual({});
    expect(stepOf(null)).toEqual({});
    expect(stepOf({ ...step, i: 'x' })).toEqual({});
    expect(stepOf({ ...step, label: '' })).toEqual({});
    expect(stepOf({ i: 1, n: 2, label: 'a' })).toEqual({});
  });

  test('a running run with a step shows label, step i of n, stage and progress', () => {
    expect(stepBanner({ state: 'running', stage: 'Test repair', step })).toEqual({
      label: step.label, position: 'step 3 of 12', stage: 'Test repair', percent: 17, started: step.started,
    });
  });

  test('no step, or a run that is not running (paused, failed, done, stopped), shows no banner', () => {
    expect(stepBanner({ state: 'running', stage: 'Spec' })).toBeNull();
    for (const state of ['paused', 'failed', 'done', 'stopped', 'not started']) expect(stepBanner({ state, stage: 'Spec', step }), state).toBeNull();
    expect(stepBanner({ state: 'running', stage: 'Spec', step: { ...step, i: 13 } })).toBeNull();
  });

  test('elapsed time reads as seconds then minutes, and is empty for a bad time', () => {
    const t = Date.parse('2026-01-01T10:00:00');
    expect(elapsedText('2026-01-01T10:00:00', t + 12_000)).toBe('12s');
    expect(elapsedText('2026-01-01T10:00:00', t + 65_000)).toBe('1m 05s');
    expect(elapsedText('2026-01-01T10:00:00', t - 5_000)).toBe('0s');
    expect(elapsedText('', t)).toBe('');
  });
});

describe('through a real pipeline run', () => {
  const CLAIMING = { FAKE_EXPECT: '6', FAKE_CLAIM: '1', MAX_ATTEMPTS: '1' };

  test('every step a stage names is in the table, in order, every table step is used, and writes stay bounded', async () => {
    const seen: Array<[string, string]> = [];
    const orig = Status.prototype.beginStep;
    vi.spyOn(Status.prototype, 'beginStep').mockImplementation(function (this: Status, key: string, detail = '') { seen.push([this.stage, key]); orig.call(this, key, detail); });
    let writes = 0;
    const origWrite = Status.prototype.write;
    vi.spyOn(Status.prototype, 'write').mockImplementation(function (this: Status) { writes++; origWrite.call(this); });

    const f = fixture();
    const r = await pipeline(f, CLAIMING);
    expect([r.status, r.stderr]).toEqual([0, '']);
    expect(r.calls).toEqual(['spec', 'plan', 'red-tests', 'implement', 'test-repair', 'test-audit', 'review']);

    for (const [stage, key] of seen) expect(STEPS[stage]?.some(d => d.key === key), `${stage}/${key}`).toBe(true);
    for (const [stage, list] of Object.entries(STEPS)) {
      if (stage === 'Resolve conflicts') continue; // not part of the main pipeline run
      const used = seen.filter(([s]) => s === stage).map(([, k]) => k);
      expect(used.filter(k => !list.some(d => d.key === k)), stage).toEqual([]);
      const order = used.map(k => list.findIndex(d => d.key === k));
      expect([...order].sort((a, b) => a - b), `${stage} out of order`).toEqual(order);
      // only when a run starts from that stage, or the project configures a lint command / integration tests (this fixture has neither)
      const optional = ['lint', 'integration'];
      const only = ({ Plan: ['answers'], Implement: ['agent-check', 'baseline'], Finalise: ['ci'] /* only with the full suite in CI */ } as Record<string, string[]>)[stage] ?? [];
      only.push(...optional);
      expect(list.map(d => d.key).filter(k => !used.includes(k) && !only.includes(k)), `${stage} steps never reported`).toEqual([]);
    }
    // one write per step, plus a few per stage for the stage itself: far from a per-second rate
    const steps = Object.values(STEPS).reduce((n, l) => n + l.length, 0);
    expect(writes).toBeLessThanOrEqual(steps + 8 * Object.keys(STEPS).length);
    console.log(`status writes in a full run: ${writes} (${steps} steps)`);
    expect(statusOf(f.dir).step).toBeUndefined();
    expect(statusOf(f.dir).state).toBe('done');
  });

  test('a rejected repair leaves a failed status with no step (the banner does not stay on a dead run)', async () => {
    const f = fixture();
    const r = await pipeline(f, { ...CLAIMING, FAKE_REPAIR_FAILS: '1' });
    expect(r.status).toBe(1);
    const st = statusOf(f.dir);
    expect(st.state).toBe('failed');
    expect(st.step).toBeUndefined();
  });
});
