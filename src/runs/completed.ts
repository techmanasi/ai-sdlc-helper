// Completed tasks: query completed tasks from the backlog and git, derive commits and diffs
// directly from git for resilience across machines where local run records do not exist.
import fs from 'node:fs';
import path from 'node:path';
import { execFileAsync, spawnSync, trace } from '../trace.js';
import { parseBrief, parseIndex, parseTitle } from '../backlog/index.js';
import { readRecord, writeRecord, type RunRecord } from './records.js';
import { cleanMainBrief } from '../pipeline/pr-link.js';
import { liveBranch, liveBriefPr, pickBase, pickBaseAsync, runWorktree, type RunContext } from './index.js';
import { keepError } from '../pipeline/errors.js';
import { readRunDoc, readRunDocAsync, saveRunDoc, type SavedRunDoc } from './run-docs.js';
import { addNotice, recentNotices, type Notice } from './notices.js';
import { fetchPrComments, findOrCreatePr, getPrFromBrief, getPrStatus, getPrStatusAsync, keepPrStatusIn, peekPrStatus, prefetchPrStatuses, PR_STATUS_FILE, prPollOptions, recordPrInBrief, type PrStatus } from '../pipeline/finalise.js';
import { runTimeline, type StageStatus } from './timeline.js';

export interface CompletedStageMark {
  stage: string;
  status: StageStatus;
}

export interface CompletedTask {
  slug: string;
  title: string;
  type: string | null;
  priority: string | null;
  branch: string;
  base: string;
  pr: string | null;
  prState?: 'OPEN' | 'MERGED' | 'CLOSED' | null;
  archived: boolean;
  date: string | null;
  /** The last check of the PR failed: gh's message (the state, if any, is from an earlier check). Absent when it did not fail. */
  prError?: string;
  /**
   * Rows first only: nothing is known of the PR yet; it is being asked for. The row is shown until the settled list
   * says whether it stays (a PR that turns out not merged takes it out). Absent in the settled list.
   */
  prPending?: true;
  /** The run's recorded stage spans (logs/attempts.jsonl), absent when there is no stage record to show. */
  stages?: CompletedStageMark[];
}

/** The Completed list as the web server answers it: the rows, and every PR whose check failed (also of tasks the list leaves out). */
export interface CompletedList {
  completed: CompletedTask[];
  /** Absent when every check answered. */
  prErrors?: { slug: string; pr: string; message: string }[];
  /** What the brief cleanups said lately (see addNotice); absent when there is none. */
  notices?: Notice[];
}

export interface CommitInfo {
  sha: string;
  message: string;
  author: string;
  date: string;
}

export interface FileChange {
  path: string;
  status: string;
  additions: number;
  deletions: number;
}

export interface CompletedTaskDetail extends CompletedTask {
  brief: string;
  commits: CommitInfo[];
  files: FileChange[];
  diffStat: string;
  prComments?: string | null;
}

const git = (cwd: string, args: string[], env: NodeJS.ProcessEnv = process.env) =>
  spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env, maxBuffer: 32 * 1024 * 1024 });

/** Checks if an index line is in the ## Archive section of index.md. */
export function isArchivedInIndex(indexText: string, slug: string): boolean {
  const lines = indexText.split(/\r?\n/);
  let inArchive = false;
  for (const line of lines) {
    if (/^##\s+Archive/i.test(line)) {
      inArchive = true;
      continue;
    }
    if (inArchive && line.includes(`\`${slug}\``)) {
      return true;
    }
  }
  return false;
}

/**
 * The PR link of a completed task: its main-checkout brief's (merged and pulled, or written by an older version), else its
 * run worktree's (the run commits the link on its branch, never in the main checkout), else its run record's (a PR created
 * from the Completed page once no checkout of the branch was left). So such a task keeps being asked for by the same link,
 * whose status is cached, and not by its branch.
 */
function briefLinkOf(ctx: RunContext, slug: string, mainText: string): string | null {
  const own = getPrFromBrief(mainText);
  if (own) return own;
  const wt = runWorktree(ctx, slug);
  if (wt) {
    try {
      const linked = getPrFromBrief(fs.readFileSync(path.join(wt, ctx.backlogDir, slug, 'brief.md'), 'utf8'));
      if (linked) return linked;
    } catch { /* no brief in the worktree: the record may still name the PR */ }
  }
  const rec = readRecord(ctx.reg, slug);
  return typeof rec?.pr === 'string' && rec.pr ? rec.pr : null;
}

/** What the Completed list needs to know of a slug before it asks GitHub: the PR key is the brief's PR, else the branch. */
function completedSlugsOf(ctx: RunContext) {
  const indexFile = path.join(ctx.root, ctx.backlogDir, 'index.md');
  const indexText = fs.existsSync(indexFile) ? fs.readFileSync(indexFile, 'utf8') : '';
  const entries = parseIndex(indexText);
  const completedSlugs = new Set<string>();
  for (const entry of entries) {
    if (entry.marker.toLowerCase() === 'x' || isArchivedInIndex(indexText, entry.slug)) completedSlugs.add(entry.slug);
  }
  let recordNames: string[] = [];
  try { recordNames = fs.readdirSync(ctx.reg); } catch { /* no local records */ }
  for (const name of recordNames) {
    if (name.endsWith('.json')) {
      const slug = name.slice(0, -5);
      const rec = readRecord(ctx.reg, slug);
      if (rec && rec.exit_code === '0') completedSlugs.add(slug);
    }
  }
  return { indexText, entries, completedSlugs };
}

/**
 * The PR key of each completed slug (the brief's PR link, else the branch), for fetching all the statuses at once,
 * and the branches whose date must come from git (no run record has one).
 */
function completedPrKeys(ctx: RunContext): { keys: { slug: string; key: string }[]; undated: string[] } {
  const { completedSlugs } = completedSlugsOf(ctx);
  const keys: { slug: string; key: string }[] = [];
  const undated: string[] = [];
  for (const slug of completedSlugs) {
    const rec = readRecord(ctx.reg, slug);
    const briefFile = path.join(ctx.root, ctx.backlogDir, slug, 'brief.md');
    const pr = briefLinkOf(ctx, slug, fs.existsSync(briefFile) ? fs.readFileSync(briefFile, 'utf8') : '');
    const branch = (rec && rec.branch) || `${ctx.branchPrefix}${slug}`;
    keys.push({ slug, key: pr || branch });
    if (!(rec && (rec.finished || rec.started))) undated.push(branch);
  }
  return { keys, undated };
}

/** What a row needs from git: the base of a task without a recorded one, and the date of a branch without a record. */
interface GitFacts { defaultBase: string; dateOf(branch: string): string | null }

/** What the list knows of a PR key: its status, and gh's message when the last check failed. */
interface PrKnown { status: PrStatus | null; error?: string; pending?: boolean }

/** Lists all completed tasks in the project (asks GitHub for each PR, one after another: for the CLI and tests). */
export function listCompletedTasks(ctx: RunContext): CompletedTask[] {
  const facts: GitFacts = {
    defaultBase: pickBase(ctx) || 'main',
    dateOf: branch => { const r = git(ctx.root, ['log', '-1', '--format=%cI', branch], ctx.env); return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null; },
  };
  return completedTasks(ctx, key => ({ status: getPrStatus(ctx.root, key, ctx.env) }), facts);
}

/** Where git looks for a name, in its order (gitrevisions(7)): after $GIT_DIR/<name>, which only pseudo-refs like HEAD use. */
const refCandidates = (name: string) => [`refs/${name}`, `refs/tags/${name}`, `refs/heads/${name}`, `refs/remotes/${name}`, `refs/remotes/${name}/HEAD`];
/** A name git could read as something other than a ref: an object id, a pseudo-ref, or revision syntax. Asked for with its own git log. */
const notJustARef = (name: string) => /^[0-9a-f]{4,64}$/i.test(name) || /^[A-Z_]*HEAD$/.test(name) || /[~^@:{}\\\s]/.test(name);

/**
 * The date `git log -1 --format=%cI <branch>` gives for each branch, from one `git for-each-ref` instead of one git log
 * each: the committer date of the commit the name resolves to (an annotated tag's commit), null when it resolves to
 * nothing. Names that are not plain refs, and every name when for-each-ref fails, get their own asynchronous git log.
 */
async function branchDates(ctx: RunContext, branches: string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  const names = [...new Set(branches)];
  if (!names.length) return out;
  const r = await execFileAsync('git', ['-C', ctx.root, 'for-each-ref', '--format=%(refname)%00%(objecttype)%00%(committerdate:iso-strict)%00%(*objecttype)%00%(*committerdate:iso-strict)'], { env: ctx.env });
  const refs = new Map<string, string | null>();
  if (r.code === 0) {
    for (const line of r.stdout.split('\n')) {
      const [ref, type, date, derefType, derefDate] = line.split('\0');
      if (!ref) continue;
      refs.set(ref, type === 'commit' ? date || null : type === 'tag' && derefType === 'commit' ? derefDate || null : null);
    }
  }
  const asked: string[] = [];
  for (const name of names) {
    if (r.code !== 0 || notJustARef(name)) { asked.push(name); continue; }
    const hit = refCandidates(name).find(c => refs.has(c));
    out.set(name, hit ? refs.get(hit) ?? null : null);
  }
  await pooled(asked, 4, async name => {
    const l = await execFileAsync('git', ['-C', ctx.root, 'log', '-1', '--format=%cI', name], { env: ctx.env });
    out.set(name, l.code === 0 && l.stdout.trim() ? l.stdout.trim() : null);
  });
  return out;
}

/** Runs <fn> over <items> with at most <limit> at a time. */
async function pooled<T>(items: T[], limit: number, fn: (item: T) => Promise<unknown>): Promise<void> {
  let next = 0;
  const worker = async () => { while (next < items.length) await fn(items[next++]); };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

const slugsByKey = (keys: { slug: string; key: string }[]): Map<string, string[]> => {
  const m = new Map<string, string[]>();
  for (const { slug, key } of keys) m.set(key, [...(m.get(key) || []), slug]);
  return m;
};

/**
 * Asks for the PR status of every key of <slugsOf> (key -> its tasks): the links in one `gh pr list`, the branches
 * (gh's pick of a PR) each, four at a time, while the list runs; cached ones from the cache. A failed check goes to its
 * tasks' errors.log. What is known lands in <known>. Calls already running (another request's, the start-up warm-up's)
 * are joined, not repeated.
 */
async function askPrStatuses(ctx: RunContext, slugsOf: Map<string, string[]>, known: Map<string, PrKnown>): Promise<void> {
  const logFailure = (key: string, message: string) => {
    for (const slug of slugsOf.get(key) || []) keepError({ root: ctx.root, log: path.join(ctx.backlogDir, slug, 'logs') }, `completed tasks: pull request status of ${key}`, message);
  };
  const unique = [...slugsOf.keys()];
  const o = prPollOptions(ctx.env);
  const read = async (key: string) => {
    const r = await getPrStatusAsync(ctx.root, key, ctx.env, { ...o, onError: message => logFailure(key, message) });
    known.set(key, { status: r.status, ...(r.failed ? { error: r.error || 'the last check of this pull request failed' } : {}) });
  };
  const isLink = (k: string) => /^https?:\/\//.test(k.trim());
  await Promise.all([
    prefetchPrStatuses(ctx.root, unique, ctx.env, logFailure).then(() => pooled(unique.filter(isLink), 4, read)),
    pooled(unique.filter(k => !isLink(k)), 4, read),
  ]);
}

/** Why a warm-up asked GitHub nothing, or what it asked. */
export type PrWarmup = { skipped: 'no-github' | 'no-gh' | 'fresh' | 'no-tasks' } | { asked: number; failed: number; errors: string[] };

/**
 * The web server's start-up warm-up of a project's Completed list: the same PR status calls the list makes
 * (askPrStatuses), so the first list after a start finds them cached (pr-status.cache). Asks nothing for a project
 * without a GitHub origin, without gh, without completed tasks, or whose statuses are all still fresh. A list request
 * made while it runs joins its calls. A failed check is kept in its task's errors.log, like the list's.
 */
export async function warmCompletedPrs(ctx: RunContext): Promise<PrWarmup> {
  keepPrStatusIn(ctx.root, path.join(ctx.reg, PR_STATUS_FILE));
  const origin = await execFileAsync('git', ['-C', ctx.root, 'config', '--get', 'remote.origin.url'], { env: ctx.env });
  if (origin.code !== 0 || !/github/i.test(origin.stdout)) return { skipped: 'no-github' };
  const { keys } = completedPrKeys(ctx);
  if (!keys.length) return { skipped: 'no-tasks' };
  const slugsOf = slugsByKey(keys);
  const o = prPollOptions(ctx.env);
  if ([...slugsOf.keys()].every(k => { const r = peekPrStatus(ctx.root, k, o); return r && !r.stale; })) return { skipped: 'fresh' };
  const gh = await execFileAsync('gh', ['--version'], { env: ctx.env, timeout: 5000 });
  // Only a gh that is not installed is skipped; any other trouble shows in the calls below, logged.
  if ((gh.error as { code?: unknown } | undefined)?.code === 'ENOENT') return { skipped: 'no-gh' };
  const known = new Map<string, PrKnown>();
  await askPrStatuses(ctx, slugsOf, known);
  const errors = [...known.values()].map(k => k.error).filter((e): e is string => Boolean(e));
  return { asked: slugsOf.size, failed: errors.length, errors: [...new Set(errors)] };
}

/** The web server's version of listCompletedTasks (the rows only; completedListAsync also gives the failed checks). */
export async function listCompletedTasksAsync(ctx: RunContext): Promise<CompletedTask[]> {
  return (await completedListAsync(ctx)).completed;
}

/**
 * The web server's Completed list, without blocking the event loop. The PR statuses come from the cache (kept in
 * pr-status.cache, so a restarted server knows them; stale-while-revalidate), the ones never read from one `gh pr list`
 * for all the links (prefetchPrStatuses), and what that leaves from asynchronous `gh pr view` calls, four at a time.
 * The git facts (default base, branch dates) are read asynchronously at the same time. A failed check is kept in the
 * task's errors.log with gh's whole message when it happens, and answered with the list (prError, prErrors).
 */
export async function completedListAsync(ctx: RunContext, opts: { rowsFirst?: boolean } = {}): Promise<CompletedList> {
  const t0 = performance.now();
  keepPrStatusIn(ctx.root, path.join(ctx.reg, PR_STATUS_FILE));
  const { keys, undated } = completedPrKeys(ctx);
  const slugsOf = slugsByKey(keys);
  const tKeys = performance.now();
  const known = new Map<string, PrKnown>();
  const prs = askPrStatuses(ctx, slugsOf, known).then(() => performance.now());
  if (opts.rowsFirst) {
    // Not waited for: the settled list that follows joins these same calls (the cache's in-flight map), never repeats them.
    prs.catch(e => {
      keepError({ root: ctx.reg, log: '' }, 'completed tasks: ask for the pull request statuses', (e as Error).stack || String(e));
      process.stderr.write(`WARNING: the Completed list could not ask for its pull request statuses (see ${path.join(ctx.reg, 'errors.log')})\n`);
    });
  }
  const facts = (async () => {
    const [base, dates] = await Promise.all([pickBaseAsync(ctx), branchDates(ctx, undated)]);
    return { facts: { defaultBase: base || 'main', dateOf: (b: string) => dates.get(b) ?? null } as GitFacts, at: performance.now() };
  })();
  // Rows first: what the cache holds now, every other PR pending; the settled list waits for GitHub.
  const prOf = opts.rowsFirst
    ? (key: string): PrKnown => {
      const r = peekPrStatus(ctx.root, key, prPollOptions(ctx.env));
      return r ? { status: r.status, ...(r.failed ? { error: r.error || 'the last check of this pull request failed' } : {}) } : { status: null, pending: true };
    }
    : (key: string): PrKnown => known.get(key) ?? { status: null };
  const [prsAt, git] = await Promise.all([opts.rowsFirst ? Promise.resolve(performance.now()) : prs, facts]);
  if (opts.rowsFirst) for (const { key } of keys) { const k = prOf(key); if (k.error) known.set(key, k); }
  const tBuild = performance.now();
  const completed = completedTasks(ctx, prOf, git.facts);
  const prErrors: NonNullable<CompletedList['prErrors']> = [];
  for (const [key, k] of known) if (k.error) for (const slug of slugsOf.get(key) || []) prErrors.push({ slug, pr: key, message: k.error });
  const r3 = (n: number) => Math.round(n * 1000) / 1000;
  trace({ action: 'completed', why: opts.rowsFirst ? 'rows' : 'list', ms: r3(performance.now() - t0), n: completed.length, phases: { keys: r3(tKeys - t0), prs: r3(prsAt - tKeys), git: r3(git.at - tKeys), build: r3(performance.now() - tBuild) } });
  const notices = recentNotices(ctx.root);
  return { completed, ...(prErrors.length ? { prErrors } : {}), ...(notices.length ? { notices } : {}) };
}

/**
 * A run with its own worktree whose pull request <mergedPr> is merged: a link an older version wrote into the main checkout's
 * brief is taken out again (see cleanMainBrief). A failure is kept in the run worktree's errors.log, or in the run registry's
 * (<git dir>/sdlc-runs/errors.log) once the worktree is gone, and said on stderr: this path has no run output.
 */
export function cleanMergedRunBrief(ctx: RunContext, slug: string, rec: Partial<RunRecord> | null, mergedPr: string): void {
  const real = (p: string): string => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  // A run in the main checkout itself has no copy there to clean.
  if (!rec?.worktree || real(rec.worktree) === real(ctx.root)) return;
  const wt = runWorktree(ctx, slug);
  const where = wt ? { root: wt, log: path.join(ctx.backlogDir, slug, 'logs') } : { root: ctx.reg, log: '' };
  // Off the request path: started once the list or board that found the merge is answered, with asynchronous git, and
  // one after another per repository (two checkouts at once would fight over git's index lock).
  const before = cleanupChains.get(ctx.root) || Promise.resolve();
  const job = before.then(() => new Promise<void>(resolve => setImmediate(resolve)))
    .then(() => cleanMainBrief({
      root: ctx.root, rel: path.join(ctx.backlogDir, slug, 'brief.md'), mergedPr, env: ctx.env,
      keepError: (w, t) => keepError(where, w, t),
      out: l => { process.stderr.write(`${l}\n`); addNotice(ctx.root, slug, l); },
    }))
    .then(() => undefined, e => {
      keepError(where, 'clean the main checkout\'s brief', (e as Error).stack || String(e));
      const line = `WARNING: could not clean the pull request link out of ${slug}'s brief (see errors.log)`;
      process.stderr.write(`${line}\n`);
      addNotice(ctx.root, slug, line, 'warning');
    })
    .finally(() => { briefCleanups.delete(job); if (cleanupChains.get(ctx.root) === job) cleanupChains.delete(ctx.root); });
  briefCleanups.add(job);
  cleanupChains.set(ctx.root, job);
}

const briefCleanups = new Set<Promise<void>>();
const cleanupChains = new Map<string, Promise<void>>();
/** Resolves once every brief cleanup started so far (and any they start) has finished: for tests and a clean exit. */
export async function settleBriefCleanups(): Promise<void> {
  while (briefCleanups.size) await Promise.all([...briefCleanups]);
}

/** Only the stages the item's own attempts log records; a missing or unreadable timeline never turns into a guessed one. */
function completedStageMarks(ctx: RunContext, slug: string): CompletedStageMark[] | undefined {
  const dir = runWorktree(ctx, slug) || ctx.root;
  const logs = path.join(dir, ctx.backlogDir, slug, 'logs');
  const file = path.join(logs, 'attempts.jsonl');
  let text: string;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    keepError({ root: logs, log: '' }, `completed tasks: read the stage timeline of ${slug}`, (e as Error).stack || String(e));
    return undefined;
  }
  const rows: unknown[] = [];
  for (const [index, line] of text.split('\n').entries()) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line) as unknown); } catch (e) {
      keepError({ root: logs, log: '' }, `completed tasks: parse ${file} line ${index + 1}`, (e as Error).stack || String(e));
    }
  }
  const stages = runTimeline(rows).stages.map(({ stage, status }) => ({ stage, status }));
  return stages.length ? stages : undefined;
}

function completedTasks(ctx: RunContext, prOf: (key: string) => PrKnown, facts: GitFacts): CompletedTask[] {
  const { indexText, entries, completedSlugs } = completedSlugsOf(ctx);
  // The title and type backlogItems would give, without its branch lookup (git), which only the open items' status needs.
  const lastEntry = new Map(entries.map(e => [e.slug, e]));

  const defaultBase = facts.defaultBase;
  const out: CompletedTask[] = [];

  for (const slug of completedSlugs) {
    const indexed = lastEntry.get(slug);
    const item = indexed ? parseTitle(indexed.rest) : null;
    const entry = entries.find(e => e.slug === slug);
    const rec = readRecord(ctx.reg, slug);
    const docsDir = path.join(ctx.root, ctx.backlogDir, slug);
    const briefFile = path.join(docsDir, 'brief.md');
    const briefText = fs.existsSync(briefFile) ? fs.readFileSync(briefFile, 'utf8') : '';
    let pr = briefLinkOf(ctx, slug, briefText);
    const briefMeta = parseBrief({ root: ctx.root, backlogDir: ctx.backlogDir }, slug);
    const branch = (rec && rec.branch) || `${ctx.branchPrefix}${slug}`;
    const base = (rec && rec.base) || defaultBase;
    const archived = isArchivedInIndex(indexText, slug);
    const stages = completedStageMarks(ctx, slug);

    // Query live PR status
    const known = prOf(pr || branch);
    const prStatus = known.status;
    if (known.pending) {
      // Rows first: shown now; the settled list decides whether it stays.
      out.push({
        slug, title: item ? item.title : slug, type: (item && item.type) || briefMeta.type, priority: briefMeta.priority,
        branch, base, pr, prState: null, archived, date: (rec && (rec.finished || rec.started)) || facts.dateOf(branch), prPending: true,
        ...(stages ? { stages } : {}),
      });
      continue;
    }
    // The PR gh found for the branch is shown; no brief is written (the main checkout is never edited by a list read).
    if (!pr && prStatus?.url) pr = prStatus.url;

    const prState = prStatus ? prStatus.state : null;
    if (prStatus?.state === 'MERGED') cleanMergedRunBrief(ctx, slug, rec, prStatus.url);
    const isMarkedDoneInIndex = entry && (entry.marker.toLowerCase() === 'x' || isArchivedInIndex(indexText, slug));

    // RULE: A task with a PR is only completed once the PR is MERGED into base.
    // If GitHub reports the PR as OPEN or CLOSED (not merged), it is not completed.
    if (pr && prStatus && prStatus.state !== 'MERGED') {
      continue;
    }
    // If a PR exists but cannot be checked (e.g. offline/mock in tests), only accept if explicitly marked in index.md
    if (pr && !prStatus && !isMarkedDoneInIndex) {
      continue;
    }

    // Derive date
    const date = (rec && (rec.finished || rec.started)) || facts.dateOf(branch);

    out.push({
      slug,
      title: item ? item.title : slug,
      type: (item && item.type) || briefMeta.type,
      priority: briefMeta.priority,
      branch,
      base,
      pr,
      prState,
      archived,
      date,
      ...(stages ? { stages } : {}),
      ...(known.error ? { prError: known.error } : {}),
    });
  }

  // Sort: most recent first
  return out.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
}

/** Resolves the git branch ref: checks local branch, then origin remote branch. */
function resolveGitRef(root: string, branch: string, env: NodeJS.ProcessEnv): string {
  if (git(root, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`], env).status === 0) {
    return branch;
  }
  if (git(root, ['rev-parse', '--verify', '-q', `refs/remotes/origin/${branch}`], env).status === 0) {
    return `origin/${branch}`;
  }
  return branch;
}

async function resolveGitRefAsync(root: string, branch: string, env: NodeJS.ProcessEnv): Promise<string> {
  const [local, remote] = await Promise.all([
    execFileAsync('git', ['-C', root, 'rev-parse', '--verify', '-q', `refs/heads/${branch}`], { env }),
    execFileAsync('git', ['-C', root, 'rev-parse', '--verify', '-q', `refs/remotes/origin/${branch}`], { env }),
  ]);
  if (local.code === 0) return branch;
  if (remote.code === 0) return `origin/${branch}`;
  return branch;
}

interface DetailInput {
  item: ReturnType<typeof parseTitle> | null;
  rec: Partial<RunRecord> | null;
  briefText: string;
  briefPr: string | null;
  briefMeta: ReturnType<typeof parseBrief>;
  branch: string;
  archived: boolean;
}

interface DetailFacts {
  base: string;
  hasOrigin: boolean;
  logStdout: string | null;
  nameStdout: string | null;
  numStdout: string | null;
  statStdout: string | null;
  prComments: string | null;
}

function readDetailInput(ctx: RunContext, slug: string): DetailInput {
  const indexFile = path.join(ctx.root, ctx.backlogDir, 'index.md');
  const indexText = fs.existsSync(indexFile) ? fs.readFileSync(indexFile, 'utf8') : '';
  const entry = parseIndex(indexText).find(e => e.slug === slug);
  const item = entry ? parseTitle(entry.rest) : null;
  const rec = readRecord(ctx.reg, slug);
  const briefFile = path.join(ctx.root, ctx.backlogDir, slug, 'brief.md');
  const briefText = fs.existsSync(briefFile) ? fs.readFileSync(briefFile, 'utf8') : '';
  const briefPr = briefLinkOf(ctx, slug, briefText);
  const briefMeta = parseBrief({ root: ctx.root, backlogDir: ctx.backlogDir }, slug);
  const branch = (rec && rec.branch) || `${ctx.branchPrefix}${slug}`;
  const archived = isArchivedInIndex(indexText, slug);
  return { item, rec, briefText, briefPr, briefMeta, branch, archived };
}

function gatherDetailFactsSync(ctx: RunContext, slug: string, branch: string, recBase: string | undefined, needOrigin: boolean): DetailFacts {
  const base = recBase || pickBase(ctx) || 'main';
  let hasOrigin = false;
  if (needOrigin) {
    try { hasOrigin = git(ctx.root, ['config', '--get', 'remote.origin.url'], ctx.env).status === 0; } catch { /* ignore */ }
  }
  const ref = resolveGitRef(ctx.root, branch, ctx.env);
  const logRes = git(ctx.root, ['log', '--format=%H%x09%an%x09%cI%x09%s', `${base}..${ref}`], ctx.env);
  const nameRes = git(ctx.root, ['diff', '--name-status', `${base}...${ref}`], ctx.env);
  const numRes = git(ctx.root, ['diff', '--numstat', `${base}...${ref}`], ctx.env);
  const statRes = git(ctx.root, ['diff', '--stat', `${base}...${ref}`], ctx.env);
  const prComments = readRunDoc(ctx, slug, 'pr-comments.md');
  return {
    base,
    hasOrigin,
    logStdout: logRes.status === 0 ? logRes.stdout : null,
    nameStdout: nameRes.status === 0 ? nameRes.stdout : null,
    numStdout: numRes.status === 0 ? numRes.stdout : null,
    statStdout: statRes.status === 0 ? statRes.stdout : null,
    prComments,
  };
}

async function gatherDetailFactsAsync(ctx: RunContext, slug: string, branch: string, recBase: string | undefined, needOrigin: boolean): Promise<DetailFacts> {
  const [base, hasOrigin, ref, prComments] = await Promise.all([
    recBase ? Promise.resolve(recBase) : pickBaseAsync(ctx).then(b => b || 'main'),
    needOrigin ? execFileAsync('git', ['-C', ctx.root, 'config', '--get', 'remote.origin.url'], { env: ctx.env }).then(r => r.code === 0) : Promise.resolve(false),
    resolveGitRefAsync(ctx.root, branch, ctx.env),
    readRunDocAsync(ctx, slug, 'pr-comments.md'),
  ]);
  const [logRes, nameRes, numRes, statRes] = await Promise.all([
    execFileAsync('git', ['-C', ctx.root, 'log', '--format=%H%x09%an%x09%cI%x09%s', `${base}..${ref}`], { env: ctx.env }),
    execFileAsync('git', ['-C', ctx.root, 'diff', '--name-status', `${base}...${ref}`], { env: ctx.env }),
    execFileAsync('git', ['-C', ctx.root, 'diff', '--numstat', `${base}...${ref}`], { env: ctx.env }),
    execFileAsync('git', ['-C', ctx.root, 'diff', '--stat', `${base}...${ref}`], { env: ctx.env }),
  ]);
  return {
    base,
    hasOrigin,
    logStdout: logRes.code === 0 ? logRes.stdout : null,
    nameStdout: nameRes.code === 0 ? nameRes.stdout : null,
    numStdout: numRes.code === 0 ? numRes.stdout : null,
    statStdout: statRes.code === 0 ? statRes.stdout : null,
    prComments,
  };
}

/** Returns full details for a completed task directly from git and brief files (asks GitHub synchronously: for the CLI and tests). */
export function getCompletedTaskDetail(ctx: RunContext, slug: string): CompletedTaskDetail {
  const input = readDetailInput(ctx, slug);
  const facts = gatherDetailFactsSync(ctx, slug, input.branch, input.rec?.base, !input.briefPr);
  return buildCompletedDetail(slug, input, facts, key => getPrStatus(ctx.root, key, ctx.env));
}

/** The web server's version of getCompletedTaskDetail: the PR status and git facts are gathered asynchronously. */
export async function getCompletedTaskDetailAsync(ctx: RunContext, slug: string): Promise<CompletedTaskDetail> {
  const input = readDetailInput(ctx, slug);
  const key = input.briefPr || input.branch;
  const [prRead, facts] = await Promise.all([
    getPrStatusAsync(ctx.root, key, ctx.env, prPollOptions(ctx.env)),
    gatherDetailFactsAsync(ctx, slug, input.branch, input.rec?.base, !input.briefPr),
  ]);
  const status = prRead.status;
  return buildCompletedDetail(slug, input, facts, k => (k === key ? status : null));
}

function buildCompletedDetail(
  slug: string,
  input: DetailInput,
  facts: DetailFacts,
  prOf: (key: string) => PrStatus | null,
): CompletedTaskDetail {
  let pr = input.briefPr;

  // If no PR in brief.md, the branch's PR (when the project has a remote) gives both the link and the state.
  let branchStatus: PrStatus | null = null;
  if (!pr && facts.hasOrigin) {
    branchStatus = prOf(input.branch);
    if (branchStatus && branchStatus.url.startsWith('http')) pr = branchStatus.url;
  }

  const commits: CommitInfo[] = [];
  const files: FileChange[] = [];
  const diffStat = facts.statStdout !== null ? facts.statStdout.trim() : '';
  let date = (input.rec && (input.rec.finished || input.rec.started)) || null;

  if (facts.logStdout && facts.logStdout.trim()) {
    for (const line of facts.logStdout.trim().split('\n')) {
      const [sha, author, cdate, ...rest] = line.split('\t');
      if (sha) commits.push({ sha, author: author || '', date: cdate || '', message: rest.join('\t') });
    }
    if (!date && commits[0]?.date) date = commits[0].date;
  }

  const numMap = new Map<string, { additions: number; deletions: number }>();
  if (facts.numStdout && facts.numStdout.trim()) {
    for (const line of facts.numStdout.trim().split('\n')) {
      const [add, del, filePath] = line.split(/\s+/);
      if (filePath) numMap.set(filePath, { additions: parseInt(add, 10) || 0, deletions: parseInt(del, 10) || 0 });
    }
  }

  if (facts.nameStdout && facts.nameStdout.trim()) {
    for (const line of facts.nameStdout.trim().split('\n')) {
      const [status, ...pParts] = line.split(/\s+/);
      const filePath = pParts.join(' ');
      if (filePath) {
        const stats = numMap.get(filePath) || { additions: 0, deletions: 0 };
        files.push({ path: filePath, status: status || 'M', additions: stats.additions, deletions: stats.deletions });
      }
    }
  }

  const prStatus = branchStatus && pr === branchStatus.url ? branchStatus : prOf(pr || input.branch);

  return {
    slug,
    title: input.item ? input.item.title : slug,
    type: (input.item && input.item.type) || input.briefMeta.type,
    priority: input.briefMeta.priority,
    branch: input.branch,
    base: facts.base,
    pr: pr || prStatus?.url || null,
    prState: prStatus ? prStatus.state : null,
    archived: input.archived,
    date,
    brief: input.briefText,
    commits,
    files,
    diffStat,
    prComments: facts.prComments,
  };
}

/**
 * Fetches discussion comments and inline diff comments from GitHub and saves them to pr-comments.md on the run's branch
 * (saveRunDoc: in the run's worktree, committed and pushed when the run is not running; never in the main checkout).
 */
export function syncPrComments(
  ctx: RunContext,
  slug: string,
): { ok: boolean; pr?: string | null; markdown: string; count: number; saved?: SavedRunDoc['where']; note?: string; err?: string[] } {
  const briefFile = path.join(ctx.root, ctx.backlogDir, slug, 'brief.md');
  const briefText = fs.existsSync(briefFile) ? fs.readFileSync(briefFile, 'utf8') : '';
  // A run that moved to a new branch: its worktree's brief holds the new link, and its branch is the one it is on now.
  const pr = liveBriefPr(ctx, slug, getPrFromBrief) || getPrFromBrief(briefText);
  const branch = liveBranch(ctx, slug);

  const target = pr || branch;
  const res = fetchPrComments(ctx.root, target, ctx.env);
  if (!res.ok) {
    return { ok: false, markdown: '', count: 0, err: res.err };
  }

  const saved = saveRunDoc(ctx, slug, { file: 'pr-comments.md', text: res.markdown, message: `chore(${slug}): sync PR comments`, what: 'the PR comments', prState: res.state });
  return {
    ok: true, pr: res.pr, markdown: res.markdown, count: res.comments.length, saved: saved.where,
    ...(saved.note ? { note: saved.note } : {}), ...(saved.err.length ? { err: saved.err } : {}),
  };
}

/** Creates a PR for a completed task that does not have one yet. */
export function createPrForCompleted(
  ctx: RunContext,
  slug: string,
): { ok: boolean; pr: string | null; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  const rec = readRecord(ctx.reg, slug);
  const branch = (rec && rec.branch) || `${ctx.branchPrefix}${slug}`;
  const base = (rec && rec.base) || pickBase(ctx) || 'main';
  const docsDir = path.join(ctx.root, ctx.backlogDir, slug);
  const briefFile = path.join(docsDir, 'brief.md');
  const briefText = fs.existsSync(briefFile) ? fs.readFileSync(briefFile, 'utf8') : '';

  // Push branch to origin
  out.push(`Pushing branch ${branch} to origin...`);
  const pushRes = git(ctx.root, ['push', '-u', 'origin', branch], ctx.env);
  const logOf = { root: ctx.root, log: path.join(ctx.backlogDir, slug, 'logs') };
  if (pushRes.status !== 0) {
    err.push(`Push warning: ${pushRes.stderr.trim()}`);
    keepError(logOf, `completed tasks: push ${branch} before creating the pull request`, pushRes.stderr);
  } else {
    out.push(`Pushed ${branch} to origin.`);
  }

  // Create PR
  const title = `feat(${slug}): implement task`;
  const body = `Completed SDLC implementation for \`${slug}\`.\n\n${briefText.slice(0, 500)}`;
  const opened = findOrCreatePr(ctx.root, branch, title, body, base);
  const prUrl = opened.url;

  if (!prUrl) {
    const why = opened.error || 'gh gave no reason';
    err.push(`Failed to create PR with gh CLI: ${why}`);
    keepError(logOf, 'completed tasks: create the pull request', why);
    return { ok: false, pr: null, out, err };
  }

  out.push(`PR created: ${prUrl}`);

  // Record the PR in brief.md on the PR branch only: in the run's worktree, where that branch is checked out (the main
  // checkout is touched only when it is the one on the branch), never as a stray edit in the main checkout.
  const briefRel = path.join(ctx.backlogDir, slug, 'brief.md');
  const wt = runWorktree(ctx, slug);
  // The link is committed to the PR branch and pushed at once, so no checkout is left with an uncommitted brief.
  let committed = false;
  for (const dir of [ctx.root, wt]) {
    if (!dir || git(dir, ['rev-parse', '--abbrev-ref', 'HEAD'], ctx.env).stdout.trim() !== branch) continue;
    const file = path.join(dir, briefRel);
    if (!fs.existsSync(file)) continue;
    fs.writeFileSync(file, recordPrInBrief(fs.readFileSync(file, 'utf8'), prUrl));
    git(dir, ['add', '--', briefRel], ctx.env);
    const c = git(dir, ['commit', '-q', '-m', `chore(${slug}): link pull request`, '--', briefRel], ctx.env);
    if (c.status !== 0) {
      err.push(`Could not commit the PR link: ${c.stderr.trim()}`);
      keepError(logOf, 'completed tasks: commit the pull request link', `${dir}: ${c.stderr || c.stdout || '(no output)'}`);
      continue;
    }
    committed = true;
    const push = git(dir, ['push', 'origin', branch], ctx.env);
    if (push.status !== 0) {
      err.push(`Push warning (PR link): ${push.stderr.trim()}`);
      keepError(logOf, 'completed tasks: push the pull request link', `${dir}: ${push.stderr || '(no output)'}`);
    } else out.push('Committed the PR link in brief.md and pushed it to the branch.');
    break;
  }
  // No checkout of the branch is left: nothing is written in any brief, and the run's record keeps the link.
  if (!committed) {
    if (rec) {
      try { writeRecord(ctx.reg, { ...(rec as RunRecord), slug, pr: prUrl }); out.push('The PR link was kept in the run record: no checkout has the PR branch.'); } catch (e) {
        err.push(`Could not keep the PR link in the run record: ${(e as Error).message}`);
        keepError(logOf, 'completed tasks: keep the pull request link in the run record', (e as Error).message);
      }
    } else out.push('The PR link was not committed: no checkout has the PR branch.');
  }

  return { ok: true, pr: prUrl, out, err };
}
