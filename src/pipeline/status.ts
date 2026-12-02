// The status file: ONE small JSON line, replaced (never appended), so the pane and `watch` read it cheaply.
import fs from 'node:fs';
import path from 'node:path';
import { stamp } from './context.js';
import { appendRound } from './observe.js';
import { STAGE_STEPS, type StepId } from './steps.js';
import { procStart } from '../runs/proc.js';

export type RunState = 'running' | 'done' | 'paused' | 'failed';

/** Why a run waits, from the record that made it wait. `until` is present only when a reset time was read. */
export interface WaitLine { reason: 'usage-limit'; since: string; until?: string }

/** Reads the clock in a usage-limit message ("resets 1:10am (Asia/Dubai)") as an ISO instant, when there is one. */
export function resetUntil(limit: string, now: Date = new Date()): string | undefined {
  const m = /\bresets?\s+(\d{1,2}):(\d{2})\s*(am|pm)?\b/i.exec(limit);
  if (!m) return undefined;
  let hour = Number(m[1]);
  const minute = Number(m[2]);
  const suffix = m[3]?.toLowerCase();
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour > 23 || minute > 59) return undefined;
  if (suffix === 'am' && hour === 12) hour = 0;
  if (suffix === 'pm' && hour < 12) hour += 12;
  const reset = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute, 0, 0);
  // A clock without a date names the next occurrence, not yesterday's.
  if (reset.getTime() <= now.getTime()) reset.setDate(reset.getDate() + 1);
  return reset.toISOString();
}

/** The wait record written while a usage-limit retry is pending; never guessed from free text by the run page. */
export function waitRecord(limit: string, now: Date = new Date()): WaitLine {
  const until = resetUntil(limit, now);
  return { reason: 'usage-limit', since: now.toISOString(), ...(until ? { until } : {}) };
}

/** The signal file a user action writes to end a usage-limit wait; the wait loop reads it every tick. */
export const stopWaitPath = (logDir: string): string => path.join(logDir, 'stop-wait');
export const stopWaitPresent = (logDir: string): boolean => fs.existsSync(stopWaitPath(logDir));
export function clearStopWait(logDir: string): void {
  fs.rmSync(stopWaitPath(logDir), { force: true });
}

/** The signal file "Retry now" writes: the wait loop ends the wait and runs the agent again at once. */
export const retryNowPath = (logDir: string): string => path.join(logDir, 'retry-now');
export const retryNowPresent = (logDir: string): boolean => fs.existsSync(retryNowPath(logDir));
export function clearRetryNow(logDir: string): void {
  fs.rmSync(retryNowPath(logDir), { force: true });
}

/** What a user can ask of a usage-limit wait: end it and pause the run, or end it and retry the agent now. */
export type WaitSignal = 'stop-wait' | 'retry-now';

/** Writes a wait signal into the run's log folder (the web server's Stop waiting and Retry now buttons). */
export function writeWaitSignal(logDir: string, signal: WaitSignal, now: Date = new Date()): void {
  fs.mkdirSync(logDir, { recursive: true });
  fs.writeFileSync(signal === 'stop-wait' ? stopWaitPath(logDir) : retryNowPath(logDir), `${now.toISOString()}\n`);
}

/**
 * One usage-limit wait tick. Checks the stop and retry signals, then sleeps at most 250 ms at a time so a "Stop
 * waiting" or "Retry now" click ends the wait promptly; `sleep` is injected so a test can drive the real loop without
 * clock time. Stop wins when both are there.
 */
export async function waitTick(o: {
  seconds: number;
  sleep: (ms: number) => Promise<void>;
  stopRequested: () => boolean;
  retryRequested?: () => boolean;
  now?: () => number;
}): Promise<'stop' | 'retry' | 'elapsed'> {
  const end = (o.now?.() ?? Date.now()) + Math.max(0, o.seconds * 1000);
  for (;;) {
    if (o.stopRequested()) return 'stop';
    if (o.retryRequested?.()) return 'retry';
    const left = end - (o.now?.() ?? Date.now());
    if (left <= 0) return 'elapsed';
    await o.sleep(Math.min(250, left));
  }
}

export interface StatusLine {
  slug: string;
  state: RunState;
  stage: string;
  agent: string;
  model: string;
  effort: string;
  models: Record<string, { model: string; effort: string; harness?: string; harnessModel?: string }>;
  attempt: string;
  agent_started: string;
  run_started: string;
  updated: string;
  pid: number;
  /** When that process started (see procStart), so a later process with the same pid is not taken for the run; absent when unknown. */
  pid_start?: string;
  /** Why a running run waits, for example "usage limit, resets 1:10am (Asia/Dubai)" (only when SDLC_LIMIT_RETRY is set); empty otherwise. */
  note: string;
  /** Structured reason for the wait; present only while a usage-limit retry is pending. */
  wait?: WaitLine;
  /** The full suite in CI (tests.fullSuite "ci"); absent when the setting is off. */
  ci?: CiStatus;
  /** What the stage is doing now: step i of n, a plain-language label, when it began. Present only while a step runs. */
  step?: StepLine;
  /** Which start of this item this run is (1 for the first), and how the one before ended; absent on old files. */
  run_number?: number;
  previous_run?: PreviousRun;
  /** The branch the run is on when it is not <prefix><slug> (it moved: see branch-move.ts). */
  branch?: string;
  /** Where a stopped run resumes (a FROM key): the stage its stop named, or the stage a stop before the first stage started from; absent otherwise (the stage decides). */
  resume_from?: string;
  moved_from?: MovedFrom;
}

/** Where a run came from when it moved to a new branch, and why. */
/** reason is a code (see moveReasonText in branch-move.ts); reason_text says it in words for the run page. */
export interface MovedFrom { branch: string; reason: string; reason_text?: string; pr?: string | null; at: string }

/** A move's reason in words, for the run page and the pull request. */
export function moveReasonText(kind: string): string {
  switch (kind) {
    case 'pr-closed': return 'its pull request is closed';
    case 'pr-merged': return 'its pull request is merged';
    case 'earlier-run': return "origin's branch holds an earlier run's work";
    case 'diverged': return "origin's branch has other commits that do not combine with this run's without a conflict";
    case 'branch-refused': return 'origin refuses pushes to this branch (a hook or a branch protection rule)';
    case 'push-refused': return 'origin refused the push for a reason the push check does not know';
    case 'branch-deleted': return "its branch on origin was deleted after it had been pushed";
    case 'foreign-branch': return "origin's branch has no commits from this task";
    case 'foreign-commits': return "origin's branch has commits by someone else, which are not brought into a running task";
    case 'checked-out-elsewhere': return 'its branch is checked out in another working tree';
    case 'remote-ahead': return "origin's branch has commits this run does not have";
    default: return kind || 'moved';
  }
}

/** How the start before this one ended, as far as is known. */
export interface PreviousRun { stage?: string; state?: string; at?: string }

/** Where the full suite stands when it runs in CI, for the run page and `watch`. */
export interface CiStatus {
  enabled: boolean;
  /** waiting, running, green, red: side effect, green with warnings, timed out (paused), unavailable: running locally. */
  state: string;
  /** Why CI is unavailable (the run runs the full suite locally). */
  reason?: string;
  /** The PR link. */
  pr?: string | null;
  /** Whether the PR is still a draft (Finalise marks it ready). */
  prDraft?: boolean;
  failingChecks?: string[];
  warnings?: string[];
  /** The commit the state belongs to (the head CI runs, or ran, on). */
  sha?: string;
  /** The GitHub Actions run of that commit, once CI started one: the run screen links "CI" to it. */
  runUrl?: string;
  /** The last commit CI was green on: Finalise waits again only when files outside the task's docs changed since. */
  greenSha?: string;
}

/** The step the stage is in; <key> names it (agent, tests, lint …), so a reader can tell an agent step from the rest. */
/**
 * The step a stage has reached: its id (src/pipeline/steps.ts) and any detail ("2/3 reviewers finished"). The screen
 * makes the words from the id. `label` and `key` are only in files written before the ids.
 */
export interface StepLine { i: number; n: number; id?: string; detail?: string; started: string; label?: string; key?: string }

/** <logDir>/status.json, written with the same fields, order and values as the shell pipeline wrote them. */
export class Status {
  state: RunState = 'running';
  stage = '';
  agent = '';
  model = '';
  effort = '';
  models: StatusLine['models'] = {};
  attempt = '';
  agentStarted = '';
  note = '';
  wait?: WaitLine;
  ci?: CiStatus;
  step: StepLine | null = null;
  runNumber?: number;
  previousRun?: PreviousRun;
  branch?: string;
  movedFrom?: MovedFrom;
  /** Where this run resumes once it stopped: the stage its stop named, or the one it started from when it stopped before any stage. */
  resumeFrom?: string;
  private stepId = '';
  readonly runStarted = stamp();

  /** <history>: the log dir whose attempts.jsonl gets a row for each step; absent means no history. */
  constructor(readonly file: string, readonly slug: string, readonly pid = process.pid, readonly history?: string) {}

  line(): StatusLine {
    const line: StatusLine = {
      slug: this.slug, state: this.state, stage: this.stage, agent: this.agent, model: this.model, effort: this.effort,
      models: this.models, attempt: this.attempt, agent_started: this.agentStarted, run_started: this.runStarted,
      updated: stamp(), pid: this.pid, ...(this.pidStart() ? { pid_start: this.pidStart() } : {}), note: this.note,
      ...(this.wait ? { wait: this.wait } : {}),
      ...(this.ci ? { ci: this.ci } : {}),
    };
    if (this.step) line.step = this.step;
    if (this.runNumber) line.run_number = this.runNumber;
    if (this.branch) line.branch = this.branch;
    if (this.movedFrom) line.moved_from = this.movedFrom;
    if (this.resumeFrom) line.resume_from = this.resumeFrom;
    if (this.previousRun && Object.keys(this.previousRun).length) line.previous_run = this.previousRun;
    return line;
  }

  /**
   * Name the step the stage has reached, by its id. One write at each boundary, no timer: the run screen works out the
   * elapsed time from `started`. Does nothing for a step that is not one of this stage's or the step already shown, and
   * never throws: a banner must not be able to fail a run.
   */
  beginStep(id: StepId, detail = ''): void {
    try {
      const list = STAGE_STEPS[this.stage];
      const at = list ? list.indexOf(id) : -1;
      if (!list || at < 0) return;
      const shown = `${this.stage}/${id}/${detail}`;
      if (this.step && this.stepId === shown) return;
      this.stepId = shown;
      this.step = { i: at + 1, n: list.length, id, ...(detail ? { detail } : {}), started: new Date().toISOString() };
      this.write();
      if (this.history) appendRound(this.history, { kind: 'step', at: stamp(), stage: this.stage, id, ...(detail ? { detail } : {}) });
    } catch { /* best effort */ }
  }

  /**
   * Marks the step on view as ended without passing, with why (for example "could not run: no workflow"). Does nothing
   * when <id> is not the step on view, and never throws.
   */
  failStep(id: StepId, failed: string): void {
    try {
      if (!this.step || this.step.id !== id) return;
      if (this.history) appendRound(this.history, { kind: 'step-end', at: stamp(), stage: this.stage, id, failed });
    } catch { /* best effort */ }
  }

  private started: string | null = null;
  /** This process's start time, asked for once; '' for a pid that is not this process. */
  private pidStart(): string {
    if (this.started === null) this.started = this.pid === process.pid ? procStart(this.pid) : '';
    return this.started;
  }

  write(): void {
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(this.line())}\n`);
    fs.renameSync(tmp, this.file);
  }
}

/** The stage a status file names ('' when there is none): a resume that stops before its first stage keeps the one it had. */
export function previousStage(file: string): string {
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return typeof j.stage === 'string' ? j.stage : ''; } catch { return ''; }
}

/** The state a status file names ('' when there is none): read before this run overwrites it. */
export function previousState(file: string): string {
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return typeof j.state === 'string' ? j.state : ''; } catch { return ''; }
}

/** The final state for an exit code: done (0), paused for answers (2), failed (anything else). */
export const finalState = (code: number): RunState => (code === 0 ? 'done' : code === 2 ? 'paused' : 'failed');

/** The branch and move a status file names (both absent when there is none): read before this run overwrites it. */
export function previousBranch(file: string): { branch?: string; movedFrom?: MovedFrom } {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    const m = j.moved_from;
    return {
      ...(typeof j.branch === 'string' && j.branch ? { branch: j.branch } : {}),
      ...(m && typeof m.branch === 'string' ? { movedFrom: m as MovedFrom } : {}),
    };
  } catch { return {}; }
}
