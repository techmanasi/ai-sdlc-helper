// Step checkpoints: each stage records the steps it finished, with the worktree and docs hashes after each one, in
// <log>/checkpoints.jsonl. A run resumed at the stage it stopped in starts after the last finished step when nothing
// has changed since; when the code or the docs changed, the stage starts again from its first step.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { at, stamp } from './context.js';
import { keepError } from './errors.js';
import { worktreeFingerprint, type ReuseCtx } from './tests-reuse.js';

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
  /** What the next step needs to go on: a test record id, the reviewers done, an agent session, ... */
  data?: Record<string, unknown>;
}
export type CheckpointRow = OpenRow | CloseRow | StepRow;

/** Where a resumed stage goes on from. */
export interface ResumePoint {
  /** The stage's finished steps in this round, oldest first; the last one is where the run goes on from. */
  steps: StepRow[];
  last: StepRow;
  /** True when the worktree and the docs are as they were after the last step. */
  match: boolean;
  /** What changed since the last step when `match` is false. */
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

/** Records a finished step with the hashes as they are now. */
export function writeCheckpoint(
  ctx: ReuseCtx, step: { stage: string; step: string; attempt?: number; data?: Record<string, unknown> }, now = new Date(),
): StepRow | null {
  let tree: string;
  let docs: string;
  try { tree = worktreeFingerprint(ctx); docs = docsHash(ctx); } catch (e) {
    warn(ctx, `hash the worktree for the '${step.step}' checkpoint`, e);
    return null;
  }
  const row: StepRow = { kind: 'step', at: stamp(now), stage: step.stage, step: step.step, tree, docs };
  if (step.attempt !== undefined) row.attempt = step.attempt;
  if (step.data) row.data = step.data;
  return append(ctx, row) ? row : null;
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
  let tree: string;
  let docs: string;
  try { tree = worktreeFingerprint(ctx); docs = docsHash(ctx); } catch (e) {
    warn(ctx, 'hash the worktree to resume at the last step', e);
    return { steps, last, match: false, changed: ['code'] };
  }
  const changed: Array<'code' | 'docs'> = [];
  if (tree !== last.tree) changed.push('code');
  if (docs !== last.docs) changed.push('docs');
  return { steps, last, match: changed.length === 0, changed };
}
