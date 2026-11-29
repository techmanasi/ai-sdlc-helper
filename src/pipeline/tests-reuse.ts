// Whether a test result on disk still describes the code: a run restarted at Implement with nothing changed reuses the
// last baseline or gate result instead of running the tests again. The record is <log>/tests-state.json.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { at, stamp, type Ctx } from './context.js';
import { keepError } from './errors.js';

export type ReuseCtx = Pick<Ctx, 'root' | 'log' | 'git' | 'config' | 'env' | 'out'>;

export interface TestsState {
  /** The worktree, test list and test settings the result was produced from. */
  fingerprint: string;
  at: string;
  /** Which run wrote tests.log: the baseline, or an attempt's gate. */
  by: 'baseline' | 'gate';
  /** sha1 of the tests.log that run wrote: a later run of any kind changes it. */
  log: string;
}

const sha1 = (...parts: Array<string | Buffer>): string => {
  const h = crypto.createHash('sha1');
  for (const p of parts) h.update(p).update('\0');
  return h.digest('hex');
};

const readOr = (file: string): string => {
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
};

const stateFile = (ctx: Pick<Ctx, 'root' | 'log'>): string => at(ctx, `${ctx.log}/tests-state.json`);
const testsLog = (ctx: Pick<Ctx, 'root' | 'log'>): string => at(ctx, `${ctx.log}/tests.log`);

/**
 * The worktree as the tests see it: HEAD, the diff of tracked files, and the content of untracked files, with the run's
 * own logs folder left out (it changes on every run). The test list and the test settings are part of it too.
 */
export function worktreeFingerprint(ctx: ReuseCtx): string {
  const logs = `:(exclude)${ctx.log}`;
  const head = ctx.git.tryRun('rev-parse', 'HEAD')?.trim() || '';
  const diff = ctx.git.run('diff', '--binary', 'HEAD', '--', '.', logs);
  const untracked = ctx.git.run('ls-files', '--others', '--exclude-standard', '-z', '--', '.', logs).split('\0').filter(Boolean).sort();
  let blobs = '';
  for (let i = 0; i < untracked.length; i += 200) blobs += ctx.git.run('hash-object', '--', ...untracked.slice(i, i + 200));
  const { suites, tests, lint, integration, node } = ctx.config as unknown as Record<string, unknown>;
  return sha1(head, diff, untracked.join('\n'), blobs, readOr(at(ctx, `${ctx.log}/test-list.json`)), JSON.stringify({ suites, tests, lint, integration, node }));
}

/** Records that tests.log, as it is now, is the result for the current worktree. Never stops a run. */
export function saveTestsState(ctx: ReuseCtx, by: TestsState['by']): void {
  try {
    if (!fs.existsSync(testsLog(ctx))) return;
    const state: TestsState = { fingerprint: worktreeFingerprint(ctx), at: stamp(), by, log: sha1(fs.readFileSync(testsLog(ctx))) };
    fs.writeFileSync(stateFile(ctx), `${JSON.stringify(state, null, 2)}\n`);
  } catch (e) {
    keepError(ctx, 'record the test result for reuse', (e as Error).message);
    ctx.out(`WARNING: could not record ${ctx.log}/tests-state.json; the next restart runs the tests again (see ${ctx.log}/errors.log)`);
  }
}

/**
 * The recorded result when it still describes the code: same fingerprint, and tests.log is the file that run wrote.
 * Null when anything differs, when there is no record, or with SDLC_FRESH_BASELINE=1.
 */
export function reusableTests(ctx: ReuseCtx): TestsState | null {
  if (ctx.env.SDLC_FRESH_BASELINE === '1') return null;
  try {
    if (!fs.existsSync(stateFile(ctx)) || !fs.existsSync(testsLog(ctx))) return null;
    const state = JSON.parse(fs.readFileSync(stateFile(ctx), 'utf8')) as TestsState;
    if (!state?.fingerprint || !state.log) return null;
    if (sha1(fs.readFileSync(testsLog(ctx))) !== state.log) return null;
    return state.fingerprint === worktreeFingerprint(ctx) ? state : null;
  } catch (e) {
    keepError(ctx, 'read the recorded test result', (e as Error).message);
    ctx.out(`WARNING: could not read ${ctx.log}/tests-state.json; running the tests (see ${ctx.log}/errors.log)`);
    return null;
  }
}

/** "18:03" from a record's stamp, for the step label. */
export const clock = (when: string): string => (/T(\d{2}:\d{2})/.exec(when)?.[1] ?? when);
