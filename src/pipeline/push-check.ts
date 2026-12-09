// The push check: after Plan (and when a later push is refused), whether the run's branch can be pushed, why not, and
// what is done about it: nothing, a mechanical fix (a fast-forward, a push with a lease, a rebase onto origin's branch),
// Resolve conflicts when the branch conflicts with the base, or a new branch from the base with the run's own commits.
// Never a bare force push; the old branch and its pull request are never deleted.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from '../trace.js';
import { at, Exit, stop, type Ctx, type From } from './context.js';
import { Git } from './git.js';
import { keepError } from './errors.js';
import { forgetPrStatus, getPrFromBrief, getPrStatus } from './finalise.js';
import { gitReason, gitSaid, isRejectedPush } from './ci.js';
import { appendRound } from './observe.js';
import { moveSkipped, nextRunBranchOrStop, openMovedPr, recordMove, type MoveReason } from './branch-move.js';
import { abortAll, leasePush, resolveConflictsStage, resolveRebaseStops, resolverFor, trialMerge, type FileResolution } from './resolve-conflicts.js';
import { resumeCommand } from './hints.js';
import { lintPass } from './gates.js';
import { runAgent } from './agent.js';
import { redPattern, repairPattern } from './stages.js';

/** SDLC_PUSH_CHECK=0 (or no, off) skips the whole check: the run keeps its branch and pushes as before. */
export const pushCheckSkipped = (env: NodeJS.ProcessEnv): boolean => ['0', 'no', 'off'].includes(String(env.SDLC_PUSH_CHECK ?? '').trim().toLowerCase());

export type PushFindingKind = 'ok' | 'unreachable' | 'new-branch' | 'fast-forward' | 'same-commits' | 'diverged' | 'unknown';

/** What diagnosePush found. L is HEAD, R origin's branch (null when it has none), B the base (origin's, else the local one). */
export interface PushFinding {
  kind: PushFindingKind;
  /** A code for the attempts log: no-origin, pushable, fetch-failed, push-unreachable, branch-refused, pr-closed, pr-merged, earlier-run, behind, same-commits, diverged, dry-run-failed. */
  reason: string;
  /** The finding in words, for the output. */
  text: string;
  local: string;
  remote: string | null;
  base: string | null;
  pr?: string;
}

/**
 * What a failed push says, in one word: origin refuses this branch in particular (a hook, a protected branch);
 * origin has commits the run lacks; origin cannot be reached or does not accept this user (a new branch would fail the
 * same way); or something else.
 */
export function pushFailureKind(message: string): 'unreachable' | 'branch-refused' | 'rejected' | 'unknown' {
  // Only git's own words: the command line before them names the branch, which may hold "403" or "timed-out".
  const said = gitSaid(message);
  // A ref that moved under the push (another push won the race) is origin being ahead, not a refusal of the branch.
  if (/cannot lock ref/i.test(said)) return 'rejected';
  if (/remote rejected|pre-receive hook declined|protected branch|\bGH006\b|\bGH013\b/i.test(said)) return 'branch-refused';
  if (isRejectedPush(said)) return 'rejected';
  if (/could not resolve host|unable to access|connection (refused|timed out|reset)|timed out|ETIMEDOUT|authentication failed|permission denied|could not read username|terminal prompts disabled|returned error:\s*(401|403)\b|\bHTTP\/?[\d.]*\s+(401|403)\b|repository not found|does not appear to be a git repository|could not read from remote repository/i.test(said)) return 'unreachable';
  return 'unknown';
}

export const short = (sha: string | null): string => (sha || '').slice(0, 7);
export const shaOf = (git: Git, ref: string): string | null => (git.tryRun('rev-parse', '--verify', '-q', `${ref}^{commit}`) || '').trim() || null;
export const isAncestor = (git: Git, a: string, b: string): boolean => git.tryRun('merge-base', '--is-ancestor', a, b) !== null;

/** Git for talking to origin: never asks for a password (a prompt would hang the run). */
export const netGit = (ctx: Ctx): Git => new Git(ctx.git.root, { ...ctx.git.env, GIT_TERMINAL_PROMPT: '0' });

/** Fetches one branch of origin into refs/remotes/origin/<name>, also in a single-branch clone: ok, absent, or git's message. */
export function fetchBranch(ctx: Ctx, name: string): 'ok' | 'absent' | { error: string } {
  try {
    netGit(ctx).runTimeout(30_000, 'fetch', '-q', 'origin', `+refs/heads/${name}:refs/remotes/origin/${name}`);
    return 'ok';
  } catch (e) {
    const message = (e as Error).message;
    return /couldn't find remote ref/i.test(message) ? 'absent' : { error: message };
  }
}

/** The pull request of the branch (the brief's link first) when it is closed or merged; null when open, none, or gh is missing. */
export function endedPr(ctx: Ctx, quiet = false): { state: 'CLOSED' | 'MERGED'; url: string } | null {
  let gh: ReturnType<typeof spawnSync> | null = null;
  try { gh = spawnSync('gh', ['--version'], { cwd: ctx.root, encoding: 'utf8', env: ctx.env, timeout: 30_000 }); } catch { gh = null; }
  if (!gh || gh.status !== 0) {
    if (!quiet) ctx.out("Push check: gh is not available, so the pull request's state was not checked");
    return null;
  }
  let briefPr: string | null = null;
  try { briefPr = getPrFromBrief(fs.readFileSync(at(ctx, `${ctx.docs}/brief.md`), 'utf8')); } catch { /* no brief */ }
  forgetPrStatus(ctx.root, briefPr, ctx.branch);
  const pr = getPrStatus(ctx.root, briefPr || ctx.branch, ctx.env);
  return pr && (pr.state === 'CLOSED' || pr.state === 'MERGED') ? { state: pr.state, url: pr.url } : null;
}

/** The run's own commits: those of L since it left the base (none without a base). */
export function ownCommits(git: Git, local: string, base: string | null): string[] {
  if (!base) return [];
  const mb = (git.tryRun('merge-base', local, base) || '').trim();
  return mb ? git.lines('rev-list', '--reverse', `${mb}..${local}`) : [];
}

/**
 * Why the run's branch can or cannot be pushed, and which fix applies. Changes nothing but the remote-tracking refs (a
 * fetch). <fresh>: the run started at Spec or Plan, so a branch whose work is all on origin holds an earlier run's work.
 */
export function diagnosePush(ctx: Ctx, opts: { fresh: boolean; retried?: boolean }): PushFinding {
  const git = ctx.git;
  const branch = ctx.branch;
  const local = git.head();
  const baseName = ctx.config.git.base || 'main';
  const found = (kind: PushFindingKind, reason: string, text: string, extra: Partial<PushFinding> = {}): PushFinding =>
    ({ kind, reason, text, local, remote: null, base: null, ...extra });
  if (git.tryRun('remote', 'get-url', 'origin') === null) return found('ok', 'no-origin', 'there is no origin remote: nothing to push to');

  const fetched = fetchBranch(ctx, branch);
  if (typeof fetched === 'object') {
    keepError(ctx, 'push check: fetch', fetched.error);
    return found('unreachable', 'fetch-failed', `could not ask origin about ${branch} (${gitReason(fetched.error)}; see ${ctx.log}/errors.log)`);
  }
  const remote = fetched === 'ok' ? shaOf(git, `refs/remotes/origin/${branch}`) : null;
  const baseFetch = fetchBranch(ctx, baseName);
  const base = (baseFetch === 'ok' ? shaOf(git, `refs/remotes/origin/${baseName}`) : null) || shaOf(git, `refs/heads/${baseName}`);
  const ctxOf = { remote, base };

  const pr = endedPr(ctx);
  if (pr) {
    const reason = pr.state === 'CLOSED' ? 'pr-closed' : 'pr-merged';
    return found('new-branch', reason, `the pull request of ${branch} is ${pr.state === 'CLOSED' ? 'closed' : 'merged'} (${pr.url})`, { ...ctxOf, pr: pr.url });
  }

  const diverged = (): PushFinding => {
    // git cherry omits merges, including changes made while resolving their conflicts: a merge on origin is not
    // "the same commits", and a lease push would replace it and lose its resolution.
    const merge = (git.tryRun('rev-list', '--merges', '-1', `${local}..${remote}`) || '').trim();
    const cherry = (git.tryRun('cherry', local, remote as string) || '').split('\n').map(l => l.trim()).filter(Boolean);
    if (!merge && cherry.length && cherry.every(l => l.startsWith('-'))) {
      return found('same-commits', 'same-commits', 'origin holds the same commits from before a rebase', ctxOf);
    }
    return found('diverged', 'diverged', `${branch} and origin's branch have diverged`, ctxOf);
  };

  if (!remote || isAncestor(git, remote, local)) {
    // Tried twice: one failed trial push is not enough to leave a branch.
    let message = '';
    for (let i = 0; i < 2; i++) {
      try {
        netGit(ctx).runTimeout(60_000, 'push', '--dry-run', '-q', 'origin', `HEAD:refs/heads/${branch}`);
        return found('ok', 'pushable', `${branch} can be pushed`, ctxOf);
      } catch (e) { message = (e as Error).message; }
    }
    keepError(ctx, 'push check: dry run', message);
    const why = `${gitReason(message)}; see ${ctx.log}/errors.log`;
    switch (pushFailureKind(message)) {
      // Origin's branch moved after the fetch (another push won the race): asked once more, with what origin holds now.
      case 'rejected':
        if (!opts.retried) return diagnosePush(ctx, { ...opts, retried: true });
        if (remote) return diverged();
        break;
      // A new branch would fail the same way: the run keeps its branch.
      case 'unreachable': return found('unreachable', 'push-unreachable', `origin cannot be reached or does not accept this user for a push of ${branch} (${why})`, ctxOf);
      case 'branch-refused': return found('new-branch', 'branch-refused', `origin refuses pushes to ${branch} (${why})`, ctxOf);
      default: break;
    }
    return found('unknown', 'dry-run-failed', `a trial push of ${branch} failed (${why})`, ctxOf);
  }
  if (isAncestor(git, local, remote)) {
    if (opts.fresh && ownCommits(git, local, base).length === 0) {
      return found('new-branch', 'earlier-run', `origin's ${branch} holds an earlier run's work (${short(remote)}) and this run has no commits of its own`, ctxOf);
    }
    return found('fast-forward', 'behind', `${branch} is behind origin's branch`, ctxOf);
  }
  return diverged();
}

export const inRebase = (git: Git): boolean => ['rebase-merge', 'rebase-apply'].some(n => {
  const p = (git.tryRun('rev-parse', '--git-path', n) || '').trim();
  return !!p && fs.existsSync(path.isAbsolute(p) ? p : path.join(git.root, p));
});

/** Tracked files with uncommitted changes (a rebase refuses to start with them). */
export const trackedChanges = (git: Git): string[] => (git.tryRun('status', '--porcelain', '--untracked-files=no') || '').split('\n').filter(Boolean);

/** The branch before a rewrite, as Resolve conflicts keeps it: refs/sdlc-backup/<branch>/local (and remote). */
export function backup(git: Git, branch: string, local: string, remote: string | null): void {
  git.run('update-ref', `refs/sdlc-backup/${branch}/local`, local);
  if (remote) git.run('update-ref', `refs/sdlc-backup/${branch}/remote`, remote);
}

/** After a fix rewrote the run's commits, the locked tests are found again by their messages and the lock moves to HEAD. */
export function relock(ctx: Ctx): void {
  if (!ctx.lockSha && !ctx.redSha) return;
  ctx.origRedSha = (ctx.git.findCommits ? ctx.git.findCommits([redPattern(ctx.slug)])[0] : '') || ctx.git.findCommit([redPattern(ctx.slug)]);
  ctx.redSha = ctx.git.findCommit([redPattern(ctx.slug), repairPattern(ctx.slug)]) || ctx.origRedSha;
  ctx.lockSha = ctx.git.head();
}

/**
 * Makes <to> from origin's base (<upstream>, fetched just now) with the run's own commits: <to> starts where the run is and is
 * rebased onto <upstream>, each conflicting commit resolved as Resolve conflicts resolves it (documentation keeps both sides, code
 * goes to the resolver agent and a doubt to the reviewer panel). Uncommitted changes to tracked files are stashed for the rebase
 * and put back; untracked files stay. When that cannot be done safely the run stops: nothing is pushed, <to> is removed (it was
 * made here and never pushed), the old branch is checked out again as it was, and refs/sdlc-backup/<branch>/local names it.
 */
export async function branchFromOriginBase(ctx: Ctx, to: string, upstream: string, resume: From): Promise<{ resolved: FileResolution[] }> {
  const git = ctx.git;
  const from = ctx.branch;
  const local = git.head();
  const baseName = ctx.config.git.base || 'main';
  git.run('update-ref', `refs/sdlc-backup/${from}/local`, local);
  git.run('checkout', '-q', '-b', to);
  const oldBase = (git.tryRun('merge-base', local, upstream) || '').trim();
  const resolved: FileResolution[] = [];
  const keep = (where: string, text: string): void => keepError(ctx, where, text);
  let reason = '';
  let detail = '';
  // The autostash git leaves behind when putting the uncommitted changes back conflicts (the rebase still exits 0).
  let leftStash = '';
  let resolverRan = false;
  // Without a common commit, the run's own commits cannot be told from the rest: the run stops rather than leave them out.
  if (!oldBase) {
    reason = `${from} shares no commit with origin/${baseName}, so this run's own commits cannot be told apart`;
    detail = `${reason}\ngit merge-base ${local} ${upstream} found nothing`;
  } else try {
    const before = stashes(git);
    let started = '';
    try { git.run('rebase', '--autostash', '-q', upstream); } catch (e) { started = (e as Error).message; }
    const r = await resolveRebaseStops({ git, upstream, oldBase, docDirs: [ctx.config.backlogDir], resolveCode: resolverFor(ctx), resolved, out: l => ctx.out(l) });
    const unmerged = r.kind === 'done' ? git.lines('diff', '--name-only', '--diff-filter=U') : [];
    leftStash = r.kind === 'done' ? (stashes(git).find(x => !before.includes(x)) || '') : '';
    resolverRan = resolved.some(x => x.kind === 'code') || !!(r.kind === 'stopped' && r.conflict);
    if (r.kind === 'stopped') {
      reason = r.reason;
      detail = [r.reason, r.conflict ? `commit ${r.conflict.commit.sha.slice(0, 7)} ${r.conflict.commit.subject}: ${r.conflict.doubt}` : '', started].filter(Boolean).join('\n');
    } else if (!isAncestor(git, upstream, 'HEAD')) {
      reason = `the rebase onto origin/${baseName} did not complete`;
      detail = `${reason}\n${started || '(git said nothing)'}`;
    } else if (unmerged.length || leftStash) {
      reason = `your uncommitted changes conflict with origin/${baseName}${unmerged.length ? ` in ${unmerged.join(', ')}` : ''}`;
      detail = `${reason}\n${started || '(git said nothing)'}\n${git.tryRun('status', '--short') || ''}`;
    }
  } catch (e) {
    reason = `the rebase onto origin/${baseName} failed`;
    detail = `${reason}\n${(e as Error).stack || (e as Error).message}`;
  }
  if (!reason) return { resolved };

  // Put everything back: no rebase left, the old branch checked out as it was, and the half-made new branch gone.
  keep('push check: new branch from the base', detail);
  abortAll(git, keep);
  // The half-applied changes go: they are whole in the stash git left, and go back onto the old branch below.
  if (leftStash) {
    try { git.run('reset', '-q', '--hard', 'HEAD'); } catch (e) { keep(`push check: clear the conflicted changes on ${to}`, (e as Error).message); }
  }
  let back = true;
  try { git.run('checkout', '-q', from); } catch (e) { keep(`push check: check out ${from} again`, (e as Error).message); back = false; }
  if (back && git.head() !== local) {
    try { git.run('reset', '-q', '--keep', local); } catch (e) { keep(`push check: put ${from} back`, (e as Error).message); back = false; }
  }
  if (back) {
    try { git.run('branch', '-q', '-D', to); } catch (e) { keep(`push check: remove ${to}`, (e as Error).message); }
  }
  // The stash is never dropped: the changes go back into the working tree, and a copy stays until the user drops it.
  if (leftStash) {
    const name = leftStash.slice(0, 7);
    let applied = false;
    if (back) {
      try { git.run('stash', 'apply', leftStash); applied = true; } catch (e) { keep(`push check: git stash apply ${name}`, (e as Error).message); }
    }
    ctx.out(applied
      ? `Push check: your uncommitted changes are back in the working tree of ${from}; a copy stays in the stash (${name}): drop it with git stash drop once you have checked them`
      : `Push check: your uncommitted changes could not be put back cleanly: they are safe in the stash (${name}); get them with git stash apply ${name} (see ${ctx.log}/errors.log)`);
  }
  appendRound(at(ctx, ctx.log), { kind: 'push-check', at: new Date().toISOString(), branch: from, finding: 'new-branch', action: 'new-branch-stopped', detail: reason });
  const where = back
    ? `${from} is checked out again, unchanged`
    : `${from} could not be checked out again, so nothing was discarded: ${to} is left as it is (never pushed); check out ${from} by hand (git rebase --abort first if a rebase is still going on)`;
  return stop(ctx, `ERROR: the push check could not make ${to} from origin/${baseName} with this run's commits: ${reason}. Nothing was pushed; ${where} (refs/sdlc-backup/${from}/local is ${local.slice(0, 7)}). The details are in ${ctx.log}/errors.log${resolverRan ? ` and ${ctx.log}/resolve-conflicts-context.md` : ''}. Rebase ${from} onto origin/${baseName} by hand (or fix what the details name), then resume: ${resumeCommand(ctx.slug, resume)}`, 1, resume);
}

/** What an agent fixing lint errors may not change: the linter's own settings and the files that say how it runs. */
const LINT_SETTINGS = /(^|\/)(\.eslintrc[^/]*|\.eslintignore|eslint\.config\.[^/]+|biome\.jsonc?|\.oxlintrc[^/]*|tsconfig[^/]*\.json|package\.json|sdlc\.config\.json)$/;

/** One agent run that is given the linter's output (see prompt-lint-fix.md); it runs with the Resolve conflicts agent. */
export const lintFixAgent = (ctx: Ctx): Promise<void> => runAgent(ctx, 'lint-fix', 'resolve-conflicts', 'lint-fix');

/**
 * The linter, on a branch just rebased onto the base, before its first push: nothing has checked the result of the
 * rebase (or of a conflict resolved in it) yet. When it fails, an agent gets one try: its change is committed when the
 * linter then passes and it left pre-existing uncommitted changes, the tests and the lint settings alone (only the
 * agent's own files are committed), and is undone otherwise. A branch that still fails stays local and the run goes on,
 * so a later stage can fix it and push. True for a project without a linter.
 */
export async function lintsAfterRebase(ctx: Ctx, fix: (ctx: Ctx) => Promise<void> = lintFixAgent): Promise<boolean> {
  if (!ctx.config.lint) return true;
  ctx.out(`   linting ${ctx.branch} before it is pushed ('${ctx.config.lint}')`);
  if (await lintPass(ctx)) return true;
  const keepLocal = (why: string): false => {
    keepError(ctx, 'push check: lint before push', `'${ctx.config.lint}' failed on ${ctx.branch} after the rebase: ${why}; its output is in ${ctx.log}/lint.log`);
    ctx.out(`WARNING: the linter fails on ${ctx.branch} after the rebase and ${why} (see ${ctx.log}/lint.log): it is not pushed and its pull request is not opened yet; the run goes on`);
    return false;
  };
  const git = ctx.git;
  const head = git.head();
  const untracked = (...paths: string[]): string[] => git.lines('ls-files', '--others', '--exclude-standard', '--', ...paths).filter(Boolean);
  const beforeUntracked = new Set(untracked());
  let snap = '';
  try { snap = git.run('stash', 'create').trim(); } catch (e) {
    keepError(ctx, 'push check: snapshot uncommitted changes', (e as Error).message);
    return keepLocal('the working tree changes could not be snapshotted before fixing it');
  }
  const preTree = snap || head;
  const indexTree = snap ? `${snap}^2` : head;
  const preChanged = new Set(
    snap
      ? [...git.lines('diff', '--no-renames', '--name-only', head, snap), ...git.lines('diff', '--no-renames', '--name-only', head, indexTree)]
      : [],
  );
  const changed = (...paths: string[]): string[] => git.lines('diff', '--no-renames', '--name-only', preTree, '--', ...paths).filter(Boolean);
  const made = (...paths: string[]): string[] => untracked(...paths).filter(f => !beforeUntracked.has(f));
  const existsIn = (tree: string, file: string): boolean => git.tryRun('cat-file', '-e', `${tree}:${file}`) !== null;
  // A rejected try is taken out of the working tree but not thrown away: its diff and new files stay in the run's logs.
  const kept = `${ctx.log}/lint-fix-rejected/${Date.now()}`;
  const undo = (): void => {
    try {
      const diff = changed();
      const added = [...new Set([...made(), ...diff.filter(f => !existsIn(preTree, f) && !beforeUntracked.has(f))])];
      fs.mkdirSync(at(ctx, kept), { recursive: true });
      git.run('diff', '--binary', '--no-renames', `--output=${path.resolve(at(ctx, kept), 'changes.patch')}`, preTree);
      for (const f of added) {
        if (!fs.existsSync(at(ctx, f))) continue;
        const to = at(ctx, `${kept}/new/${f}`);
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.renameSync(at(ctx, f), to);
      }
      if (git.head() !== head) git.run('reset', '-q', '--soft', head);
      const restore = diff.filter(f => existsIn(preTree, f));
      if (restore.length) git.run('checkout', '-q', preTree, '--', ...restore);
      git.run('read-tree', '--reset', indexTree);
      ctx.out(`   the rejected try is kept in ${kept}`);
    } catch (e) {
      keepError(ctx, 'push check: undo the lint fix', (e as Error).message);
      ctx.out(`WARNING: could not undo the agent's lint fix (see ${ctx.log}/errors.log); check the working tree`);
    }
  };
  ctx.out('   the linter fails: asking an agent to fix it');
  try { await fix(ctx); } catch (e) {
    undo();
    if (e instanceof Exit) throw e;
    keepError(ctx, 'push check: lint fix agent', (e as Error).stack || (e as Error).message);
    return keepLocal('the agent that was to fix it failed');
  }
  const files = [...new Set([...changed(), ...made()])];
  const tests = ctx.layout?.testPathspecs?.length ? [...changed(...ctx.layout.testPathspecs), ...made(...ctx.layout.testPathspecs)] : [];
  const touchedPre = files.filter(f => preChanged.has(f) || beforeUntracked.has(f));
  const barred = [...new Set([...touchedPre, ...tests, ...files.filter(f => LINT_SETTINGS.test(f))])];
  if (barred.length) { undo(); return keepLocal(`the agent's fix was undone because it changed ${barred.join(', ')}`); }
  if (!await lintPass(ctx)) { undo(); return keepLocal('it still fails after an agent tried to fix it'); }
  try {
    if (git.head() !== head) git.run('reset', '-q', '--soft', head);
    git.run('read-tree', '--reset', indexTree);
    if (files.length) {
      git.run('add', '--', ...files);
      git.run('commit', '-q', '-m', `fix(${ctx.slug}): lint errors after the rebase`, '--', ...files);
      ctx.out(`   lint errors fixed and committed (${files.join(', ')})`);
    }
  } catch (e) { keepError(ctx, 'push check: commit the lint fix', (e as Error).message); undo(); return keepLocal('the fix could not be committed'); }
  return true;
}

/** The stash entries, newest first, by commit. */
export const stashes = (git: Git): string[] => (git.tryRun('stash', 'list', '--format=%H') || '').split('\n').map(l => l.trim()).filter(Boolean);

/** What a mechanical fix of the ladder came to: a line for the output, or why the branch cannot be kept. */
export type FixResult = { ok: true; line: string } | { ok: false; unknown: { kind: string; why: string } };

/** Fast-forwards HEAD to origin's branch (the finding's remote); never a merge commit. Shared by the push check and the branch sync. */
export function fastForward(ctx: Ctx, f: PushFinding): FixResult {
  try {
    ctx.git.run('merge', '-q', '--ff-only', f.remote as string);
    relock(ctx);
    return { ok: true, line: `${f.text}: fast-forwarded to ${short(f.remote)}` };
  } catch (e) {
    keepError(ctx, 'push check: fast-forward', (e as Error).message);
    return { ok: false, unknown: { kind: 'push-refused', why: `${f.text}, and the fast-forward failed (${gitReason((e as Error).message)})` } };
  }
}

/** Origin holds the same commits from before a rebase: a backup, then a push with a lease on the sha seen (never a bare force). Shared with the branch sync. */
export function leaseSame(ctx: Ctx, f: PushFinding): FixResult {
  const branch = ctx.branch;
  backup(ctx.git, branch, f.local, f.remote);
  const p = leasePush(netGit(ctx), 'origin', branch, f.remote as string);
  if (!p.ok) {
    keepError(ctx, 'push check: lease push', p.message);
    return { ok: false, unknown: { kind: 'push-refused', why: p.stale ? `${f.text}, but origin's branch moved meanwhile (the lease was stale)` : `${f.text}, but the push with a lease failed (${gitReason(p.message)})` } };
  }
  try { ctx.git.run('branch', '-q', `--set-upstream-to=origin/${branch}`); } catch (e) {
    keepError(ctx, 'push check: set upstream', (e as Error).message);
    ctx.out(`Push check: could not set origin/${branch} as the upstream of ${branch} (see ${ctx.log}/errors.log)`);
  }
  return { ok: true, line: `${f.text}: pushed with a lease (origin had ${short(f.remote)}, now ${short(f.local)})` };
}

/** One line of output and one row in the attempts log for every outcome. */
function report(ctx: Ctx, f: PushFinding, action: string, line: string): void {
  ctx.out(`Push check: ${line}`);
  appendRound(at(ctx, ctx.log), { kind: 'push-check', at: new Date().toISOString(), branch: ctx.branch, finding: f.reason, action, ...(f.text ? { detail: f.text } : {}) });
}

/**
 * Settles whether the run can push its branch, before Red tests (and when a push is refused later), by the ladder in
 * docs/pipeline-edge-cases.md: go on; fast-forward; push with a lease when origin holds the same commits from before a
 * rebase; rebase onto origin's branch and push; then Resolve conflicts (inline) when the branch conflicts with the base;
 * and when nothing of that applies, a new branch from the base with the run's own commits and its own pull request.
 * <resume>: the from key a stopped run resumes at. <fresh>: the run started at Spec or Plan.
 */
export async function ensurePushable(ctx: Ctx, opts: { resume: From; fresh: boolean }): Promise<void> {
  if (pushCheckSkipped(ctx.env)) {
    ctx.out(`Push check: skipped (SDLC_PUSH_CHECK=${ctx.env.SDLC_PUSH_CHECK})`);
    return;
  }
  ctx.status?.beginStep?.('check-push');
  const git = ctx.git;
  const branch = ctx.branch;
  const f = diagnosePush(ctx, { fresh: opts.fresh });
  // Why the branch cannot be kept, when a fix did not work (the run then goes on a new branch).
  let unknown: { kind: string; why: string } | null = null;

  switch (f.kind) {
    case 'ok':
      report(ctx, f, 'none', f.text);
      break;
    case 'unreachable':
      report(ctx, f, 'none', `${f.text}: going on unchanged`);
      return;
    case 'fast-forward': {
      const r = fastForward(ctx, f);
      if (r.ok === false) unknown = r.unknown; else report(ctx, f, 'fast-forward', r.line);
      break;
    }
    case 'same-commits': {
      const r = leaseSame(ctx, f);
      if (r.ok === false) unknown = r.unknown; else report(ctx, f, 'lease-push', r.line);
      break;
    }
    case 'diverged': {
      if (trackedChanges(git).length) {
        unknown = { kind: 'diverged', why: `${f.text}, and uncommitted changes to tracked files would block a rebase` };
        break;
      }
      backup(git, branch, f.local, f.remote);
      const clean = git.tryRun('rebase', '-q', f.remote as string) !== null && !inRebase(git);
      if (!clean) {
        abortAll(git, (where, text) => keepError(ctx, `push check: ${where}`, text));
        if (git.head() !== f.local) git.run('reset', '-q', '--hard', f.local);
        unknown = { kind: 'diverged', why: `${f.text}, and a rebase onto it stops on a conflict` };
        break;
      }
      try {
        netGit(ctx).runTimeout(120_000, 'push', '-q', '-u', 'origin', branch);
        relock(ctx);
        report(ctx, f, 'rebase-push', `${f.text}: rebased onto origin's branch (${short(f.remote)}) and pushed`);
      } catch (e) {
        keepError(ctx, 'push check: push after rebase', (e as Error).message);
        git.run('reset', '-q', '--hard', f.local);
        unknown = { kind: 'push-refused', why: `${f.text}; after a rebase onto it the push still failed (${gitReason((e as Error).message)})` };
      }
      break;
    }
    case 'new-branch':
    case 'unknown':
      unknown = { kind: f.kind === 'new-branch' ? f.reason : 'push-refused', why: f.text };
      break;
  }

  if (unknown) {
    if (moveSkipped(ctx.env)) {
      report(ctx, f, 'kept', `${unknown.why}; SDLC_MOVE_BRANCH=${ctx.env.SDLC_MOVE_BRANCH} keeps the run on ${branch}`);
      return;
    }
    // A new branch comes only from origin's base, fetched now: when it cannot be fetched, the run does not move.
    const baseName = ctx.config.git.base || 'main';
    const fetched = fetchBranch(ctx, baseName);
    const upstream = fetched === 'ok' ? shaOf(git, `refs/remotes/origin/${baseName}`) : null;
    if (!upstream) {
      const why = typeof fetched === 'object' ? `${gitReason(fetched.error)}; see ${ctx.log}/errors.log` : `origin has no ${baseName}`;
      if (typeof fetched === 'object') keepError(ctx, `push check: fetch ${baseName}`, fetched.error);
      report(ctx, f, 'no-base', `${unknown.why}; a new branch is made only from origin's ${baseName}, which could not be fetched (${why}): going on unchanged on ${branch}`);
      return;
    }
    const reason: MoveReason = { kind: unknown.kind, detail: f.pr || unknown.why };
    const to = nextRunBranchOrStop(ctx, opts.resume);
    const made = await branchFromOriginBase(ctx, to, upstream, opts.resume);
    recordMove(ctx, to, reason);
    relock(ctx);
    const files = [...new Set(made.resolved.map(r => r.file))];
    report(ctx, f, 'new-branch-from-base',
      `${unknown.why}: the run goes on on ${to}, made from origin/${baseName} (${short(upstream)}) with this run's own commits${files.length ? ` (conflicts resolved in ${files.join(', ')})` : ''}`);
    await openMovedPr(ctx, () => lintsAfterRebase(ctx));
    return;
  }

  // Pushable now. A branch that is on origin and conflicts with the base gets Resolve conflicts here, not at the end.
  const remoteNow = f.remote || null;
  if (!remoteNow || !f.base || isAncestor(git, f.base, 'HEAD')) return;
  if (trialMerge(git, git.head(), f.base) !== 'conflicts') return;
  const caller = ctx.status.stage;
  report(ctx, f, 'resolve-conflicts', `${branch} conflicts with ${ctx.config.git.base || 'main'}: Resolve conflicts runs now`);
  await resolveConflictsStage(ctx, { inline: { resume: opts.resume, caller } });
  ctx.status?.beginStep?.('check-push');
}
