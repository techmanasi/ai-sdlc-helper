// Each Implement baseline and each attempt's test check keeps its own record and test output under <log>/baselines.
// A restart at Implement restores the newest completed one for the same worktree instead of running the baseline,
// even after a later run has replaced the working logs.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { testCounts } from '../runners/types.js';
import { at, stamp, type Ctx } from './context.js';
import { keepError } from './errors.js';

export type ReuseCtx = Pick<Ctx, 'root' | 'docs' | 'log' | 'git' | 'config' | 'env' | 'out'>;

export interface BaselineRecord {
  /** Which run wrote it: the baseline, or an attempt's test check (gate). Absent means baseline. */
  by?: 'baseline' | 'gate';
  fingerprint: string;
  startedAt: string;
  endedAt?: string;
  durationSec?: number;
  completed: boolean;
  reason?: string;
  counts?: { total: number; failed: number };
  logSha1?: string;
}

const sha1 = (...parts: Array<string | Buffer>): string => {
  const h = crypto.createHash('sha1');
  for (const p of parts) h.update(p).update('\0');
  return h.digest('hex');
};

const readOr = (file: string): string => {
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
};

/**
 * The worktree as the tests see it: HEAD, the diff of tracked files, and the content of untracked files, with the run's
 * own docs folder left out (it changes on every run). The test list and the test settings are part of it too.
 */
export function worktreeFingerprint(ctx: ReuseCtx): string {
  const docs = `:(exclude,literal)${ctx.docs}`;
  const head = ctx.git.tryRun('rev-parse', 'HEAD')?.trim() || '';
  const diff = ctx.git.run('diff', '--binary', 'HEAD', '--', '.', docs);
  const untracked = ctx.git.run('ls-files', '--others', '--exclude-standard', '-z', '--', '.', docs).split('\0').filter(Boolean).sort();
  let blobs = '';
  for (let i = 0; i < untracked.length; i += 200) blobs += ctx.git.run('hash-object', '--', ...untracked.slice(i, i + 200));
  const { suites, tests, lint, integration, node } = ctx.config as unknown as Record<string, unknown>;
  return sha1(head, diff, untracked.join('\n'), blobs, readOr(at(ctx, `${ctx.log}/test-list.json`)), JSON.stringify({ suites, tests, lint, integration, node }));
}

const directory = (ctx: ReuseCtx) => at(ctx, `${ctx.log}/baselines`);
const logHash = (bytes: Buffer) => crypto.createHash('sha1').update(bytes).digest('hex');
const json = (record: BaselineRecord) => `${JSON.stringify(record, null, 2)}\n`;

function warn(ctx: ReuseCtx, action: string, error: unknown): void {
  keepError(ctx, action, String(error));
  ctx.out(`WARNING: could not ${action} (see ${ctx.log}/errors.log)`);
}

/** A file's identity and last write, or '' when it is missing. */
function statKey(file: string): string {
  try { const s = fs.statSync(file); return `${s.ino}:${s.size}:${s.mtimeMs}`; } catch { return ''; }
}

function recordIds(ctx: ReuseCtx): string[] {
  return fs.readdirSync(directory(ctx)).filter(f => f.endsWith('.json') && !f.endsWith('.tests.json'))
    .map(f => f.slice(0, -5)).sort().reverse();
}

interface StartedBaseline { id: string; fingerprint: string; started: Date; by: 'baseline' | 'gate'; priorResults: string }

export function beginBaseline(ctx: ReuseCtx, by: 'baseline' | 'gate' = 'baseline'): StartedBaseline | null {
  try {
    const fingerprint = worktreeFingerprint(ctx);
    fs.mkdirSync(directory(ctx), { recursive: true });
    // tests.log starts empty, so a skipped test command or a runner error cannot leave an earlier log looking fresh.
    // tests.json stays (the run picks its target files from the previous one); it counts as this run's once it changes.
    fs.rmSync(at(ctx, `${ctx.log}/tests.log`), { force: true });
    const priorResults = statKey(at(ctx, `${ctx.log}/tests.json`));
    const started = new Date();
    const prefix = started.toISOString().replace(/[:.]/g, '-');
    const record: BaselineRecord = { by, fingerprint, startedAt: stamp(started), completed: false };
    for (let n = 0; ; n++) {
      const id = n ? `${prefix}-${String(n).padStart(6, '0')}` : prefix;
      try {
        fs.writeFileSync(`${directory(ctx)}/${id}.json`, json(record), { flag: 'wx' });
        return { id, fingerprint, started, by, priorResults };
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
    }
  } catch (e) { warn(ctx, 'start the baseline record', e); return null; }
}

export function endBaseline(ctx: ReuseCtx, started: StartedBaseline | null): void {
  if (!started) return;
  try {
    const ended = new Date();
    const base = `${directory(ctx)}/${started.id}`;
    const record: BaselineRecord = {
      by: started.by, fingerprint: started.fingerprint, startedAt: stamp(started.started), endedAt: stamp(ended),
      durationSec: Math.max(0, Math.round((+ended - +started.started) / 1000)), completed: false,
    };
    const log = at(ctx, `${ctx.log}/tests.log`);
    if (fs.existsSync(log)) {
      const bytes = fs.readFileSync(log);
      fs.writeFileSync(`${base}.log`, bytes);
      record.logSha1 = logHash(bytes);
      if (bytes.subarray(0, 6).toString() === 'ERROR:') record.reason = 'the test runner failed';
      else if (worktreeFingerprint(ctx) !== started.fingerprint) record.reason = 'the code changed while the tests ran';
      else record.completed = true;
    } else record.reason = 'no test output';

    const results = at(ctx, `${ctx.log}/tests.json`);
    const key = statKey(results);
    if (key && key !== started.priorResults) {
      fs.copyFileSync(results, `${base}.tests.json`);
      try {
        const counts = testCounts(JSON.parse(fs.readFileSync(`${base}.tests.json`, 'utf8')));
        if (counts) record.counts = { total: counts.total, failed: counts.failed };
      } catch (e) { warn(ctx, 'count baseline test results', e); }
    }
    fs.writeFileSync(`${base}.tmp`, json(record));
    fs.renameSync(`${base}.tmp`, `${base}.json`);
    // The newest 10 of each kind: attempts' checks never push out the baselines.
    const ids = recordIds(ctx).filter(id => id !== started.id);
    const kindOf = (id: string): string => { try { return JSON.parse(readOr(`${directory(ctx)}/${id}.json`)).by || 'baseline'; } catch { return ''; } };
    const same = [started.id, ...ids.filter(id => kindOf(id) === started.by)];
    for (const id of same.slice(10)) {
      for (const ext of ['.json', '.log', '.tests.json']) fs.rmSync(`${directory(ctx)}/${id}${ext}`, { force: true });
    }
  } catch (e) { warn(ctx, 'finish the baseline record', e); }
}

export function reusableBaseline(ctx: ReuseCtx): (BaselineRecord & { id: string }) | null {
  if (ctx.env.SDLC_FRESH_BASELINE === '1' || !fs.existsSync(directory(ctx))) return null;
  try {
    const fingerprint = worktreeFingerprint(ctx);
    for (const id of recordIds(ctx)) {
      const base = `${directory(ctx)}/${id}`;
      try {
        const r: BaselineRecord = JSON.parse(fs.readFileSync(`${base}.json`, 'utf8'));
        if (typeof r?.completed !== 'boolean' || typeof r.fingerprint !== 'string' ||
            !Number.isFinite(Date.parse(r.startedAt)) || (r.completed && typeof r.logSha1 !== 'string') ||
            (r.durationSec !== undefined && !(Number.isInteger(r.durationSec) && r.durationSec >= 0))) throw new Error('invalid baseline record');
        if (!r.completed || r.fingerprint !== fingerprint) continue;
        if (logHash(fs.readFileSync(`${base}.log`)) !== r.logSha1) throw new Error('baseline log checksum mismatch');
        return { ...r, id };
      } catch (e) {
        const action = `read baseline ${id}.json`;
        if (!readOr(at(ctx, `${ctx.log}/errors.log`)).includes(` ${action}\n`)) warn(ctx, action, e);
      }
    }
  } catch (e) { warn(ctx, 'read baseline records', e); }
  return null;
}

export function restoreBaseline(ctx: ReuseCtx, rec: BaselineRecord & { id: string }): boolean {
  try {
    const base = `${directory(ctx)}/${rec.id}`;
    const results = at(ctx, `${ctx.log}/tests.json`);
    if (fs.existsSync(`${base}.tests.json`)) fs.copyFileSync(`${base}.tests.json`, results);
    else fs.rmSync(results, { force: true });
    fs.copyFileSync(`${base}.log`, at(ctx, `${ctx.log}/tests.log`));
    return true;
  } catch (e) { warn(ctx, 'restore the baseline', e); return false; }
}

/** "18:03" from a record's stamp, for the step label. */
export const clock = (when: string): string => (/T(\d{2}:\d{2})/.exec(when)?.[1] ?? when);
