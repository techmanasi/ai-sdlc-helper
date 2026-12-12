// Run controls (scripts/sdlc-mod.sh in TypeScript): each backlog item's pipeline runs in its own git worktree on its own
// branch, so several can run at once. start, stop, restart, discard, status, watch and changes work on the run registry
// (records.ts); the pipeline itself is `ai-sdlc-helper pipeline <slug>`, run by a detached supervisor (supervisor.ts).
import { snapshotFiles } from '../pipeline/snapshot.js';
import fs from 'node:fs';
import path from 'node:path';
import { execFileAsync, spawnSync } from '../trace.js';
import { fileURLToPath } from 'node:url';
import { CONFIG_FILE, exists, readSettings } from '../util.js';
import { shellArgv } from '../shell.js';
import { headBranchOf, isRunBranch } from '../gitdir.js';
import { PERSONAL_ENV, personalAgentOf } from '../config/personal.js';
import { CONTROL_ENV, runEnv, runBehaviourOf, RUN_ENV, type RunBehaviour } from '../config/run-behaviour.js';
import { forceEnv, resolve, worktreeBase, type Force } from '../config/settings.js';
import { findContaining, readRegistry, type ProjectOverrides } from '../registry/projects.js';
import { forgetStage, stageWork, worktreeChanges } from '../changes/index.js';
import {
  alive, isRunning, killTree, mainTree, preserveTriagePointers, projectRoot, now, readRecord, recordFile, recordedSlugs, registryDir, runState, startOf, writeRecord, type RunRecord,
} from './records.js';
import { startSupervisor, type SetupStep } from './supervisor.js';
import { dropRunOptions, readRunOptions, runOptionsFile, saveRunOptions } from './options.js';
import { mergeChoices, type RunChoices } from './choices.js';
import { closeRunLogs } from './close-logs.js';
import { identity } from './proc.js';
import { keepError } from '../pipeline/errors.js';
import { copiesOf } from '../pipeline/copies.js';
import { Git, redPattern } from '../pipeline/git.js';
import { writeUserNote } from '../pipeline/handoff.js';
import type { From } from '../pipeline/context.js';
import { discardableStage, STAGE_ORDER } from './discardable.js';
import { getPrFromBrief } from '../pipeline/finalise.js';
import { previousBranch } from '../pipeline/status.js';
import { nextRunBranch } from '../pipeline/branch-move.js';

/** The controls' own environment variables: read here, never passed to the pipeline. */
export { CONTROL_ENV };
export const DEFAULT_MAX_PARALLEL = 2;

/** Everything the controls need to know about one repository. */
export interface RunContext {
  /** The main working tree: settings, links and the saved permission rules come from here, whichever checkout runs us. */
  root: string;
  /** <git common dir>/sdlc-runs. */
  reg: string;
  backlogDir: string;
  branchPrefix: string;
  /** git.base from the settings, overridden by SDLC_BASE. */
  base: string | null;
  wtBase: string;
  links: string[];
  setup: { name: string; dir: string; cmd: string }[];
  maxParallel: number;
  env: NodeJS.ProcessEnv;
}

/** A command's outcome: the exit code and the lines for stdout and stderr. */
export interface Outcome { code: number; out: string[]; err: string[] }
const ok = (...out: string[]): Outcome => ({ code: 0, out, err: [] });
const fail = (code: number, ...err: string[]): Outcome => ({ code, out: [], err });

const git = (cwd: string, args: string[], env: NodeJS.ProcessEnv) =>
  spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024 });
const gitOk = (cwd: string, args: string[], env: NodeJS.ProcessEnv) => git(cwd, args, env).status === 0;

const isDir = (p: string) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
/** Git's linked-worktree entry and its checkout must point back to one another. */
function worktreeProblem(ctx: RunContext, wt: string, slug: string, rec: Partial<RunRecord> | null): string | undefined {
  try {
    if (fs.realpathSync(wt) === fs.realpathSync(ctx.root)) return `${wt} is the project checkout. Choose a separate run worktree base.`;
    const dotGit = path.join(wt, '.git');
    const admin = git(wt, ['rev-parse', '--absolute-git-dir'], ctx.env);
    if (admin.status !== 0) throw new Error(admin.stderr.trim());
    const dir = fs.realpathSync(admin.stdout.trim());
    const entries = fs.realpathSync(path.join(ctx.reg, '..', 'worktrees'));
    if (fs.lstatSync(wt).isDirectory() && fs.lstatSync(dotGit).isFile() && path.dirname(dir) === entries) {
      const checkout = fs.readFileSync(path.join(dir, 'gitdir'), 'utf8').trimEnd();
      if (fs.realpathSync(path.resolve(dir, checkout)) === fs.realpathSync(dotGit)) {
        if (rec?.worktree === wt || isRunBranch(headBranchOf(wt), ctx.branchPrefix, slug)) return;
        return `Cannot identify ${wt} as the worktree for ${slug}. Check the run record and worktree base.`;
      }
    }
  } catch (e) {
    return `Cannot verify the worktree at ${wt}: ${(e as Error).message}. Check the path and the project's worktree base.`;
  }
  return `${wt} is not a linked worktree of ${ctx.root}. Check the path and the project's worktree base.`;
}

/**
 * Whether <file>, named relative to <wt>, stays inside it once symlinks are resolved: a stage record can name
 * anything, and a discard removes what it names.
 */
export function insideWorktree(wt: string, file: string): boolean {
  const root = path.resolve(wt);
  const target = path.resolve(root, file);
  const rel = path.relative(root, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
  // The nearest folder that exists decides: a symlinked one inside the worktree must not lead the removal outside it.
  let dir = path.dirname(target);
  const rest: string[] = [];
  while (!fs.existsSync(dir) && dir !== path.dirname(dir)) { rest.unshift(path.basename(dir)); dir = path.dirname(dir); }
  try {
    const real = path.resolve(fs.realpathSync(dir), ...rest, path.basename(target));
    const fromRoot = path.relative(fs.realpathSync(root), real);
    return !!fromRoot && !fromRoot.startsWith('..') && !path.isAbsolute(fromRoot);
  } catch { return false; }
}

const positiveInt = (v: string) => /^[1-9]\d*$/.test(v);

/**
 * The context for the repository holding <dir>: its settings (sdlc.config.json, else detection; when they do not
 * resolve, the plain defaults, and the pipeline reports the errors), the registry overrides of the project, then the
 * controls' environment (SDLC_WT_BASE, SDLC_BASE, SDLC_MAX_PARALLEL). Throws on a bad SDLC_MAX_PARALLEL.
 */
export function runContext(dir: string, env: NodeJS.ProcessEnv = process.env): RunContext {
  const root = projectRoot(dir, env);
  const { config } = resolve(root, { env });
  const file = readSettings(root);
  let overrides: ProjectOverrides = {};
  try { overrides = findContaining(readRegistry(env), root)?.overrides || {}; } catch { /* a corrupt registry is reported by the commands that read it */ }
  const fromFile = (k: string) => (file.git && typeof file.git[k] === 'string' && file.git[k]) || null;
  const backlogDir = config ? config.backlogDir : String(file.backlogDir || 'Docs/backlog').replace(/\/+$/, '');
  const repoBase = (b: string) => path.resolve(root, b.replace(/\{repo\}/g, path.basename(root)));
  const wtBase = env.SDLC_WT_BASE ? path.resolve(root, env.SDLC_WT_BASE)
    : overrides.worktreeBase ? repoBase(overrides.worktreeBase)
      : config ? worktreeBase(config) : repoBase((file.worktree && file.worktree.base) || '../{repo}-sdlc');
  const capEnv = env.SDLC_MAX_PARALLEL;
  if (capEnv !== undefined && capEnv !== '' && !positiveInt(capEnv)) throw new Error(`SDLC_MAX_PARALLEL must be a whole number of 1 or more, not '${capEnv}'`);
  const maxParallel = capEnv ? Number(capEnv) : (Number.isInteger(overrides.maxParallel) && overrides.maxParallel! > 0 ? overrides.maxParallel! : DEFAULT_MAX_PARALLEL);
  // SDLC_ALLOW_MERGED is a control the run behaviour settings may also set; the server's own environment wins over them.
  const allowMerged = runEnv(overrides.run as RunBehaviour | undefined, env)[RUN_ENV.allowMerged];
  const ctxEnv = allowMerged ? { ...env, [RUN_ENV.allowMerged]: allowMerged } : env;
  return {
    root, reg: registryDir(root), backlogDir,
    branchPrefix: config ? config.git.branchPrefix : (fromFile('branchPrefix') || 'sdlc/'),
    // The file's git.base, not the resolved one: a pipeline's SDLC_RUN_BASE is no choice of the runner's.
    base: env.SDLC_BASE || fromFile('base'),
    wtBase,
    links: config ? config.worktree.link : (file.worktree && Array.isArray(file.worktree.link) ? file.worktree.link : ['node_modules']),
    setup: config ? config.suites.filter(s => s.setup).map(s => ({ name: s.name, dir: s.dir, cmd: s.setup! })) : [],
    maxParallel, env: ctxEnv,
  };
}

/** The ref a new branch starts from: SDLC_BASE or git.base, else a valid branch with the settings, else main/master/origin/HEAD. */
export function pickBase(ctx: RunContext): string {
  if (ctx.base) return ctx.base;
  const current = git(ctx.root, ['branch', '--show-current'], ctx.env).stdout.trim();
  const candidates = [
    ...(current ? [current] : []),
    'main',
    'master',
    'origin/main',
    'origin/master',
    'HEAD',
  ];
  const valid = [...new Set(candidates)].filter(r => gitOk(ctx.root, ['rev-parse', '--verify', '-q', r], ctx.env));
  if (!valid.length) return '';
  // When sdlc.config.json exists, prefer a base candidate that actually has it committed
  if (exists(path.join(ctx.root, CONFIG_FILE))) {
    const withConfig = valid.find(r => committed(ctx, r, CONFIG_FILE));
    if (withConfig) return withConfig;
  }
  return valid[0];
}

/**
 * pickBase without blocking (for the web server): the same candidates and rules, asked asynchronously in two git calls
 * run together. `git cat-file --batch-check` resolves each name as `rev-parse --verify` does ("missing" when it does not)
 * and each <name>:<file> as `cat-file -e` does, all in one call.
 */
export async function pickBaseAsync(ctx: RunContext): Promise<string> {
  if (ctx.base) return ctx.base;
  const fixed = ['main', 'master', 'origin/main', 'origin/master', 'HEAD'];
  const withFile = exists(path.join(ctx.root, CONFIG_FILE));
  const ask = async (names: string[]): Promise<{ valid: Set<string>; hasFile: Set<string> } | null> => {
    const lines = names.flatMap(n => (withFile ? [n, `${n}:${CONFIG_FILE}`] : [n]));
    const r = await execFileAsync('git', ['-C', ctx.root, 'cat-file', '--batch-check=%(objectname)'], { env: ctx.env, input: `${lines.join('\n')}\n` });
    if (r.code !== 0) return null;
    const found = r.stdout.split('\n').map(l => /^[0-9a-f]{40,64}$/.test(l.trim()));
    const valid = new Set<string>(); const hasFile = new Set<string>();
    const step = withFile ? 2 : 1;
    names.forEach((n, i) => { if (found[i * step]) valid.add(n); if (withFile && found[i * step + 1]) hasFile.add(n); });
    return { valid, hasFile };
  };
  const [branch, known] = await Promise.all([execFileAsync('git', ['-C', ctx.root, 'branch', '--show-current'], { env: ctx.env }), ask(fixed)]);
  const current = branch.stdout.trim();
  const candidates = [...new Set([...(current ? [current] : []), ...fixed])];
  const extra = current && !fixed.includes(current) ? await ask([current]) : null;
  // A name the batch could not be asked about (git failed) is checked the blocking way's way: on its own.
  if (!known || (current && !fixed.includes(current) && !extra)) return pickBase(ctx);
  const valid = candidates.filter(r => known.valid.has(r) || Boolean(extra?.valid.has(r)));
  if (!valid.length) return '';
  if (withFile) {
    const withConfig = valid.find(r => known.hasFile.has(r) || Boolean(extra?.hasFile.has(r)));
    if (withConfig) return withConfig;
  }
  return valid[0];
}

/** True when the item's red-tests commit is already in <base>: it was merged. */
export const isMerged = (ctx: RunContext, slug: string, base: string): boolean =>
  git(ctx.root, ['log', base, '-1', '--format=%h', `--grep=${redPattern(slug)}`], ctx.env).stdout.trim() !== '';

const committed = (ctx: RunContext, ref: string, file: string) => gitOk(ctx.root, ['cat-file', '-e', `${ref}:${file}`], ctx.env);
const branchExists = (ctx: RunContext, branch: string) => gitOk(ctx.root, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], ctx.env);
const regFile = (ctx: RunContext, slug: string, ext: string) => path.join(ctx.reg, `${slug}.${ext}`);
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * The worktree of <slug>'s run: the one its record names (even when the settings have changed since), else
 * <worktree base>/<slug>; null when neither is there.
 */
export function runWorktree(ctx: RunContext, slug: string): string | null {
  const rec = readRecord(ctx.reg, slug);
  if (rec?.worktree && isDir(rec.worktree)) return rec.worktree;
  const wt = path.join(ctx.wtBase, slug);
  return isDir(wt) ? wt : null;
}

/** Where liveBranchOf found the branch: the run's status file or worktree (the run is on it now), or only the record or the default name. */
export type BranchSource = 'status' | 'worktree' | 'record' | 'default';

/**
 * The branch a run is on now, also while it is going, and where that came from: status.json's when it is this item's run branch
 * (a run that moved to <prefix><slug>_N names it there), else its worktree's when that is, else the record's, else <prefix><slug>.
 */
export function liveBranchOf(ctx: RunContext, slug: string, rec: Partial<RunRecord> | null = readRecord(ctx.reg, slug)): { branch: string; from: BranchSource } {
  const wt = runWorktree(ctx, slug);
  for (const dir of [wt, ctx.root]) {
    if (!dir) continue;
    try {
      const s = JSON.parse(fs.readFileSync(path.join(dir, ctx.backlogDir, slug, 'logs', 'status.json'), 'utf8')) as { branch?: unknown };
      // A name that is not this item's run branch (a stale or edited file) is not trusted.
      if (typeof s.branch === 'string' && s.branch && isRunBranch(s.branch, ctx.branchPrefix, slug)) return { branch: s.branch, from: 'status' };
    } catch { /* no status here */ }
  }
  // Read from the HEAD file: the board asks this for every card, so no git call.
  const current = wt ? headBranchOf(wt) : '';
  if (current && isRunBranch(current, ctx.branchPrefix, slug)) return { branch: current, from: 'worktree' };
  return rec?.branch ? { branch: rec.branch, from: 'record' } : { branch: `${ctx.branchPrefix}${slug}`, from: 'default' };
}

/** The branch a run is on now (see liveBranchOf). */
export function liveBranch(ctx: RunContext, slug: string, rec: Partial<RunRecord> | null = readRecord(ctx.reg, slug)): string {
  return liveBranchOf(ctx, slug, rec).branch;
}

/** The pull request link of a run's brief: the worktree's first (a moved run's new link is there), else the main checkout's. */
export function liveBriefPr(ctx: RunContext, slug: string, parse: (text: string) => string | null): string | null {
  const dirs = [runWorktree(ctx, slug), ctx.root].filter((d): d is string => !!d);
  for (const dir of dirs) {
    let text = '';
    try { text = fs.readFileSync(path.join(dir, ctx.backlogDir, slug, 'brief.md'), 'utf8'); } catch { continue; }
    const pr = parse(text);
    if (pr) return pr;
  }
  return null;
}

/** Holds <reg>/.start.lock while <fn> runs, so two starts cannot both pass the parallel cap. */
function withStartLock<T>(reg: string, fn: () => T): T {
  fs.mkdirSync(reg, { recursive: true });
  const lock = path.join(reg, '.start.lock');
  const end = Date.now() + 15000;
  for (;;) {
    try { fs.closeSync(fs.openSync(lock, 'wx')); break; } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 30000) fs.rmSync(lock, { force: true }); } catch { /* gone */ }
      if (Date.now() > end) throw new Error(`another start holds ${lock}; delete it if no start is running`);
      sleepSync(50);
    }
  }
  try { return fn(); } finally { fs.rmSync(lock, { force: true }); }
}

/**
 * The pipeline command for a run: AI_SDLC_HELPER_PIPELINE_CMD (a command line, run by sh with the arguments as "$@"; on
 * Windows by the shell of shellArgv, the arguments appended: a slug and a stage name need no quoting) or this tool's
 * `pipeline`.
 */
export function pipelineArgv(slug: string, from: string | undefined, env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): string[] {
  const args = [slug, ...(from ? ['--from', from] : [])];
  const custom = env.AI_SDLC_HELPER_PIPELINE_CMD;
  if (custom && platform === 'win32') { const a = shellArgv(`${custom} ${args.join(' ')}`, { env, platform }); return [a.file, ...a.args]; }
  if (custom) return ['sh', '-c', `${custom} "$@"`, 'sh', ...args];
  return [process.execPath, fileURLToPath(new URL('../bin.js', import.meta.url)), 'pipeline', ...args];
}

/** The pipeline's environment: the caller's, without the controls' own variables, with SDLC_SLUG and the plugin folders. */
export function pipelineEnv(ctx: RunContext, slug: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...ctx.env };
  for (const k of CONTROL_ENV) delete env[k];
  const guard = path.join(ctx.root, '.claude/plugins/sdlc-guard');
  const plugins = ctx.env.SDLC_PLUGIN_DIRS ?? (isDir(guard) ? guard : '');
  if (plugins) env.CLAUDE_CODE_PLUGIN_DIRS = plugins;
  env.SDLC_SLUG = slug;
  // SDLC_BASE is a control and stays out; the base it names reaches the pipeline as SDLC_RUN_BASE, its git.base.
  if (ctx.base) env.SDLC_RUN_BASE = ctx.base;
  else delete env.SDLC_RUN_BASE;
  // The run's worktree is not the registered folder: hand it the personal agent settings of the project.
  delete env[PERSONAL_ENV];
  const personal = personalAgentOf(ctx.root, ctx.env);
  if (personal) env[PERSONAL_ENV] = JSON.stringify(personal);
  // The run behaviour settings: the retry/wait limits and the extra variables reach the pipeline. SDLC_ALLOW_MERGED is
  // a control and stays out (the controls read it, see runContext); the server's own environment wins over each saved one.
  const run = runEnv(runBehaviourOf(ctx.root, ctx.env), ctx.env);
  for (const [name, value] of Object.entries(run)) if (name !== RUN_ENV.allowMerged) env[name] = value;
  return env;
}

/** Shares the git-ignored things a pipeline needs with the main working tree, and keeps the links out of every commit. */
function linkShared(ctx: RunContext, wt: string): void {
  // A .gitignore pattern ending in "/" (node_modules/) does not match a symlink, so each link also goes into the
  // repository's local exclude file (shared by every worktree).
  const exclude = path.join(path.dirname(ctx.reg), 'info', 'exclude');
  fs.mkdirSync(path.dirname(exclude), { recursive: true });
  for (const p of ctx.links) {
    const from = path.join(ctx.root, p);
    const to = path.join(wt, p);
    let isLink = false;
    try { isLink = fs.lstatSync(to).isSymbolicLink(); } catch { /* none */ }
    if (exists(from) && !isLink && !exists(to)) {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      // Windows needs a junction for a folder link without developer mode.
      fs.symlinkSync(from, to, process.platform === 'win32' && isDir(from) ? 'junction' : undefined);
      isLink = true;
    }
    const lines = exists(exclude) ? fs.readFileSync(exclude, 'utf8').split(/\r?\n/) : [];
    if (isLink && !lines.includes(`/${p}`)) {
      const text = exists(exclude) ? fs.readFileSync(exclude, 'utf8') : '';
      fs.appendFileSync(exclude, `${text && !text.endsWith('\n') ? '\n' : ''}/${p}\n`);
    }
  }
}

/** True when a remote branch adds nothing to the base, or a commit of it names the task (its docs or its slug). */
function remoteBelongs(ctx: RunContext, slug: string, remote: string, base: string): boolean {
  const mb = git(ctx.root, ['merge-base', remote, base], ctx.env).stdout.trim();
  if (!mb) return false;
  const subjects = git(ctx.root, ['log', '--format=%s', `${mb}..${remote}`], ctx.env).stdout.split('\n').filter(Boolean);
  if (!subjects.length) return true;
  if (subjects.some(x => x.includes(`(${slug})`))) return true;
  return git(ctx.root, ['log', '--format=', '--name-only', `${mb}..${remote}`], ctx.env).stdout.split('\n').some(f => f.startsWith(`${ctx.backlogDir}/${slug}/`));
}

/** The state and head branch of the pull request the brief links to; null when there is none or gh cannot say. */
function prOf(ctx: RunContext, slug: string): { state: string; head: string } | null {
  const link = liveBriefPr(ctx, slug, getPrFromBrief);
  if (!link) return null;
  try {
    const r = spawnSync('gh', ['pr', 'view', link, '--json', 'state,headRefName'], { cwd: ctx.root, encoding: 'utf8', env: ctx.env, timeout: 30_000 });
    if (r.status !== 0) return null;
    const j = JSON.parse(String(r.stdout));
    return typeof j.state === 'string' ? { state: j.state, head: typeof j.headRefName === 'string' ? j.headRefName : '' } : null;
  } catch { return null; }
}

/**
 * True when a start after Discard (a Restart too) would land on a branch of an earlier attempt: Discard removes only the
 * branch the run was on, so an older one can still be here or on origin, with work that is not this run's. A branch put
 * back with the command Discard saved is the person asking for that work, so it is continued.
 */
function holdsDiscardedWork(ctx: RunContext, slug: string, branch: string): boolean {
  let saved = '';
  try { saved = fs.readFileSync(regFile(ctx, slug, 'discarded'), 'utf8'); } catch { return false; }
  if (branchExists(ctx, branch)) return /^git branch (\S+)/.exec(saved)?.[1] !== branch;
  git(ctx.root, ['fetch', '-q', 'origin', branch], ctx.env);
  return gitOk(ctx.root, ['show-ref', '--verify', '--quiet', `refs/remotes/origin/${branch}`], ctx.env);
}

/**
 * The branch a start works on: the run record's, else the worktree's checked-out branch, else the one status.json names
 * (where a moved run went), else the linked pull request's head, else <prefix><slug>. Only this item's run branches count.
 */
function chooseBranch(ctx: RunContext, slug: string, rec: Partial<RunRecord> | null, wt: string): string {
  const mine = (b: unknown): b is string => typeof b === 'string' && b !== '' && isRunBranch(b, ctx.branchPrefix, slug);
  if (mine(rec?.branch)) return rec!.branch as string;
  if (exists(path.join(wt, '.git'))) {
    const current = git(wt, ['symbolic-ref', '--short', '-q', 'HEAD'], ctx.env).stdout.trim();
    if (mine(current)) return current;
  }
  for (const dir of [wt, ctx.root]) {
    const st = previousBranch(path.join(dir, ctx.backlogDir, slug, 'logs', 'status.json')).branch;
    if (mine(st)) return st;
  }
  const head = prOf(ctx, slug)?.head;
  if (mine(head)) return head;
  return `${ctx.branchPrefix}${slug}`;
}

export interface StartOptions {
  from?: string;
  /** The run's own agent, model and effort, for every stage. */
  force?: Force;
  /** What this launch itself chooses (agent, model, effort variables); kept with the run. */
  choices?: RunChoices;
  /** The user's instruction for the agent of stage <to>: written to the run's logs/handoff.json before the pipeline starts. */
  note?: { to: string; text: string };
}

/**
 * Starts the pipeline of <slug> in its worktree (made on the first start: branch <prefix><slug> from the base) and
 * returns at once; the run goes on in a detached supervisor. Exit codes: 0 started, 1 cannot start (no brief, settings
 * not on the base, git failed), 3 the parallel cap is reached, 4 already running, 5 already merged. A refused start is
 * recorded with its reason, so the control pane can show it.
 */
export function start(ctx: RunContext, slug: string, opts: StartOptions = {}): Outcome {
  const log = regFile(ctx, slug, 'wrapper.log');
  return withStartLock(ctx.reg, () => {
    fs.appendFileSync(log, `== ${now()} start ${slug}${opts.from ? ` --from ${opts.from}` : ''}\n`);
    const refuse = (code: number, message: string): Outcome => {
      fs.appendFileSync(log, `${message}\n`);
      if (!isRunning(readRecord(ctx.reg, slug))) {
        writeRecord(ctx.reg, { slug, worktree: '', pid: 0, started: now(), state: 'exited', exit_code: String(code), interrupted: false, finished: now(), message });
      }
      return fail(code, message);
    };
    const rec = readRecord(ctx.reg, slug);
    if (isRunning(rec)) return fail(4, `${slug} is already running (pid ${rec!.pid})`);
    const running = recordedSlugs(ctx.reg).filter(s => s !== slug && isRunning(readRecord(ctx.reg, s))).length;
    if (running >= ctx.maxParallel) {
      return refuse(3, `at most ${ctx.maxParallel} pipelines may run at once (SDLC_MAX_PARALLEL, or the project's maxParallel)`);
    }

    const docs = `${ctx.backlogDir}/${slug}`;
    // Resolving conflicts of a PR that is already merged is done: success, with no worktree made.
    if (opts.from === 'resolve-conflicts') {
      const mergedBase = pickBase(ctx);
      if (mergedBase) {
        git(ctx.root, ['fetch', '-q', 'origin', mergedBase], ctx.env);
        if (isMerged(ctx, slug, mergedBase) || isMerged(ctx, slug, `origin/${mergedBase}`)) {
          const message = `${slug} is already merged into ${mergedBase}: nothing to resolve`;
          fs.appendFileSync(log, `${message}\n`);
          writeRecord(ctx.reg, { slug, worktree: '', pid: 0, started: now(), state: 'exited', exit_code: '0', interrupted: false, finished: now(), message });
          return ok(message);
        }
      }
    }
    const wt = rec?.worktree && exists(path.join(rec.worktree, '.git')) ? rec.worktree : path.join(ctx.wtBase, slug);
    const reuse = !!fs.lstatSync(wt, { throwIfNoEntry: false });
    if (reuse) {
      const problem = worktreeProblem(ctx, wt, slug, rec);
      if (problem) {
        fs.appendFileSync(log, problem + '\n');
        return fail(1, problem);
      }
    }
    let branch = chooseBranch(ctx, slug, rec, wt);
    const base = pickBase(ctx);
    let created = false;
    if (!reuse) {
      if (!base) return refuse(1, 'the repository has no commit to start the branch from; commit first, or set SDLC_BASE');
      // Fail before creating anything. An item whose red-tests commit is already in the base was merged: its branch is
      // stale, and running it again would redo finished work on old code.
      if (!ctx.env.SDLC_ALLOW_MERGED && isMerged(ctx, slug, base)) {
        return refuse(5, `${slug} is already merged into ${base}. Delete branch ${branch} and its backlog entry, or set SDLC_ALLOW_MERGED=1 to run it again.`);
      }
      // If a specific base was requested (via SDLC_BASE or git.base) that lacks the settings, refuse it.
      // Otherwise, uncommitted settings in the main working tree will be mirrored into the worktree.
      if (ctx.base && exists(path.join(ctx.root, CONFIG_FILE)) && !committed(ctx, branch, CONFIG_FILE) && !committed(ctx, base, CONFIG_FILE)) {
        return refuse(1, `${CONFIG_FILE} is not committed on ${base}, which the worktree starts from. Commit it to ${base}, `
          + `or start from a branch that has it: SDLC_BASE=<branch> (or git.base in ${CONFIG_FILE}).`);
      }
      // The brief must be in the main working tree (it is copied) or committed on the branch or the base.
      if (!exists(path.join(ctx.root, docs, 'brief.md')) && !committed(ctx, branch, `${docs}/brief.md`) && !committed(ctx, base, `${docs}/brief.md`)) {
        return refuse(1, `Missing ${docs}/brief.md`);
      }
      fs.mkdirSync(path.dirname(wt), { recursive: true });
      // A branch that exists only on origin and belongs to the task is continued, for every stage, never started afresh from
      // the base. A closed pull request or a stranger's branch gets a new <slug>_<n> from origin's base.
      let startPoint = base;
      let track = false;
      // A record with no worktree (a refused start) is not a run that owns this branch: the discarded-work guard still holds.
      if (!rec?.worktree && opts.from !== 'resolve-conflicts' && holdsDiscardedWork(ctx, slug, branch)) {
        git(ctx.root, ['fetch', '-q', 'origin', base], ctx.env);
        const left = branch;
        branch = nextRunBranch(new Git(ctx.root, ctx.env), ctx.branchPrefix, slug);
        if (gitOk(ctx.root, ['show-ref', '--verify', '--quiet', `refs/remotes/origin/${base}`], ctx.env)) startPoint = `origin/${base}`;
        fs.appendFileSync(log, `${slug} was discarded: starting on ${branch} from ${startPoint}; ${left} is left as it is\n`);
      } else if (!branchExists(ctx, branch)) {
        git(ctx.root, ['fetch', '-q', 'origin', branch], ctx.env);
        const onOrigin = gitOk(ctx.root, ['show-ref', '--verify', '--quiet', `refs/remotes/origin/${branch}`], ctx.env);
        if (onOrigin) {
          const pr = prOf(ctx, slug);
          if (pr?.state === 'MERGED' && !ctx.env.SDLC_ALLOW_MERGED) {
            return refuse(5, `${slug}'s pull request is already merged (${branch}). Delete branch ${branch} and its backlog entry, or set SDLC_ALLOW_MERGED=1 to run it again.`);
          }
          if (pr?.state === 'CLOSED' || !remoteBelongs(ctx, slug, `origin/${branch}`, base)) {
            git(ctx.root, ['fetch', '-q', 'origin', base], ctx.env);
            branch = nextRunBranch(new Git(ctx.root, ctx.env), ctx.branchPrefix, slug);
            if (gitOk(ctx.root, ['show-ref', '--verify', '--quiet', `refs/remotes/origin/${base}`], ctx.env)) startPoint = `origin/${base}`;
          } else {
            startPoint = `origin/${branch}`;
            track = true;
          }
        } else if (opts.from === 'resolve-conflicts') {
          return refuse(1, `Nothing to resolve: branch ${branch} is neither here nor on origin.`);
        }
      }
      const add = branchExists(ctx, branch) ? git(ctx.root, ['worktree', 'add', wt, branch], ctx.env)
        // --no-track: git would otherwise link a branch made from origin/<base> to it, which reads later as "pushed before".
        : git(ctx.root, ['worktree', 'add', wt, '-b', branch, track ? '--track' : '--no-track', startPoint], ctx.env);
      fs.appendFileSync(log, add.stdout + add.stderr);
      if (add.status !== 0) return refuse(1, `git worktree add ${wt} failed: ${add.stderr.trim().split('\n').pop()}`);
      created = true;
    }
    // Settings and brief not committed on the base yet are copied from the main working tree.
    const configPath = path.join(wt, CONFIG_FILE);
    if (!exists(configPath) && exists(path.join(ctx.root, CONFIG_FILE))) {
      fs.copyFileSync(path.join(ctx.root, CONFIG_FILE), configPath);
    }
    const brief = path.join(wt, docs, 'brief.md');
    if (!exists(brief)) {
      if (!exists(path.join(ctx.root, docs, 'brief.md'))) return refuse(1, `Missing ${docs}/brief.md`);
      fs.mkdirSync(path.dirname(brief), { recursive: true });
      fs.copyFileSync(path.join(ctx.root, docs, 'brief.md'), brief);
    }
    linkShared(ctx, wt);
    const logs = path.join(wt, docs, 'logs');
    fs.mkdirSync(logs, { recursive: true });
    if (opts.note?.text.trim()) writeUserNote({ root: wt, log: `${docs}/logs` }, { to: opts.note.to as From, text: opts.note.text });
    fs.rmSync(regFile(ctx, slug, 'interrupt'), { force: true });
    const marker = regFile(ctx, slug, 'setup-pending');
    if (created && ctx.setup.length) fs.writeFileSync(marker, `${wt}\n`);
    const setup: SetupStep[] = exists(marker)
      ? ctx.setup.map(s => { const a = shellArgv(s.cmd, { env: ctx.env }); return { ...s, dir: path.join(wt, s.dir), argv: [a.file, ...a.args] }; })
      : [];

    const record: RunRecord = {
      slug, worktree: wt, pid: 0, started: now(), state: 'running', exit_code: '', interrupted: false, finished: '', message: '',
      branch, base, root: ctx.root, ...(opts.from ? { from: opts.from } : {}),
    };
    if (!created) takeCheckpoint(ctx, slug, wt, opts.from, rec);
    let choices: RunChoices;
    try {
      const saved = readRunOptions(ctx.reg, slug).choices || {};
      choices = mergeChoices(saved, { ...opts.choices, ...forceEnv(opts.force) });
      if (JSON.stringify(choices) !== JSON.stringify(saved)) saveRunOptions(ctx.reg, slug, { choices });
    } catch (e) {
      return refuse(1, (e as Error).message);
    }
    const chosen = Object.entries(choices).map(([k, v]) => `${k}=${v}`).join(' ');
    if (chosen) fs.appendFileSync(log, `this run's own choices: ${chosen}\n`);
    // The supervisor also writes triage.json when it exits. Preserve the legacy map before spawning it.
    if (slug === 'triage') preserveTriagePointers(ctx.reg);
    let pid: number;
    try {
      pid = startSupervisor({
        slug, recordFile: recordFile(ctx.reg, slug), interruptFile: regFile(ctx, slug, 'interrupt'), logFile: log,
        outFile: path.join(logs, 'run.out'), cwd: wt, argv: pipelineArgv(slug, opts.from, ctx.env), setup, setupMarker: marker,
        record: { ...record, pid: 0 }, prefix: ctx.branchPrefix,
      }, { ...pipelineEnv(ctx, slug), ...choices });
    } catch (e) {
      return refuse(1, `could not start the pipeline: ${(e as Error).message}`);
    }
    // The supervisor waits for this record before it writes the final one.
    const supervisor = identity(pid);
    writeRecord(ctx.reg, { ...record, pid, ...(supervisor.start ? { supervisor } : {}) });
    const line = `started ${slug} (pid ${pid}) in ${wt} on ${branch}${opts.from ? `, from ${opts.from}` : ''}`;
    fs.appendFileSync(log, `${line}\n`);
    return ok(line);
  });
}

/** Stops <pid> and everything it started, and waits until it has gone (SIGKILL after 10 s). */
async function stopProcess(pid: number): Promise<boolean> {
  killTree(pid, 'SIGTERM');
  for (let i = 0; i < 100 && alive(pid); i++) {
    if (i === 50) killTree(pid, 'SIGKILL');
    await sleep(200);
  }
  return !alive(pid);
}

/** Interrupts <slug>'s running pipeline and waits until it has gone, so it cannot write its record afterwards. */
async function stopRun(ctx: RunContext, slug: string, rec: Partial<RunRecord>): Promise<boolean> {
  fs.writeFileSync(regFile(ctx, slug, 'interrupt'), '');
  if (!await stopProcess(Number(rec.pid))) return false;
  // A supervisor killed hard leaves its record running: close it.
  const after = readRecord(ctx.reg, slug);
  if (after && after.state === 'running' && after.pid === rec.pid) {
    writeRecord(ctx.reg, { ...(after as RunRecord), state: 'exited', interrupted: true, stoppedBy: 'you', finished: now() });
    try { fs.appendFileSync(regFile(ctx, slug, 'wrapper.log'), `== ${now()} finished ${slug}: stopped by you, killed after it did not stop on SIGTERM\n`); } catch { /* no log */ }
  }
  // A pipeline killed hard (a test run blocks it from handling SIGTERM) leaves its own logs running: close them.
  const dir = rec.worktree && isDir(rec.worktree) ? rec.worktree : ctx.root;
  closeRunLogs(dir, path.join(ctx.backlogDir, slug, 'logs'), 'You stopped the run; it was killed before it could record the stop');
  return true;
}

/**
 * Closes <slug>'s record when it says running but its supervisor is gone (killed with SIGKILL, crashed, the machine
 * restarted): exited, interrupted, finished now, with the reason in the record, the run's errors.log and run.out.
 * Never touches a record whose supervisor is alive; a second call finds the record closed and does nothing.
 * Returns whether it closed the record.
 */
export function closeIfGone(ctx: RunContext, slug: string): boolean {
  const rec = readRecord(ctx.reg, slug);
  if (!rec || rec.state !== 'running' || alive(rec.pid, startOf(rec))) return false;
  // Re-read just before writing: stopRun, or the supervisor itself, may have closed it meanwhile.
  const again = readRecord(ctx.reg, slug);
  if (!again || again.state !== 'running' || again.pid !== rec.pid || alive(again.pid, startOf(again))) return false;
  const dir = rec.worktree && isDir(rec.worktree) ? rec.worktree : ctx.root;
  const log = path.join(ctx.backlogDir, slug, 'logs');
  let stage = '';
  try { stage = String(JSON.parse(fs.readFileSync(path.join(dir, log, 'status.json'), 'utf8')).stage || ''); } catch { /* none yet */ }
  const message = `supervisor ${rec.pid} is gone (killed or crashed) during ${stage || 'setup'}`;
  writeRecord(ctx.reg, { ...(again as RunRecord), state: 'exited', interrupted: true, stoppedBy: 'gone', finished: now(), message });
  try { fs.appendFileSync(regFile(ctx, slug, 'wrapper.log'), `== ${now()} finished ${slug}: ${message}\n`); } catch { /* no log */ }
  // The pipeline went with it when its own logs still say running: close them too (once; they keep the reason).
  if (!closeRunLogs(dir, log, message)) {
    keepError({ root: dir, log }, 'run supervisor gone', message);
    try { fs.appendFileSync(path.join(dir, log, 'run.out'), `${message}\n`); } catch { /* no logs folder: nothing to append to */ }
  }
  return true;
}

/** closeIfGone for every recorded run of the project; the slugs it closed. */
export function closeGoneRuns(ctx: RunContext): string[] {
  return recordedSlugs(ctx.reg).filter(slug => { try { return closeIfGone(ctx, slug); } catch { return false; } });
}

/** What a run started from: the branch tip, the whole worktree (untracked files too, as a commit under refs/sdlc-checkpoints) and the record. */
export interface Checkpoint { head: string; snapshot: string; from: string; at: string; record: Partial<RunRecord> | null }

/** Commits the whole worktree (tracked and untracked, not ignored) without touching its index, HEAD or files; '' when git refuses. */
const snapshotWorktree = (wt: string, message: string, env: NodeJS.ProcessEnv): string => snapshotFiles(wt, env, message);

/** Keep the previous target before advancing a checkpoint ref, including refs from older runs. */
function keepCheckpoint(ctx: RunContext, wt: string, slug: string, sha: string, undone = false): void {
  const ref = `refs/sdlc-checkpoints/${slug}${undone ? '-undone' : ''}`;
  const before = git(wt, ['rev-parse', '--verify', '--quiet', ref], ctx.env);
  if (before.status !== 0 && before.status !== 1) throw new Error(before.stderr || `Could not read ${ref}`);
  const old = before.stdout.trim();
  if (old) {
    const history = git(wt, ['update-ref', `refs/sdlc-checkpoint-history/${slug}/${old}`, old], ctx.env);
    if (history.status !== 0) throw new Error(history.stderr || `Could not keep ${ref}`);
  }
  const update = git(wt, ['update-ref', ref, sha, old], ctx.env);
  if (update.status !== 0) throw new Error(update.stderr || `Could not update ${ref}`);
}

/** Saved at every start of an existing run, so the one action just taken can be undone. Best effort: a failure never blocks the start. */
function takeCheckpoint(ctx: RunContext, slug: string, wt: string, from: string | undefined, rec: Partial<RunRecord> | null): void {
  try {
    const head = git(wt, ['rev-parse', 'HEAD'], ctx.env).stdout.trim();
    const snapshot = head && snapshotWorktree(wt, `sdlc checkpoint of ${slug}`, ctx.env);
    if (!snapshot) throw new Error('Could not snapshot the worktree');
    keepCheckpoint(ctx, wt, slug, snapshot);
    const cp: Checkpoint = { head, snapshot, from: from || 'where it stopped', at: now(), record: rec };
    fs.writeFileSync(regFile(ctx, slug, 'checkpoint'), `${JSON.stringify(cp)}\n`);
  } catch (e) {
    process.stderr.write(`WARNING: could not save the checkpoint for ${slug}: ${String(e)}\n`);
    // No checkpoint: nothing to undo. Never blocks the start, but the reason is kept in the task's errors.log.
    keepError({ root: wt, log: path.join(ctx.backlogDir, slug, 'logs') }, 'start: checkpoint', (e as Error).message);
  }
}

export function readCheckpoint(ctx: RunContext, slug: string): Checkpoint | null {
  try { return JSON.parse(fs.readFileSync(regFile(ctx, slug, 'checkpoint'), 'utf8')) as Checkpoint; } catch { return null; }
}

/**
 * Undoes the last start of <slug>: stops the run if it is running, then puts the branch and the worktree back as they were just
 * before that start (files made since are removed, files it changed or deleted come back) and the run record with them.
 * What is thrown away is first saved as refs/sdlc-checkpoints/<slug>-undone. Only the local worktree is rewound: a push already
 * made stays on origin.
 */
export async function undoLast(ctx: RunContext, slug: string, opts: { stop?: boolean } = {}): Promise<Outcome> {
  const cp = readCheckpoint(ctx, slug);
  if (!cp) return fail(1, `Nothing to undo for ${slug}: no run was started on top of earlier work`);
  const rec = readRecord(ctx.reg, slug);
  const wt = rec?.worktree || path.join(ctx.wtBase, slug);
  if (!isDir(wt)) return fail(1, `No worktree for ${slug}`);
  if (isRunning(rec)) {
    if (!opts.stop) return fail(4, `${slug} is running: stop it first, or pass --stop`);
    if (!await stopRun(ctx, slug, rec!)) return fail(1, `could not stop ${slug} (pid ${rec!.pid})`);
  }
  const problem = worktreeProblem(ctx, wt, slug, rec);
  if (problem) return fail(1, problem);
  if (!gitOk(wt, ['cat-file', '-e', `${cp.snapshot}^{commit}`], ctx.env)) return fail(1, `The saved state ${cp.snapshot.slice(0, 7)} is gone from git`);
  const undone = snapshotWorktree(wt, `sdlc state of ${slug} before undo`, ctx.env);
  try {
    if (!undone) throw new Error('Could not snapshot the worktree');
    keepCheckpoint(ctx, wt, slug, undone, true);
  } catch (e) {
    keepError({ root: wt, log: path.join(ctx.backlogDir, slug, 'logs') }, 'undo checkpoint', String(e));
    return fail(1, `Could not save the current state before undo: ${String(e)}`);
  }
  for (const args of [['reset', '--hard', '-q', cp.head], ['clean', '-fdq'], ['checkout', '-q', cp.snapshot, '--', '.'], ['reset', '-q']]) {
    const r = git(wt, args, ctx.env);
    if (r.status !== 0) return fail(1, `git ${args[0]} failed: ${(r.stderr || '').trim().split('\n').pop()}. The state before the undo is ${undone}`);
  }
  if (cp.record) writeRecord(ctx.reg, cp.record as RunRecord);
  fs.rmSync(regFile(ctx, slug, 'checkpoint'), { force: true });
  return ok(`Undid the last start (${cp.from}) of ${slug}; back at ${cp.head.slice(0, 7)} as of ${cp.at}. What was thrown away: git show ${undone}`);
}

/** Stops the run of <slug>: 0 stopped or not running, 1 no run recorded or it would not stop. */
export async function stop(ctx: RunContext, slug: string): Promise<Outcome> {
  const rec = readRecord(ctx.reg, slug);
  if (!rec) return fail(1, `No run recorded for ${slug}`);
  // A finished run's pid may belong to another process now: only a running record whose process is still that one is stopped.
  if (!isRunning(rec)) return ok(`${slug} is not running`);
  if (!await stopRun(ctx, slug, rec)) return fail(1, `could not stop ${slug} (pid ${rec.pid})`);
  return ok(`stopped ${slug}`);
}

export interface DiscardOptions { yes?: boolean; stop?: boolean; /** Keep the run's saved choices: a restart is the same run again. */ keepOptions?: boolean }
export interface StageDiscardOptions { stage?: string; stop?: boolean }

const stageKey = (value: string): string => value.trim().toLowerCase().replace(/\s+/g, '-').replace(/^\d+[a-z]?\//, '');

/** Restore only the current stage's uncommitted work, preserving prior commits and the run logs. */
export async function discardStage(ctx: RunContext, slug: string, opts: StageDiscardOptions = {}): Promise<Outcome> {
  const rec = readRecord(ctx.reg, slug);
  const wt = rec?.worktree || path.join(ctx.wtBase, slug);
  if (!isDir(wt)) return fail(1, `No worktree for ${slug}`);
  const problem = worktreeProblem(ctx, wt, slug, rec);
  if (problem) return fail(1, problem);
  if (isRunning(rec)) {
    if (!opts.stop) return fail(4, `${slug} is running: stop it first, or pass --stop`);
    if (!await stopRun(ctx, slug, rec!)) return fail(1, `could not stop ${slug} (pid ${rec!.pid})`);
  }
  const statusFile = path.join(wt, ctx.backlogDir, slug, 'logs', 'status.json');
  let status: { stage?: string; state?: string } = {};
  try { status = JSON.parse(fs.readFileSync(statusFile, 'utf8')); } catch { /* use requested stage */ }
  const marks = path.join(wt, ctx.backlogDir, slug, 'logs', 'stage-files.json');
  let marked: Record<string, unknown> | null = null;
  try { marked = (JSON.parse(fs.readFileSync(marks, 'utf8')) as { stages?: Record<string, unknown> }).stages || {}; } catch { /* no marks */ }
  // Only the last stage that ran may go (see discardableStage): after a discard, the one before the discarded stage.
  const last = discardableStage(status, marked);
  if (status.state === 'ready' && !last) return fail(2, `Nothing left to discard for ${slug}: no stage before ${status.stage} has work`);
  const stage = stageKey(opts.stage || last || '');
  if (!stage) return fail(2, `Could not determine the current stage for ${slug}; pass --stage <stage>`);
  if (last && stageKey(last) !== stage) return fail(2, `Only the last stage that ran (${last}) can be discarded, not ${stage}`);
  // Only what this stage made is discarded: the files stage-files.json credits to it and what changed since the last mark.
  // Another stage's files (the Spec and Plan documents are uncommitted until the red-tests commit) are never touched.
  const own = (name: string): boolean => stageKey(name) === stage;
  const work = stageWork(marks, { root: wt }, own);
  const outside = work.filter(f => !insideWorktree(wt, f));
  if (outside.length) {
    return fail(1, `Refusing to discard ${stage}: stage-files.json credits ${outside.join(', ')} to it, outside the worktree ${wt}. Fix or remove that entry, then retry.`);
  }
  const tracked = new Set(git(wt, ['ls-tree', '-r', '--name-only', '-z', 'HEAD'], ctx.env).stdout.split('\0').filter(Boolean));
  for (const file of work) {
    if (tracked.has(file)) git(wt, ['restore', '--source=HEAD', '--staged', '--worktree', '--', file], ctx.env);
    else {
      git(wt, ['rm', '-r', '-f', '-q', '--cached', '--ignore-unmatch', '--', file], ctx.env);
      fs.rmSync(path.join(wt, file), { recursive: true, force: true });
    }
  }
  try { forgetStage(marks, { root: wt }, own); } catch { /* the pane's file list is best effort */ }
  // The run stays at the discarded stage, which is the next to run: it is ready to retry it, and the stage before it
  // that has work is the one a further discard takes back. No stage failed or waits
  // any more, so the old stop (its state, note and resume stage) goes, and no other stage is shown as the one that stopped.
  const name = STAGE_ORDER.find(n => stageKey(n) === stage) || status.stage || stage;
  const ready = {
    ...status, state: 'ready', stage: name, agent: '', model: '', effort: '', attempt: '', note: '', step: undefined,
    resume_from: stage, discarded_stage: { stage: name, at: now() }, updated: now(),
  };
  try { fs.writeFileSync(statusFile, `${JSON.stringify(ready)}\n`); } catch (e) { return fail(1, `Discarded ${work.length} file(s) made by ${stage}, but could not write ${statusFile}: ${(e as Error).message}`); }
  fs.appendFileSync(path.join(wt, ctx.backlogDir, slug, 'logs', 'run.out'), `stage ${stage} discarded; ready to retry\n`);
  return ok(`Discarded ${work.length} file(s) made by ${stage} in ${wt}; ready to retry. Resume with: ai-sdlc-helper start ${slug} --from ${stage}`);
}

/**
 * Deletes what a run left behind: its worktree (the path in its record, even when the settings changed since), its
 * local branch (only the one the run is on now) and its record. The branch tip is saved first in <reg>/<slug>.discarded. Without --yes it only says what
 * would go (exit 6). A running pipeline is refused (exit 4) unless --stop stops it first; nothing there: exit 1.
 */
export async function discard(ctx: RunContext, slug: string, opts: DiscardOptions = {}): Promise<Outcome & { nothingToDiscard?: boolean }> {
  const rec = readRecord(ctx.reg, slug);
  const wt = rec?.worktree || path.join(ctx.wtBase, slug);
  if (fs.lstatSync(wt, { throwIfNoEntry: false })) {
    const problem = worktreeProblem(ctx, wt, slug, rec);
    if (problem) return fail(1, problem);
  }
  // Only the branch the run is on now (read from its worktree before that goes): a run that moved is on <slug>_N while its
  // record may still name the first branch. No other branch is deleted, whatever its name.
  const live = liveBranchOf(ctx, slug, rec);
  const branch = live.branch;
  if (!opts.stop && isRunning(rec)) return fail(4, `${slug} is running: stop it first, or pass --stop`);
  const branchRef = `refs/heads/${branch}`;
  const hasBranch = branchExists(ctx, branch);
  const hasWt = exists(path.join(wt, '.git'));
  // A choice saved before the first start is all there may be: it is discarded too, behind --yes like the rest.
  const choices = !opts.keepOptions && exists(runOptionsFile(ctx.reg, slug));
  if (!hasWt && !hasBranch && !rec && !exists(wt)) {
    if (!choices) return { ...fail(1, `Nothing to discard for ${slug}`), nothingToDiscard: true };
    const what = [`Discard ${slug}: its saved run options (auto-accept); it has no worktree, branch or run record`];
    if (!opts.yes) return { code: 6, out: [...what, 'Nothing deleted. Run again with --yes to discard it.'], err: [] };
    dropRunOptions(ctx.reg, slug);
    return { code: 0, out: [...what, `Discarded ${slug}'s saved run options.`], err: [] };
  }
  const base = rec?.base || pickBase(ctx);
  const ahead = hasBranch && base ? Number(git(ctx.root, ['rev-list', '--count', `${base}..${branchRef}`], ctx.env).stdout.trim() || 0) : 0;
  // --no-optional-locks: a status read must not take index.lock while the pipeline may be committing in this worktree.
  const dirty = hasWt ? git(wt, ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=all'], ctx.env).stdout.split('\n').filter(Boolean).length : 0;
  const out = [`Discard ${slug}: worktree ${wt}, branch ${branch} (${ahead} commit(s) not in ${base || 'the base'}, ${dirty} uncommitted file(s)), run record${choices ? ', saved run options (auto-accept)' : ''}`];
  // Not read from the run itself: say which branch goes and where its name came from (still that one branch only).
  if (hasBranch && (live.from === 'record' || live.from === 'default')) {
    out.push(`The branch to delete, ${branch}, is ${live.from === 'record' ? "the run record's" : `the default name (${ctx.branchPrefix}${slug})`}: the run's worktree does not say which branch it is on.`);
  }
  if (!opts.yes) return { code: 6, out: [...out, 'Nothing deleted. Run again with --yes to discard it.'], err: [] };
  if (opts.stop && isRunning(rec) && !await stopRun(ctx, slug, rec!)) return fail(1, `could not stop ${slug} (pid ${rec!.pid})`);
  // The run's ignored logs are outside Git snapshots. Keep them with the run documents before removing the worktree.
  try {
    const records = [path.join(wt, ctx.backlogDir, slug), ...['json', 'wrapper.log', 'checkpoint', 'discarded'].map(ext => regFile(ctx, slug, ext))]
      .filter(file => fs.lstatSync(file, { throwIfNoEntry: false }));
    const copies = copiesOf(ctx.root, ctx.env, slug);
    if (records.length || copies.length) {
      const history = path.join(ctx.reg, 'discarded', slug);
      fs.mkdirSync(history, { recursive: true });
      const archive = fs.mkdtempSync(path.join(history, 'run-'));
      for (const file of records) fs.cpSync(file, path.join(archive, path.basename(file)), { recursive: true, verbatimSymlinks: true });
      // The copies stay under their refs too; the bundle is a file next to the records that holds them without the repo.
      if (copies.length) {
        const bundle = path.join(archive, 'copies.bundle');
        const made = spawnSync('git', ['-C', ctx.root, 'bundle', 'create', bundle, ...copies], { env: ctx.env, encoding: 'utf8' });
        if (made.status !== 0) throw new Error(`git bundle failed: ${String(made.stderr || '').trim()}`);
        fs.writeFileSync(path.join(archive, 'copies.txt'), copies.join('\n') + '\n');
      }
      out.push(`Kept run records${copies.length ? ` and ${copies.length} copies (copies.bundle)` : ''} in ${archive}`);
    }
  } catch (e) {
    keepError({ root: ctx.reg, log: '' }, `archive ${slug} before discard`, String(e));
    return fail(1, `Could not archive ${slug} before discard: ${String(e)}`);
  }
  // This worktree only, also when its folder is already gone: `git worktree prune` would drop the entry (and with it the
  // staged changes) of any other worktree whose folder is out of reach, an unmounted disk's for one.
  const missing = !exists(wt);
  const remove = git(ctx.root, ['worktree', 'remove', '--force', wt], ctx.env);
  if (remove.status !== 0 && !(missing && /is not a working tree/.test(remove.stderr))) {
    return fail(1, `Could not remove worktree ${wt}: ${remove.stderr.trim()}. Inspect the worktree before retrying.`);
  }
  const current = git(ctx.root, ['show-ref', '--verify', '--hash', branchRef], ctx.env);
  if (current.status !== 0 && hasBranch) return fail(1, `Could not read the tip of ${branch}: ${current.stderr.trim()}`);
  const tip = current.stdout.trim();
  if (tip) {
    // A ref keeps the branch's commits from git's cleanup, so the command printed below keeps working.
    const keptRef = (sha: string) => `refs/sdlc-discarded/${slug}/${Date.now()}-${sha.slice(0, 12)}`;
    const kept = git(ctx.root, ['update-ref', keptRef(tip), tip], ctx.env);
    if (kept.status !== 0) return fail(1, `Could not keep the tip of ${branch}: ${kept.stderr.trim()}`);
    // update-ref does not have git branch's protection for branches checked out in another worktree.
    const worktrees = git(ctx.root, ['worktree', 'list', '--porcelain', '-z'], ctx.env);
    if (worktrees.status !== 0) return fail(1, `Could not check worktrees before removing ${branch}: ${worktrees.stderr.trim()}`);
    if (worktrees.stdout.split('\0').includes(`branch ${branchRef}`)) return fail(1, `Could not remove branch ${branch}: checked out in another worktree`);
    const deleted = git(ctx.root, ['update-ref', '-d', branchRef, tip], ctx.env);
    if (deleted.status !== 0) {
      const after = git(ctx.root, ['show-ref', '--verify', '--hash', branchRef], ctx.env);
      const newer = after.stdout.trim();
      if (after.status !== 0 || !newer || newer === tip) return fail(1, `Could not remove branch ${branch}: ${deleted.stderr.trim()}`);
      const ref = keptRef(newer);
      const saved = git(ctx.root, ['update-ref', ref, newer], ctx.env);
      if (saved.status !== 0) return fail(1, `Branch ${branch} moved and was left in place. Could not keep ${newer}: ${saved.stderr.trim()}`);
      return fail(1, `Branch ${branch} moved during discard and was left in place. Kept its newer tip at ${ref} (${newer}).`);
    }
  }
  for (const ext of ['json', 'interrupt', 'wrapper.log', 'setup-pending']) fs.rmSync(regFile(ctx, slug, ext), { force: true });
  // The undo pointer of the discarded run must not offer an undo on the next run of this item, and is kept, not deleted:
  // moved aside (the snapshot it names stays under refs/sdlc-checkpoints).
  if (exists(regFile(ctx, slug, 'checkpoint'))) fs.renameSync(regFile(ctx, slug, 'checkpoint'), regFile(ctx, slug, `checkpoint.discarded-${Date.now()}`));
  if (!opts.keepOptions) dropRunOptions(ctx.reg, slug);
  if (!tip) return { code: 0, out: [...out, `Discarded ${slug}.`], err: [] };
  fs.mkdirSync(ctx.reg, { recursive: true });
  fs.writeFileSync(regFile(ctx, slug, 'discarded'), `git branch ${branch} ${tip}\n`);
  return { code: 0, out: [...out, `Discarded ${slug}. To get the branch back: git branch ${branch} ${tip}`], err: [] };
}

/**
 * Starts <slug> again from scratch: stops it, discards its worktree and branch (the tip is saved), and starts it.
 * Without --yes it shows what would be discarded (exit 6); an item already merged is refused (exit 5).
 */
export async function restart(ctx: RunContext, slug: string, opts: StartOptions & { yes?: boolean } = {}): Promise<Outcome> {
  const base = pickBase(ctx);
  if (!ctx.env.SDLC_ALLOW_MERGED && base && isMerged(ctx, slug, base)) {
    return fail(5, `${slug} is already merged into ${base}: a restart would be refused (SDLC_ALLOW_MERGED=1 overrides)`);
  }
  // A restart is the same run again: its saved choices (auto-accept) stay.
  const d = await discard(ctx, slug, { yes: opts.yes, stop: true, keepOptions: true });
  if (d.code !== 0 && !d.nothingToDiscard) return d;
  const s = start(ctx, slug, { from: opts.from, force: opts.force, choices: opts.choices, note: opts.note });
  return { code: s.code, out: [...(d.code === 0 ? d.out : []), ...s.out], err: s.err };
}

/** One line per recorded run: its state and slug, then the exit code or pid. */
/**
 * The slugs of this project's runs. The run registry is shared by every checkout of the repository: a record names the
 * checkout that started it (root); one without (from the shell pipeline) belongs to the main working tree.
 */
export function projectSlugs(ctx: RunContext, opts: { keep?: boolean } = {}): string[] {
  const real = (p: string) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  const here = real(ctx.root);
  const main = real(mainTree(ctx.root, ctx.env, opts));
  return recordedSlugs(ctx.reg).filter(slug => {
    const rec = readRecord(ctx.reg, slug) || {};
    return real(typeof rec.root === 'string' && rec.root ? rec.root : main) === here;
  });
}

export function statusLines(ctx: RunContext): string[] {
  closeGoneRuns(ctx);
  return projectSlugs(ctx).map(slug => {
    const rec = readRecord(ctx.reg, slug) || {};
    const state = runState(rec);
    const extra = state === 'running' ? `pid ${rec.pid}` : rec.exit_code !== undefined && rec.exit_code !== '' ? `exit ${rec.exit_code}` : '';
    return `${state.padEnd(12)} ${slug}${extra ? `  ${extra}` : ''}${rec.message ? `  ${rec.message}` : ''}`;
  });
}

/** Every record with the state worked out (running, stopped, interrupted, exited), for --json. */
export const statusRecords = (ctx: RunContext): (Partial<RunRecord> & { run: string })[] =>
  (closeGoneRuns(ctx), projectSlugs(ctx).map(slug => { const rec = readRecord(ctx.reg, slug) || {}; return { ...rec, slug, run: runState(rec) }; }));

/** The folder `watch` reads: the run's worktree, else the main working tree for a run started in place; null: none. */
export function watchDir(ctx: RunContext, slug: string, cwdRoot: string): string | null {
  const wt = runWorktree(ctx, slug);
  if (wt) return wt;
  for (const d of [cwdRoot, ctx.root]) if (exists(path.join(d, ctx.backlogDir, slug, 'logs', 'status.json'))) return d;
  return null;
}

const tailLines = (file: string, n: number): string[] => {
  const lines = fs.readFileSync(file, 'utf8').replace(/\n$/, '').split('\n');
  return lines.slice(-n);
};

/** One frame of `watch`: the status.json line, the run state, the uncommitted files and the last lines of run.out. */
export function watchFrame(ctx: RunContext, slug: string, dir: string): string[] {
  const logs = path.join(dir, ctx.backlogDir, slug, 'logs');
  const out: string[] = [];
  const status = path.join(logs, 'status.json');
  out.push(exists(status) ? fs.readFileSync(status, 'utf8').trim() : `(no status.json yet in ${logs})`);
  closeIfGone(ctx, slug);
  const rec = readRecord(ctx.reg, slug);
  if (rec) {
    if (rec.interrupted === true) out.push('run: interrupted (stopped by the user or a signal)');
    else if (rec.state === 'exited') out.push(`run: finished, exit code ${rec.exit_code}${rec.message ? ` (${rec.message})` : ''}`);
    else if (rec.state === 'running' && !alive(rec.pid)) out.push('run: process has gone (stopped without finishing)');
  }
  // --no-optional-locks: a status read must not take index.lock while the pipeline may be committing in this worktree.
  const st = git(dir, ['--no-optional-locks', 'status', '--short'], ctx.env);
  out.push(...(st.stdout + st.stderr).split('\n').filter(Boolean).slice(0, 15));
  const runOut = path.join(logs, 'run.out');
  if (exists(runOut)) out.push('--- run.out (last 5 lines)', ...tailLines(runOut, 5));
  return out;
}

/** Whether `watch --follow` should keep refreshing: there is no record (a run in place), or the run is going on. */
export const stillGoing = (ctx: RunContext, slug: string): boolean => { closeIfGone(ctx, slug); const r = readRecord(ctx.reg, slug); return !r || isRunning(r); };

export type ChangeCount = { changed: number; uncommitted: number; files: string[] } | { error: string };

/** The files <slug>'s pipeline changed in its worktree, against the base in its record (else the base of new runs). */
export function runChanges(ctx: RunContext, slug: string, defaultBase?: () => string): ChangeCount & { worktree?: string } {
  const rec = readRecord(ctx.reg, slug);
  const wt = runWorktree(ctx, slug);
  if (!wt) return { error: rec ? `Worktree for ${slug} is gone` : `No pipeline for ${slug}` };
  const base = rec?.base || (defaultBase ? defaultBase() : pickBase(ctx));
  const c = worktreeChanges(wt, base);
  return { worktree: wt, changed: c.files.length, uncommitted: c.uncommitted, files: c.files };
}

/** The counts of every recorded run (or of <slugs>) in one answer, for a monitor watching several pipelines. */
export function allChanges(ctx: RunContext, slugs: string[] = []): Record<string, { changed: number; uncommitted: number } | { error: string }> {
  let base: string | undefined;
  const lazyBase = () => (base ??= pickBase(ctx));
  const runs: Record<string, { changed: number; uncommitted: number } | { error: string }> = {};
  for (const slug of slugs.length ? slugs : projectSlugs(ctx)) {
    const c = runChanges(ctx, slug, lazyBase);
    runs[slug] = 'error' in c ? { error: c.error } : { changed: c.changed, uncommitted: c.uncommitted };
  }
  return runs;
}
