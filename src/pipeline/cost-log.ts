// Writes the task's cost log (<docs>/cost/cost.md and cost.json) just before a stage commits, so each commit the pipeline
// makes on the run's branch carries the figures up to that point and the PR keeps them. The log is never committed on its
// own: a commit or push of its own would start CI again for nothing.

import fs from 'node:fs';
import path from 'node:path';
import { loadOpencodePrices, pricesNow } from '../models/prices.js';
import { costLog, costMarkdown } from '../runs/cost-log.js';
import { at, stamp, type Ctx } from './context.js';
import { keepError } from './errors.js';
import { firstLine } from './finalise.js';
import { Git } from './git.js';

/** The cost log's folder, from the checkout's top. */
export const costDir = (ctx: Pick<Ctx, 'docs'>): string => `${ctx.docs.replace(/\/+$/, '')}/cost`;
/** True for a path (from the checkout's top) inside the cost log's folder. */
export const isCostFile = (ctx: Pick<Ctx, 'docs'>, file: string): boolean => file.trim().startsWith(`${costDir(ctx)}/`);

let pricesTried = false;

function readAttemptRows(ctx: Pick<Ctx, 'root' | 'log'>): unknown[] | null {
  let text = '';
  try { text = fs.readFileSync(at(ctx, `${ctx.log}/attempts.jsonl`), 'utf8'); } catch { return null; }
  const rows: unknown[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line)); } catch { /* a broken line is reported where the file is read for the run page */ }
  }
  return rows;
}

/**
 * Writes the cost log from <log>/attempts.jsonl and returns its two paths (from the checkout's top) for the caller to
 * commit; empty when it could not be written, which is said in a WARNING line and kept in errors.log. Never throws.
 */
export async function writeCostLog(ctx: Ctx): Promise<string[]> {
  if (!pricesTried) {
    pricesTried = true;
    try { await loadOpencodePrices(ctx.env); } catch (e) {
      keepError(ctx, 'cost log: model prices', (e as Error).message);
      ctx.err(`WARNING: could not read model prices from OpenCode; the cost log shows tokens only for agents that report no cost (see ${ctx.log}/errors.log)`);
    }
  }
  try {
    const rows = readAttemptRows(ctx);
    if (!rows) return [];
    const log = costLog(rows, { slug: ctx.slug, prices: pricesNow(), now: stamp() });
    const dir = costDir(ctx);
    fs.mkdirSync(at(ctx, dir), { recursive: true });
    fs.writeFileSync(at(ctx, `${dir}/cost.md`), costMarkdown(log));
    fs.writeFileSync(at(ctx, `${dir}/cost.json`), `${JSON.stringify(log, null, 2)}\n`);
    return [`${dir}/cost.md`, `${dir}/cost.json`];
  } catch (e) {
    keepError(ctx, 'cost log', (e as Error).message);
    ctx.err(`WARNING: could not write the cost log in ${costDir(ctx)} (see ${ctx.log}/errors.log)`);
    return [];
  }
}

/**
 * Commits the cost log on its own (`chore(<slug>): cost log`), for Resolve conflicts before its push and at the end of a
 * run when recorded agent rounds were not committed yet. A failure is said in a WARNING line and kept in errors.log; never throws.
 */
export async function commitCostLog(ctx: Ctx): Promise<boolean> {
  const files = await writeCostLog(ctx);
  if (!files.length) return false;
  try {
    ctx.git.run('add', '--', ...files);
    if (!ctx.git.lines('diff', '--cached', '--name-only', '--', ...files).some(f => f.trim())) return false;
    ctx.git.run('commit', '-q', '-m', `chore(${ctx.slug}): cost log`, '--', ...files);
    return true;
  } catch (e) {
    keepError(ctx, 'cost log: commit', (e as Error).message);
    ctx.err(`WARNING: could not commit the cost log in ${costDir(ctx)} (see ${ctx.log}/errors.log)`);
    return false;
  }
}

function committedAgentRounds(ctx: Pick<Ctx, 'git' | 'docs'>): number {
  const raw = ctx.git.tryRun('show', `HEAD:${costDir(ctx)}/cost.json`);
  if (raw === null) return 0;
  try {
    const parsed = JSON.parse(raw) as { usage?: { rounds?: unknown } };
    return typeof parsed?.usage?.rounds === 'number' ? parsed.usage.rounds : 0;
  } catch { return 0; }
}

function gitBusy(git: Git): boolean {
  const rebasing = ['rebase-merge', 'rebase-apply'].some(n => {
    const p = (git.tryRun('rev-parse', '--git-path', n) || '').trim();
    return !!p && fs.existsSync(path.isAbsolute(p) ? p : path.join(git.root, p));
  });
  return rebasing
    || git.tryRun('rev-parse', '--verify', '-q', 'MERGE_HEAD') !== null
    || git.tryRun('rev-parse', '--verify', '-q', 'CHERRY_PICK_HEAD') !== null
    || Boolean((git.tryRun('ls-files', '--unmerged') || '').trim());
}

/**
 * At the end of a run that passed Red tests, ensures the committed cost log holds every recorded agent round, committing
 * only the cost files on the run's branch, and pushes that commit when it is the only one origin lacks. Failures are
 * shown and kept, never fatal.
 */
export async function commitFinalCostLog(ctx: Ctx): Promise<void> {
  const rows = readAttemptRows(ctx);
  if (!rows) return;
  const recorded = costLog(rows, { slug: ctx.slug }).usage.rounds;
  if (!recorded || committedAgentRounds(ctx) >= recorded) return;

  const headBranch = (ctx.git.tryRun('symbolic-ref', '--short', '-q', 'HEAD') || '').trim();
  const busy = gitBusy(ctx.git);
  if (headBranch !== ctx.branch || busy) {
    const why = busy
      ? 'git has a rebase, merge or cherry-pick in progress'
      : `checked out at '${headBranch || 'detached HEAD'}', expected '${ctx.branch}'`;
    keepError(ctx, 'cost log: commit', why);
    ctx.err(`WARNING: could not commit the cost log in ${costDir(ctx)}: ${why} (see ${ctx.log}/errors.log)`);
    return;
  }

  // Pushed only when origin already has everything before it: a run may have kept commits local on purpose (a failed lint,
  // unreviewed work), and this push must not publish them.
  const onOrigin = (ctx.git.tryRun('rev-parse', '--verify', '-q', `refs/remotes/origin/${ctx.branch}`) || '').trim() === ctx.git.head();
  const saved = await commitCostLog(ctx);
  if (!saved || ctx.offline || ctx.git.tryRun('remote', 'get-url', 'origin') === null) return;
  if (!onOrigin) {
    ctx.out(`   the cost log is committed on ${ctx.branch}, not pushed: the branch holds commits origin does not have; it goes with the next push`);
    return;
  }
  try {
    new Git(ctx.git.root, { ...ctx.git.env, GIT_TERMINAL_PROMPT: '0' }).runTimeout(120_000, 'push', '-q', '-u', 'origin', ctx.branch);
  } catch (e) {
    const message = (e as Error).message;
    keepError(ctx, 'cost log: push', message);
    ctx.err(`WARNING: could not push the cost log on ${ctx.branch}: ${firstLine(message)} (see ${ctx.log}/errors.log)`);
  }
}

/** Forget that prices were loaded (tests). */
export function resetCostLogPrices(): void { pricesTried = false; }
