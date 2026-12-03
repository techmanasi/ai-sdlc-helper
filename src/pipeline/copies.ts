// The copies of a run's files that git keeps under refs: each step's (refs/sdlc-steps/<slug>/<stage>/<time>), the files a
// restore replaced (refs/sdlc-killed/<slug>/...) and where the run started (refs/sdlc-checkpoints/<slug>, <slug>-undone).
// A stage keeps its last KEEP_PER_STAGE step copies; every copy of an item goes once it is merged or discarded, or on demand.
import { spawnSync } from 'node:child_process';

/** How many step copies a stage keeps: a resume needs only the last one; the rest are there to look back. */
export const KEEP_PER_STAGE = 3;

const git = (root: string, env: NodeJS.ProcessEnv, args: string[], input?: string) =>
  spawnSync('git', ['-C', root, ...args], { env, encoding: 'utf8', ...(input === undefined ? {} : { input }) });

/** The refs under <patterns> (a pattern matches whole path parts: refs/sdlc-steps/a never matches refs/sdlc-steps/a-b). */
function refsUnder(root: string, env: NodeJS.ProcessEnv, patterns: string[]): string[] {
  const r = git(root, env, ['for-each-ref', '--format=%(refname)', ...patterns]);
  if (r.status !== 0) throw new Error(`git for-each-ref failed: ${(r.stderr || '').trim()}`);
  return r.stdout.split('\n').filter(Boolean);
}

/** Deletes <refs> in one transaction; throws with git's reason when it fails. */
function deleteRefs(root: string, env: NodeJS.ProcessEnv, refs: string[]): void {
  if (!refs.length) return;
  const r = git(root, env, ['update-ref', '--stdin'], refs.map(ref => `delete ${ref}\n`).join(''));
  if (r.status !== 0) throw new Error(`git update-ref --stdin failed: ${(r.stderr || '').trim()}`);
}

const timeOf = (ref: string): number => Number(/\/(?:stopped-)?(\d+)-[0-9a-f]+$/.exec(ref)?.[1] ?? 0);

let last = 0;
/** A time in ms that only goes up in this process, so copies made in one millisecond still sort in the order they were made. */
const tick = (): number => (last = Math.max(Date.now(), last + 1));

/** The ref the step copy <sha> (or a stop's, `stopped`) of <stage> is kept under. */
export const stepRef = (slug: string, stage: string, sha: string, stopped = false, now = tick()): string =>
  `refs/sdlc-steps/${slug}/${stage}/${stopped ? 'stopped-' : ''}${now}-${sha.slice(0, 12)}`;

/** Drops <stage>'s step copies older than its last <keep>. Returns the refs deleted; throws when git fails. */
export function pruneStage(root: string, env: NodeJS.ProcessEnv, slug: string, stage: string, keep = KEEP_PER_STAGE): string[] {
  const refs = refsUnder(root, env, [`refs/sdlc-steps/${slug}/${stage}/`]).sort((a, b) => timeOf(a) - timeOf(b));
  const old = refs.slice(0, Math.max(0, refs.length - keep));
  deleteRefs(root, env, old);
  return old;
}

/** Every copy of <slug>: step copies, replaced files, and where the run started. */
export const copiesOf = (root: string, env: NodeJS.ProcessEnv, slug: string): string[] => refsUnder(root, env, [
  `refs/sdlc-steps/${slug}/`, `refs/sdlc-killed/${slug}/`, `refs/sdlc-checkpoints/${slug}`, `refs/sdlc-checkpoints/${slug}-undone`,
]).filter(ref => !ref.startsWith('refs/sdlc-checkpoints/') || ref === `refs/sdlc-checkpoints/${slug}` || ref === `refs/sdlc-checkpoints/${slug}-undone`);

/** Deletes every copy of <slug>. Returns the refs deleted; throws when git fails (nothing is deleted then). */
export function deleteCopies(root: string, env: NodeJS.ProcessEnv, slug: string): string[] {
  const refs = copiesOf(root, env, slug);
  deleteRefs(root, env, refs);
  return refs;
}

/** The slugs that have copies, sorted. */
export function slugsWithCopies(root: string, env: NodeJS.ProcessEnv): string[] {
  const slugs = new Set<string>();
  for (const ref of refsUnder(root, env, ['refs/sdlc-steps/', 'refs/sdlc-killed/'])) slugs.add(ref.split('/')[2]);
  for (const ref of refsUnder(root, env, ['refs/sdlc-checkpoints/'])) slugs.add(ref.split('/')[2].replace(/-undone$/, ''));
  return [...slugs].sort();
}
