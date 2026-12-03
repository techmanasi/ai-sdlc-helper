// Step checkpoints: each stage records the steps it finished, with the worktree and docs hashes after each one, in
// <log>/checkpoints.jsonl. A run resumed at the stage it stopped in starts after the last finished step when nothing
// has changed since; when the code or the docs changed, the stage starts again from its first step.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { at, stamp } from './context.js';
import { keepError } from './errors.js';
import { pruneStage, stepRef } from './copies.js';
import { keepRef, restoreFiles, snapshotFiles } from './snapshot.js';
import { worktreeFingerprint, type ReuseCtx } from './tests-reuse.js';

/** What the checkpoints need of the run: the slug names the refs that keep the snapshots. */
type SnapCtx = ReuseCtx & { slug?: string };

/** A stage started from its first step: the steps before it belong to an earlier round. */
export interface OpenRow { kind: 'open'; at: string; stage: string }
/** A stage passed: a later run reaching it starts fresh. */
export interface CloseRow { kind: 'close'; at: string; stage: string }
/** A finished step, with the hashes of the worktree (`tree`) and the run's docs (`docs`) right after it. */
export interface StepRow {
  kind: 'step'; at: string; stage: string; step: string;
  /** The attempt the step belongs to, for stages that loop (Implement, Review's fix loop). */
  attempt?: number;
  tree: string; docs: string;
  /** The commit that holds the worktree's files after the step (kept under refs/sdlc-steps/<slug>/<stage>/, the stage's last few only). */
  files?: string;
  /** What the next step needs to go on: a test record id, the reviewers done, an agent session, ... */
  data?: Record<string, unknown>;
}
/** A stop (SIGTERM, lost supervisor): the hashes and files as the agent left them, in the middle of `step`. */
export interface StoppedRow {
  kind: 'stopped'; at: string; stage: string; step?: string; attempt?: number;
  tree: string; docs: string; files?: string;
}
export type CheckpointRow = OpenRow | CloseRow | StepRow | StoppedRow;

/** Where a resumed stage goes on from. */
export interface ResumePoint {
  /** The stage's finished steps in this round, oldest first; the last one is where the run goes on from. */
  steps: StepRow[];
  last: StepRow;
  /** The stop that came after the last step, when there is one: the hashes were compared with it, not with `last`. */
  stopped?: StoppedRow;
  /** True when the worktree and the docs are as they were after the last step. */
  match: boolean;
  /** What changed since the last step (or the stop) when `match` is false. */
  changed: Array<'code' | 'docs'>;
}

const file = (ctx: Pick<ReuseCtx, 'root' | 'log'>) => at(ctx, `${ctx.log}/checkpoints.jsonl`);

function warn(ctx: ReuseCtx, action: string, error: unknown): void {
  keepError(ctx, action, String(error));
  ctx.out(`WARNING: could not ${action} (see ${ctx.log}/errors.log)`);
}

function files(dir: string, skip: ReadonlySet<string>, base = dir): string[] {
  let names: fs.Dirent[];
  try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  const out: string[] = [];
  for (const d of names) {
    const full = path.join(dir, d.name);
    if (skip.has(full) || d.name === '.DS_Store') continue;
    if (d.isDirectory()) out.push(...files(full, skip, base));
    else if (d.isFile()) out.push(path.relative(base, full));
  }
  return out;
}

/** The run's docs folder (spec, plan, answers, ...) without its logs and costs, which the pipeline writes: Spec and Plan write only there. */
export function docsHash(ctx: Pick<ReuseCtx, 'root' | 'docs' | 'log'>): string {
  const dir = at(ctx, ctx.docs);
  const h = crypto.createHash('sha1');
  for (const rel of files(dir, new Set([at(ctx, ctx.log), path.join(dir, 'cost')])).sort()) h.update(rel).update('\0').update(fs.readFileSync(path.join(dir, rel))).update('\0');
  return h.digest('hex');
}

function append(ctx: ReuseCtx, row: CheckpointRow): boolean {
  try {
    fs.mkdirSync(path.dirname(file(ctx)), { recursive: true });
    fs.appendFileSync(file(ctx), `${JSON.stringify(row)}\n`);
    return true;
  } catch (e) {
    warn(ctx, `write ${ctx.log}/checkpoints.jsonl`, `${(e as Error).message}\n${JSON.stringify(row)}`);
    return false;
  }
}

/** Marks a stage started from its first step. */
export const openStage = (ctx: ReuseCtx, stage: string, now = new Date()): boolean =>
  append(ctx, { kind: 'open', at: stamp(now), stage });

/** Marks a stage passed, so a later run reaching it again starts it fresh. */
export const closeStage = (ctx: ReuseCtx, stage: string, now = new Date()): boolean =>
  append(ctx, { kind: 'close', at: stamp(now), stage });

/**
 * Hashes and files as they are now; the files commit is kept under <stage>'s step refs (older copies past the stage's last
 * few go) and left out when the snapshot failed.
 */
function capture(ctx: SnapCtx, what: string, stage: string, stopped: boolean, message: string): { tree: string; docs: string; files?: string } | null {
  let tree: string;
  let docs: string;
  try { tree = worktreeFingerprint(ctx); docs = docsHash(ctx); } catch (e) {
    warn(ctx, `hash the worktree for the ${what}`, e);
    return null;
  }
  const env = ctx.env ?? process.env;
  const slug = ctx.slug || 'run';
  const sha = snapshotFiles(ctx.root, env, message);
  if (sha && keepRef(ctx.root, env, stepRef(slug, stage, sha, stopped), sha)) {
    try { pruneStage(ctx.root, env, slug, stage); } catch (e) { warn(ctx, `delete the older copies of ${stage}`, e); }
    return { tree, docs, files: sha };
  }
  warn(ctx, `keep the files of the ${what}`, sha ? 'git update-ref failed' : 'git could not snapshot the worktree');
  return { tree, docs };
}

/** Records a finished step with the hashes as they are now, and its files kept under refs/sdlc-steps/. */
export function writeCheckpoint(
  ctx: SnapCtx, step: { stage: string; step: string; attempt?: number; data?: Record<string, unknown> }, now = new Date(),
): StepRow | null {
  const c = capture(ctx, `'${step.step}' checkpoint`, step.stage, false, `sdlc step ${step.stage}/${step.step}`);
  if (!c) return null;
  const row: StepRow = { kind: 'step', at: stamp(now), stage: step.stage, step: step.step, tree: c.tree, docs: c.docs };
  if (c.files) row.files = c.files;
  if (step.attempt !== undefined) row.attempt = step.attempt;
  if (step.data) row.data = step.data;
  return append(ctx, row) ? row : null;
}

/** Records a stop in the middle of a step: the hashes and files as the agent left them. */
export function writeStopped(ctx: SnapCtx, at: { stage: string; step?: string; attempt?: number }, now = new Date()): StoppedRow | null {
  const c = capture(ctx, 'stop', at.stage, true, `sdlc stopped ${at.stage}${at.step ? `/${at.step}` : ''}`);
  if (!c) return null;
  const row: StoppedRow = { kind: 'stopped', at: stamp(now), stage: at.stage, tree: c.tree, docs: c.docs };
  if (at.step !== undefined) row.step = at.step;
  if (at.attempt !== undefined) row.attempt = at.attempt;
  if (c.files) row.files = c.files;
  return append(ctx, row) ? row : null;
}

/**
 * Puts the worktree's files back to those of <row>. What is there now is first kept under
 * refs/sdlc-killed/<slug>/<killedName>-<time> (returned as `killed`). A row without files cannot be restored.
 */
export function restoreStep(ctx: SnapCtx, row: StepRow, killedName: string): { restored: boolean; killed?: string } {
  const env = ctx.env ?? process.env;
  if (!row.files) { warn(ctx, `restore step '${row.step}'`, 'the checkpoint has no files'); return { restored: false }; }
  let killed: string | undefined;
  const sha = snapshotFiles(ctx.root, env, `sdlc files before restoring ${row.stage}/${row.step}`);
  const ref = `refs/sdlc-killed/${ctx.slug || 'run'}/${killedName}-${Date.now()}`;
  if (sha && keepRef(ctx.root, env, ref, sha)) killed = ref;
  else warn(ctx, 'keep the current files before restoring a step', 'git could not snapshot or keep the worktree');
  if (!restoreFiles(ctx.root, env, row.files)) { warn(ctx, `restore step '${row.step}'`, `git could not put ${row.files} back`); return { restored: false, ...(killed ? { killed } : {}) }; }
  return { restored: true, ...(killed ? { killed } : {}) };
}

/** Every row, oldest first; a line that does not parse is kept in errors.log and left out. */
export function readCheckpoints(ctx: ReuseCtx): CheckpointRow[] {
  let text: string;
  try { text = fs.readFileSync(file(ctx), 'utf8'); } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') warn(ctx, `read ${ctx.log}/checkpoints.jsonl`, e);
    return [];
  }
  const rows: CheckpointRow[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line) as CheckpointRow); } catch (e) { warn(ctx, `read a ${ctx.log}/checkpoints.jsonl line`, `${(e as Error).message}\n${line}`); }
  }
  return rows;
}

/**
 * Where a run resumed at <stage> goes on from: the stage's steps since it last started, when it has not passed or
 * been left for another stage since. Null when there is nothing to go on from, or SDLC_RESTART_STAGE=1 asks for the
 * stage from its first step.
 */
export function resumePoint(ctx: ReuseCtx, stage: string): ResumePoint | null {
  if (ctx.env?.SDLC_RESTART_STAGE === '1') return null;
  const rows = readCheckpoints(ctx);
  let open = -1;
  for (let i = rows.length - 1; i >= 0; i--) if (rows[i].kind === 'open' && rows[i].stage === stage) { open = i; break; }
  if (open < 0) return null;
  const after = rows.slice(open + 1);
  if (after.some(r => r.kind === 'close' && r.stage === stage) || after.some(r => r.kind === 'open')) return null;
  const steps = after.filter((r): r is StepRow => r.kind === 'step' && r.stage === stage);
  const last = steps[steps.length - 1];
  if (!last) return null;
  const tail = after[after.length - 1];
  const stopped = tail.kind === 'stopped' && tail.stage === stage ? tail : undefined;
  const base = stopped ?? last;
  let tree: string;
  let docs: string;
  try { tree = worktreeFingerprint(ctx); docs = docsHash(ctx); } catch (e) {
    warn(ctx, 'hash the worktree to resume at the last step', e);
    return { steps, last, ...(stopped ? { stopped } : {}), match: false, changed: ['code'] };
  }
  const changed: Array<'code' | 'docs'> = [];
  if (tree !== base.tree) changed.push('code');
  if (docs !== base.docs) changed.push('docs');
  return { steps, last, ...(stopped ? { stopped } : {}), match: changed.length === 0, changed };
}
