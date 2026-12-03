// When an item's copies of its files go (see src/pipeline/copies.ts): once it is discarded or its pull request is merged,
// and on demand with `delete-copies`. A failure is kept in the run registry's errors.log and said, never swallowed.
import { copiesOf, deleteCopies, slugsWithCopies } from '../pipeline/copies.js';
import { keepError } from '../pipeline/errors.js';
import { isRunning, readRecord } from './records.js';
import type { Outcome, RunContext } from './index.js';

const where = (ctx: RunContext) => ({ root: ctx.reg, log: '' });
const copies = (n: number) => `${n} kept ${n === 1 ? 'copy' : 'copies'}`;

/** Deletes <slug>'s copies; the line to show (a WARNING line when git failed, with the reason kept in errors.log). */
export function dropCopies(ctx: RunContext, slug: string): string {
  try {
    const gone = deleteCopies(ctx.root, ctx.env, slug);
    return gone.length ? `Deleted ${copies(gone.length)} of ${slug}'s files.` : '';
  } catch (e) {
    keepError(where(ctx), `delete the kept copies of ${slug}'s files`, (e as Error).message);
    return `WARNING: could not delete the kept copies of ${slug}'s files (see ${ctx.reg}/errors.log)`;
  }
}

const cleared = new Set<string>();

/** A merged item's copies go, once per process, off the request path: board and list reads call this on every load. */
export function clearMergedCopies(ctx: RunContext, slug: string): void {
  const key = `${ctx.root}\0${slug}`;
  if (cleared.has(key)) return;
  cleared.add(key);
  setImmediate(() => {
    if (isRunning(readRecord(ctx.reg, slug))) { cleared.delete(key); return; }
    const line = dropCopies(ctx, slug);
    if (line.startsWith('WARNING')) { cleared.delete(key); process.stderr.write(`${line}\n`); }
  });
}

/**
 * `delete-copies <slug>` or `delete-copies --all`: what would go without --yes (exit 6), deleted with it. A running item is
 * refused (exit 4) and left out of --all, since its next step or a resume may need them.
 */
export function deleteCopiesCommand(ctx: RunContext, slug: string | undefined, opts: { all?: boolean; yes?: boolean }): Outcome {
  let slugs: string[];
  try { slugs = slug ? [slug] : slugsWithCopies(ctx.root, ctx.env); } catch (e) { return { code: 1, out: [], err: [`ERROR: ${(e as Error).message}`] }; }
  const out: string[] = [];
  const skipped: string[] = [];
  const counts: Array<[string, number]> = [];
  for (const s of slugs) {
    if (isRunning(readRecord(ctx.reg, s))) {
      if (!opts.all) return { code: 4, out: [], err: [`${s} is running: its copies may be needed for its next step or a resume; stop it first`] };
      skipped.push(s);
      continue;
    }
    let n: number;
    try { n = copiesOf(ctx.root, ctx.env, s).length; } catch (e) { return { code: 1, out, err: [`ERROR: ${(e as Error).message}`] }; }
    if (n) counts.push([s, n]);
  }
  if (skipped.length) out.push(`Left alone (running): ${skipped.join(', ')}`);
  if (!counts.length) return { code: slug ? 1 : 0, out: [...out, `No kept copies${slug ? ` for ${slug}` : ''}.`], err: [] };
  for (const [s, n] of counts) out.push(`${s}: ${copies(n)} of its files`);
  if (!opts.yes) return { code: 6, out: [...out, 'Nothing deleted. Run again with --yes to delete them.'], err: [] };
  let failed = false;
  for (const [s] of counts) {
    const line = dropCopies(ctx, s);
    if (line) out.push(line);
    if (line.startsWith('WARNING')) failed = true;
  }
  return { code: failed ? 1 : 0, out, err: [] };
}
