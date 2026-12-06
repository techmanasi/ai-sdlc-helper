// What every part of a pipeline run shares: the stages, how a run stops, and the run's context.
import { keepError } from './errors.js';
import fs from 'node:fs';
import path from 'node:path';
import type { Config, Layout } from '../config/settings.js';
import type { Keys } from '../testcheck/keys.js';
import type { AgentSpawn } from './agent.js';
import type { StageModel } from './models.js';
import type { Git } from './git.js';
import type { Status } from './status.js';
import type { CiStepResult } from './ci.js';
import type { RoundCause } from './observe.js';

/** The stages a run can start at (FROM), in order. */
export const FROM_STAGES = ['spec', 'plan', 'red-tests', 'implement', 'test-repair', 'review', 'finalise', 'resolve-conflicts'] as const;
export type From = typeof FROM_STAGES[number];

/** The stages that run an agent, each with its own prompt, model and effort. */
export const AGENT_STAGES = ['spec', 'plan', 'red-tests', 'implement', 'test-repair', 'test-audit', 'review', 'review-2', 'review-3', 'review-4', 'review-5', 'review-summary', 'resolve-conflicts', 'resolve-review-1', 'resolve-review-2', 'resolve-review-3', 'resolve-review-4', 'resolve-review-5', 'resolve-judge'] as const;
export type AgentStage = typeof AGENT_STAGES[number];

/** Ends the run with an exit code: 0 done, 1 failed, 2 paused for the developer. What to say was printed already. */
/** <resumeFrom>: the stage the run resumes at when that is not the stage shown (an inline Resolve conflicts stop after Plan resumes at Red tests). */
export class Exit extends Error {
  constructor(readonly code: number, readonly reason?: string, readonly resumeFrom?: From, readonly cause?: RoundCause) { super(`exit ${code}`); }
}

/** A problem with the settings, the models or the prompts: printed on stderr, and the run fails (exit 1). */
export class SetupError extends Error {}

/** Local time as the status file writes it: 2026-10-17T14:05:09. */
export function stamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** Lets the event loop run between long synchronous steps (git chains, test runs). */
export const tick = (): Promise<void> => new Promise(resolve => { setImmediate(resolve); });

export interface Limits {
  /** Implement attempts (MAX_ATTEMPTS, default 4). */
  maxAttempts: number;
  /** Turns per agent (MAX_TURNS, default 40). */
  maxTurns: number;
  /** Tests Test repair may claim (MAX_REPAIR_TESTS, default 3). */
  maxRepairTests: number;
}

/** One pipeline run. Paths named `docs`, `log` and `backlog` are from the root, as the prompts and messages show them. */
export interface Ctx {
  root: string;
  config: Config;
  layout: Layout;
  slug: string;
  from: From;
  fromN: number;
  docs: string;
  log: string;
  backlog: string;
  branch: string;
  /** Set once a fetch of origin failed (the branch sync went on offline): no rewrite or lease push until a fetch succeeds. */
  offline?: boolean;
  /** The environment the agents, tests and commands get: the caller's, without FROM. */
  env: NodeJS.ProcessEnv;
  /** The stage the previous run of this item ended at ('' for none): what a resume refused before its first stage keeps. */
  priorStage?: string;
  /** Which start of this item this run is: 1 for the first. */
  runNumber?: number;
  /** How the start before this one ended, when this is not the first. */
  previousRun?: { stage?: string; state?: string; at?: string };
  /** SDLC_PROVIDER* keys read from the project's .env, for model resolution only (never passed on). */
  envModels: Record<string, string>;
  /** --model and --effort of the run, for every stage. */
  force?: { model?: string; effort?: string };
  /** True while Resolve conflicts runs, and after it stopped the run. */
  stoppedInResolve?: boolean;
  resolvedModels?: Map<AgentStage, StageModel>;
  registryFile: string;
  limits: Limits;
  git: Git;
  keys: Keys;
  status: Status;
  spawnAgent: AgentSpawn;
  signal?: AbortSignal;
  promptsDir: string;
  /** The code search text for {{CODE_SEARCH}}. */
  guide: string;
  /** The tools every stage agent may use (before the developer's grants). */
  allowed: string[];
  /** The command that runs one test file: `<cmd> <file>`. */
  testFileCmd: string;
  /** The GET-only web read for agents ({{FETCH_CMD}}). */
  fetchCmd: string;
  permRepo: string;
  redSha: string;
  lockSha: string;
  /** Extra {{PLACEHOLDER}} values for the prompts of the next agent (the Review round, the findings Red tests must cover). */
  promptExtra?: Record<string, string>;
  /** The note a stop left for this start's first agent ({{HANDOFF}}), until that agent finishes. */
  handoff?: { to: From; from: string; text: string };
  origRedSha: string;
  /** The log of the check that failed last (tests.log or integration.log). */
  failLog: string;
  /** The full suite in CI: whether CI is reachable (undefined until checked after Red tests), and why it is not. */
  ciAvailable?: boolean;
  /** Set when the run moved to a new branch: the branch it left and that branch's pull request. */
  movedFrom?: { branch: string; pr?: string | null; reason?: string };
  ciFallbackReason?: string;
  /** The latest CI result of Implement. */
  ciLastResult?: CiStepResult;
  out(line: string): void;
  err(line: string): void;
}

/** <rel> (from the root) as an absolute path. */
export const at = (ctx: Pick<Ctx, 'root'>, rel: string): string => path.join(ctx.root, rel);

/**
 * Archives <files> (absolute or relative to the root) into <log>/previous/<time>/ instead of deleting them: a run never throws away its logs
 * or its test documents, so a start by mistake loses nothing. Missing files are skipped.
 */
export function setAside(ctx: Pick<Ctx, 'root' | 'log'> & Partial<Pick<Ctx, 'out'>>, files: string[], copy = false): void {
  try {
    const present = files.map(f => path.resolve(ctx.root, f)).filter(f => fs.lstatSync(f, { throwIfNoEntry: false }));
    if (!present.length) return;
    const previous = at(ctx, `${ctx.log}/previous`);
    fs.mkdirSync(previous, { recursive: true });
    const dir = fs.mkdtempSync(path.join(previous, stamp().replace(/[^0-9A-Za-z-]/g, '-') + '-'));
    for (const f of present) {
      const dest = path.join(dir, path.basename(f));
      if (copy) fs.copyFileSync(f, dest, fs.constants.COPYFILE_EXCL);
      else fs.renameSync(f, dest);
    }
  } catch (e) {
    keepError(ctx, 'archive previous run files', String(e));
    const line = `ERROR: could not archive previous run files: ${String(e)}`;
    if (ctx.out) ctx.out(line);
    else process.stderr.write(`${line}\n`);
    throw e;
  }
}

/** Preserve the previous contents before writing a fresh working log or result. */
export function writeRunFile(ctx: Ctx, file: string, text: string): void {
  setAside(ctx, [file]);
  fs.writeFileSync(file, text);
}

/** Prints <line> (stdout) and ends the run with <code>; <resumeFrom> is the stage to resume at, recorded in status.json. */
export function stop(ctx: Pick<Ctx, 'out'>, line: string | null, code = 1, resumeFrom?: From, cause?: RoundCause): never {
  if (line !== null) ctx.out(line);
  throw new Exit(code, line ?? undefined, resumeFrom, cause);
}

/** Ends the run (failed) once it was stopped from outside (a signal). */
export function stopIfAborted(ctx: Pick<Ctx, 'out' | 'signal'>): void {
  if (ctx.signal && ctx.signal.aborted) stop(ctx, 'STOPPED: the run was stopped', 1, undefined, 'stopped');
}
