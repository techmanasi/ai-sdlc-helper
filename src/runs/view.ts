// What a monitor (the web app, later the plugin's pane) shows of the board and of one run, read from the run's files:
// its record, status.json, run.out, questions.md, logs/permissions.json, tests.json and stage-files.json. Nothing here
// writes, except answerQuestions.
import { testCounts, type TestCounts } from '../runners/types.js';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from '../trace.js';
import { exists } from '../util.js';
import { resolve as resolveConfig } from '../config/settings.js';
import { backlogItems, type BacklogItem } from '../backlog/index.js';
import { isProtected, loadState, ruleFor, type Ask } from '../permissions/index.js';
import { readRunOptions } from './options.js';
import { alive, readRecord, runState, type RunRecord } from './records.js';
import { liveBranch, projectSlugs, readCheckpoint, runChanges, runWorktree, type RunContext } from './index.js';
import { moveReasonText, type WaitLine } from '../pipeline/status.js';
import { ciSummaryOf, getPrFromBrief, getPrStatusCached, keepPrStatusIn, PR_STATUS_FILE, prCommentsEmpty, prPollOptions, syncPrStatus, type CiState, type PrRead } from '../pipeline/finalise.js';
import { appendRound, readRounds, type Round } from '../pipeline/observe.js';
import { runTimeline, type StageStatus, type Timeline, type UsageTotals } from './timeline.js';
import { pricesNow } from '../models/prices.js';
import { PLANNED_STEPS, recordedStep, type StepId } from '../pipeline/steps.js';
import { stageRecoveryHint, type StageRecovery } from '../pipeline/hints.js';
import { Git } from '../pipeline/git.js';
import type { ReviewRound as ReviewRoundView } from '../pipeline/review-gate.js';
import { commonDirOf, stampOf, worktreeInputs } from '../gitdir.js';
import { withAnswerLines } from '../pipeline/questions.js';
import { redPattern } from '../pipeline/stages.js';
import { cleanMergedRunBrief } from './completed.js';
import { readRunDoc } from './run-docs.js';
import { readHandoff } from '../pipeline/handoff.js';
import { recentNotices, type Notice } from './notices.js';
import { discardableStage } from './discardable.js';

/** `ready`: nothing runs and the last stage was discarded, so the run waits to retry it (see discardStage). */
export type ViewState = 'not started' | 'running' | 'paused' | 'done' | 'failed' | 'interrupted' | 'stopped' | 'refused' | 'ready';

/** One question of questions.md: "### Q<n>: <title>", a body, "**Suggested:** ...", "**Answer:** ...". */
export interface Question { n: number; title: string; body: string; suggested: string; answer: string }

export type { TestCounts } from '../runners/types.js';

export interface RunView {
  slug: string;
  state: ViewState;
  /** The stage status.json names (Spec, Plan, Red tests, Implement, Test repair, Review, Finalise), '' before the first. */
  stage: string;
  agent: string;
  model: string;
  effort: string;
  models: Record<string, { model: string; effort: string; harness?: string; harnessModel?: string }>;
  attempt: string;
  /** Why a running run waits, for example a usage limit; '' otherwise. */
  note: string;
  /** Structured wait from status.json; absent when the run is not waiting on a recorded reason. */
  wait?: WaitLine;
  agentStarted: string;
  /** What the stage is doing now (step i of n); absent when status.json carries none or it is malformed. */
  /** The step the stage reached: its id (src/pipeline/steps.ts) and detail; `label` only for a step this version does not know. */
  step?: { i: number; n: number; id: string; detail?: string; label?: string; started: string };
  runStarted: string;
  updated: string;
  record: Partial<RunRecord> | null;
  /** The folder holding the run's files: its worktree, else the main working tree for a run started in place. */
  dir: string | null;
  worktree: string | null;
  branch: string;
  /** Set when the run moved to a new branch because its first one could not be pushed. */
  movedFrom?: { branch: string; reason: string; reasonText: string; pr?: string; at: string };
  base: string;
  /** Why a start was refused or a run could not begin. */
  message: string;
  questions: Question[];
  /** Refused actions waiting for Allow or Deny. */
  permissions: Ask[];
  /** Previously denied actions that may be allowed or re-decided. */
  deniedPermissions: Ask[];
  tests: TestCounts | null;
  stageFiles: Record<string, string[]>;
  changes: { changed: number; uncommitted: number; files: string[] } | null;
  /** The last lines of run.out. */
  tail: string[];
  /** The item's files, from its folder: brief.md, specs-1.md, logs/run.out … */
  docs: string[];
  /** The command that brings a discarded branch back, '' when none was discarded. */
  discarded: string;
  /** The stage a stage discard took back, while the run is `ready` to retry it; else null. */
  discardedStage: { stage: string; at: string } | null;
  /** The stage Discard may take back now (see discardableStage): the stage the run is at, or after a discard the last one that ran; '' for none. */
  discardable: string;
  /** The --from value that resumes the run where it stopped ('' for the start). */
  resumeFrom: string;
  /** logs/handoff.json: the pipeline's finding and the user's instruction for the stage the run resumes at; null when none. */
  handoff: { to: string; finding?: { from: string; reason: string }; user?: { note: string; at: string } } | null;
  /** The short sha of the red-tests commit on the run's branch, '' when there is none (Plan and Red tests are refused once it exists). */
  redCommit: string;
  /** How old the git facts (changes, redCommit, PR state) are in ms; null when they were just read or not asked for. */
  gitAgeMs: number | null;
  createPr?: boolean;
  /** The run's saved auto-accept choice; absent when none was made. */
  autoAccept?: boolean;
  /** The agent, model and effort chosen for this run, which every start of it uses. */
  choices?: Record<string, string>;
  /** Why the saved choices could not be read. */
  optionsError?: string;
  pr?: string | null;
  prState?: 'OPEN' | 'MERGED' | 'CLOSED' | null;
  /** Whether the PR is still a draft; null until its status is known. */
  prDraft?: boolean | null;
  /** The CI of the PR, and the names of its failing checks; ciSummary: error lines of the failure (ci-failure.md), when there is one. */
  prCi?: CiState | null;
  prFailing?: string[];
  prConflicts?: 'none' | 'conflicting' | 'unknown' | null;
  ciSummary?: string[];
  hasPrComments?: boolean;
  /** The last start can be undone: what it started from and when. */
  undo?: { from: string; at: string } | null;
  /** The last Resolve conflicts stopped on a failed check and its merged result is kept: "Fix with Implement" can repair it. */
  mergeFix?: boolean;
  testIssues?: string | null;
  /** Each Review round: its verdict, findings (open, fixed or still open) and outcome (logs/review-rounds.json). */
  reviewRounds?: ReviewRoundView[];
  recovery?: StageRecovery | null;
  /** What each agent round did (logs/attempts.jsonl), with its warnings; empty before the first round. */
  attempts: Round[];
  /** Stages and steps with their times, usage and cost per stage, and the red-test lock (logs/attempts.jsonl); absent when there is no file. */
  timeline?: Timeline;
  /** The step ids each stage runs, by stage name, so a stage that has not started can show what it will do. */
  stepPlan: Record<string, readonly StepId[]>;
  /** CI full-suite gate status; null unless tests.fullSuite is "ci". */
  ci?: CiView | null;
}

/** The timeline of every start of the item: tolerant of a missing file, a half-written last line and malformed lines. */
function timelineOf(logs: string): { timeline?: Timeline } {
  let text: string;
  try { text = fs.readFileSync(path.join(logs, 'attempts.jsonl'), 'utf8'); } catch { return {}; }
  const rows: unknown[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line)); } catch { /* half-written or malformed */ }
  }
  return { timeline: runTimeline(rows, undefined, pricesNow()) };
}

export interface CiView {
  enabled: boolean;
  state: string;
  pr: string | null;
  prDraft: boolean;
  reason?: string;
  failingChecks: string[];
  warnings: string[];
  /** The commit the state belongs to, when known. */
  sha?: string;
  /** The GitHub Actions run on that commit, once CI started one. */
  runUrl?: string;
}

function ciView(root: string, env: NodeJS.ProcessEnv, status: any, brief: string | null): CiView | null {
  const c = status && typeof status === 'object' ? status.ci : null;
  if (!c || typeof c !== 'object') return null;
  let mode: string = 'local';
  try {
    const r = resolveConfig(root, { env });
    mode = r.config ? r.config.tests.fullSuite : String(env.SDLC_FULL_SUITE || readJson(path.join(root, 'sdlc.config.json'))?.tests?.fullSuite || 'local');
  } catch { /* keep local */ }
  if (mode !== 'ci') return null;
  const strs = (v: unknown): string[] => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  return {
    enabled: c.enabled !== false,
    state: typeof c.state === 'string' ? c.state : 'waiting',
    pr: typeof c.pr === 'string' ? c.pr : (brief ? getPrFromBrief(brief) : null),
    prDraft: c.prDraft === true,
    ...(typeof c.reason === 'string' ? { reason: c.reason } : {}),
    failingChecks: strs(c.failingChecks),
    warnings: strs(c.warnings),
    ...(typeof c.sha === 'string' && c.sha ? { sha: c.sha } : {}),
    ...(typeof c.runUrl === 'string' && /^https:\/\//.test(c.runUrl) ? { runUrl: c.runUrl } : {}),
  };
}

const readText = (file: string): string | null => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };
const readJson = (file: string): any => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

/** The questions of a questions.md text, in file order. */
export function parseQuestions(text: string): Question[] {
  const out: Question[] = [];
  let q: Question | null = null;
  let part: 'body' | 'suggested' | 'answer' = 'body';
  const add = (field: 'body' | 'suggested' | 'answer', line: string) => { if (q && line.trim()) q[field] = `${q[field]} ${line.trim()}`.trim(); };
  for (const line of text.split(/\r?\n/)) {
    const head = line.match(/^### Q(\d+):\s*(.*)$/);
    if (head) {
      q = { n: Number(head[1]), title: head[2].trim(), body: '', suggested: '', answer: '' };
      out.push(q);
      part = 'body';
    } else if (/^\*\*Suggested:\*\*/.test(line)) {
      part = 'suggested';
      add(part, line.replace(/^\*\*Suggested:\*\*/, ''));
    } else if (/^\*\*Answer:\*\*/.test(line)) {
      part = 'answer';
      add(part, line.replace(/^\*\*Answer:\*\*/, ''));
    } else if (part !== 'answer') {
      add(part, line);
    }
  }
  return out;
}

/** The Answer line of an accepted suggestion: the suggestion itself, then the user's additional input if any. */
export function acceptedAnswer(suggested: string, extra: string): string {
  const base = suggested.trim() ? `Accepted the suggestion: ${suggested.trim()}` : 'accept';
  const more = extra.trim();
  return more ? `${base} Additional input: ${more}` : base;
}

/**
 * Puts each answer on its question's "**Answer:**" line (an answer is one line: newlines become spaces; an empty one
 * keeps what the line had). Returns how many questions there are and how many now have an answer. Throws when the file
 * is missing or a number names no question. A question in `accepted` takes its Suggested text as the answer: the line
 * then states the suggestion, followed by whatever the user typed as "Additional input".
 */
export function answerQuestions(file: string, answers: Record<string, string>, accepted: number[] = []): { total: number; answered: number } {
  const text = readText(file);
  if (text === null) throw new Error(`no questions to answer: ${file} is missing`);
  const withLines = withAnswerLines(text);
  const parsed = parseQuestions(withLines);
  const numbers = new Set(parsed.map(q => q.n));
  for (const k of [...Object.keys(answers), ...accepted.map(String)]) if (!numbers.has(Number(k))) throw new Error(`there is no question ${k}`);
  const suggestedOf = new Map(parsed.map(q => [q.n, q.suggested]));
  let n = 0;
  const lines = withLines.split('\n').map(line => {
    const head = line.match(/^### Q(\d+):/);
    if (head) n = Number(head[1]);
    const typed = (answers[String(n)] ?? '').replace(/\s*\r?\n\s*/g, ' ').trim();
    const a = accepted.includes(n) ? acceptedAnswer(suggestedOf.get(n) ?? '', typed) : typed;
    return /^\*\*Answer:\*\*/.test(line) && a ? `**Answer:** ${a}` : line;
  });
  fs.writeFileSync(file, lines.join('\n'));
  // When each question was answered, beside the run's other rows (logs/ next to questions.md); a failed write is kept in errors.log.
  const at = new Date().toISOString();
  for (const k of Object.keys(answers)) {
    if ((answers[k] ?? '').trim()) appendRound(path.join(path.dirname(file), 'logs'), { kind: 'answered', at, n: Number(k) });
  }
  const after = parseQuestions(lines.join('\n'));
  return { total: after.length, answered: after.filter(q => q.answer).length };
}

/** The stage a run resumes at: Plan and Red tests at their own stage, Test repair if claims exist, else Implement. */
export function resumeStage(stage: string, hasTestIssues = false): string {
  if (stage === 'Resolve conflicts' || stage === 'resolve-conflicts') return 'resolve-conflicts';
  if (stage === 'Finalise' || stage === 'finalise') return 'finalise';
  if (stage === 'Review' || stage === 'review') return 'review';
  if (stage === 'Test repair' || stage === 'test-repair') return hasTestIssues === true ? 'test-repair' : 'implement';
  if (stage === 'Implement' || stage === 'implement') return 'implement';
  return stage === 'Plan' || stage === 'plan' ? 'plan' : stage === 'Red tests' || stage === 'red-tests' ? 'red-tests' : '';
}

const FROM_TO_STAGE: Record<string, string> = {
  spec: 'Spec',
  plan: 'Plan',
  'red-tests': 'Red tests',
  implement: 'Implement',
  'test-repair': 'Test repair',
  review: 'Review',
  finalise: 'Finalise',
  'resolve-conflicts': 'Resolve conflicts',
};

/** The step from status.json as `{ step }`, or `{}` when it is missing or malformed (an older status file has none). */
export function stepOf(raw: any, stage = ''): { step?: NonNullable<RunView['step']> } {
  if (!raw || typeof raw !== 'object') return {};
  const { i, n, started } = raw;
  const ref = recordedStep(stage, raw);
  if (!Number.isFinite(i) || !Number.isFinite(n) || !ref || typeof started !== 'string') return {};
  return { step: { i, n, started, id: ref.id || '', ...(ref.detail ? { detail: ref.detail } : {}), ...(ref.label ? { label: ref.label } : {}) } };
}

function viewState(rec: Partial<RunRecord> | null, status: any): ViewState {
  // A stage discard writes `ready` after the run's end, so it stands over the stop the record still holds; a run started
  // after the discard (its record is newer) is not ready, even before its pipeline rewrites status.json.
  const at = typeof status?.discarded_stage?.at === 'string' ? status.discarded_stage.at : '';
  const ready = status?.state === 'ready' && (!rec?.started || at >= rec.started);
  if (rec) {
    const rs = runState(rec);
    if (rs === 'running') return rs;
    if (ready) return 'ready';
    if (rs === 'interrupted' || rs === 'stopped') return rs;
    if (rec.exit_code === '0') return 'done';
    if (rec.exit_code === '2') return 'paused';
    return !rec.worktree && rec.message ? 'refused' : 'failed';
  }
  if (!status) return 'not started';
  if (ready) return 'ready';
  if (status.state === 'running') return alive(status.pid, typeof status.pid_start === 'string' && status.pid_start ? status.pid_start : undefined) ? 'running' : 'stopped';
  return ['paused', 'done', 'failed'].includes(status.state) ? status.state : 'failed';
}

/** The last <n> lines of <file>, read from its last 64 KB. */
function tail(file: string, n: number): string[] {
  let fd: number;
  try { fd = fs.openSync(file, 'r'); } catch { return []; }
  try {
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, 64 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').replace(/\n$/, '').split('\n');
    if (len < size) lines.shift(); // the first line may be cut
    return lines.slice(-n);
  } finally { fs.closeSync(fd); }
}

function docFiles(docsDir: string): string[] {
  const list = (rel: string): string[] => {
    let names: fs.Dirent[] = [];
    try { names = fs.readdirSync(path.join(docsDir, rel), { withFileTypes: true }); } catch { return []; }
    return names.filter(d => d.isFile()).map(d => (rel ? `${rel}/${d.name}` : d.name));
  };
  return [...list('').sort(), ...list('logs').sort()];
}

/** The red-tests commit of <slug> in <worktree> ('' when none or git cannot say). */
function redCommitOf(worktree: string, slug: string): string {
  try { return new Git(worktree).findCommit([redPattern(slug)], '%h'); } catch { return ''; }
}

/** The folders a run writes to (the run register, the item folder in its worktree and in the checkout, and its logs) and its run.out. */
export function runPaths(ctx: RunContext, slug: string): { dirs: string[]; out: string | null } {
  const worktree = runWorktree(ctx, slug);
  const inPlace = exists(path.join(ctx.root, ctx.backlogDir, slug, 'logs', 'status.json')) ? ctx.root : null;
  const dir = worktree || inPlace;
  const docsDir = dir ? path.join(dir, ctx.backlogDir, slug) : path.join(ctx.root, ctx.backlogDir, slug);
  const dirs = [ctx.reg, docsDir, path.join(docsDir, 'logs'), path.join(ctx.root, ctx.backlogDir, slug)];
  return { dirs: [...new Set(dirs)].filter(d => exists(d)), out: dir ? path.join(docsDir, 'logs', 'run.out') : null };
}

/** The last <n> lines of a run's run.out ([] when none). */
export function runTail(ctx: RunContext, slug: string, n = 40): string[] {
  const out = runPaths(ctx, slug).out;
  return out ? tail(out, n) : [];
}

/** The parts of a run view: `live` (files only), `tail` (the end of run.out) and `git` (counts, Red tests commit, PR state). */
export type RunPart = 'live' | 'tail' | 'git';
export const RUN_PARTS: readonly RunPart[] = ['live', 'tail', 'git'];

interface GitFacts { changes: RunView['changes']; redCommit: string }
const gitCache = new Map<string, { key: string; at: number; facts: GitFacts }>();
const GIT_TTL_RUNNING_MS = 30_000;

/** Forgets the cached git facts (of one run, or all). */
export function clearGitFacts(worktree?: string, slug?: string): void {
  if (worktree && slug) gitCache.delete(`${worktree}::${slug}`); else gitCache.clear();
}

/** The kept merged result (refs/sdlc-attempt/<branch>) of the last Resolve conflicts, with the branch still where that attempt started. */
function mergeFixKept(worktree: string | null, branch: string, logs: string): boolean {
  if (!worktree || !fs.existsSync(worktree)) return false;
  try {
    const rec = JSON.parse(fs.readFileSync(path.join(logs, 'resolve-conflicts.json'), 'utf8')) as { before?: string };
    const git = (...a: string[]) => spawnSync('git', ['-C', worktree, ...a], { encoding: 'utf8' });
    return git('rev-parse', '--verify', '-q', `refs/sdlc-attempt/${branch}`).status === 0 && !!rec.before && git('rev-parse', 'HEAD').stdout.trim() === rec.before;
  } catch { return false; }
}

/**
 * The git facts of a run from the cache, read again when the run's stage, attempt or state changed (the key), when a
 * running run's facts are older than 30 s, or when <refresh> is set. Returns the facts and their age (null: just read).
 */
function gitFactsOf(ctx: RunContext, slug: string, worktree: string, key: string, running: boolean, refresh: boolean, maxAgeMs?: number): { facts: GitFacts; ageMs: number | null } {
  const id = `${worktree}::${slug}`;
  const hit = gitCache.get(id);
  const now = Date.now();
  const limit = running ? Math.min(GIT_TTL_RUNNING_MS, maxAgeMs ?? Infinity) : maxAgeMs ?? Infinity;
  if (hit && !refresh && hit.key === key && now - hit.at < limit) return { facts: hit.facts, ageMs: now - hit.at };
  const c = runChanges(ctx, slug);
  const facts: GitFacts = { changes: 'error' in c ? null : { changed: c.changed, uncommitted: c.uncommitted, files: c.files }, redCommit: redCommitOf(worktree, slug) };
  gitCache.set(id, { key, at: now, facts });
  return { facts, ageMs: null };
}

/** Everything the run screen shows of <slug>; `changes: false` skips the git calls that count its files. */
export function runView(ctx: RunContext, slug: string, opts: {
  changes?: boolean; tailLines?: number; checkPr?: boolean;
  /** Which parts to build (default: all). Without `git` no git command runs and no PR is asked for. */
  parts?: readonly RunPart[];
  /** Take the git facts from the per-run cache (the web run route); a stage, attempt or state change reads them again. */
  cacheGit?: boolean;
  /** With cacheGit: read the git facts again now. */
  refresh?: boolean;
  /** With cacheGit: read the git facts again when they are older than this, also for a run that is not running (the board). */
  gitMaxAgeMs?: number;
} = {}): RunView {
  keepPrStatusIn(ctx.root, path.join(ctx.reg, PR_STATUS_FILE));
  const want = (part: RunPart): boolean => !opts.parts || opts.parts.includes(part);
  const rec = readRecord(ctx.reg, slug);
  const worktree = runWorktree(ctx, slug);
  const inPlace = exists(path.join(ctx.root, ctx.backlogDir, slug, 'logs', 'status.json')) ? ctx.root : null;
  const dir = worktree || inPlace;
  const docsDir = dir ? path.join(dir, ctx.backlogDir, slug) : path.join(ctx.root, ctx.backlogDir, slug);
  const logs = path.join(docsDir, 'logs');
  // Sync PR's files: the run's checkout's copy, else (no checkout) what its branch holds, else the main checkout's.
  const runDoc = (file: string): string | null => (dir ? readText(path.join(docsDir, file)) : readRunDoc(ctx, slug, file));
  const status = dir ? readJson(path.join(logs, 'status.json')) : null;
  const s = status && typeof status === 'object' ? status : {};
  const questions = parseQuestions(readText(path.join(docsDir, 'questions.md')) || '');
  const permState = dir ? loadState(path.join(logs, 'permissions.json')) : null;
  const stageFiles = readJson(path.join(logs, 'stage-files.json'));
  let changes: RunView['changes'] = null;
  let redCommit = '';
  let gitAgeMs: number | null = null;
  const stageNow = typeof s.stage === 'string' ? s.stage : '';
  const stateNow = viewState(rec, status);
  // A moved run's status.json names its branch; the record may still hold the first one.
  const branchNow = (typeof s.branch === 'string' && s.branch) || liveBranch(ctx, slug, rec);
  const mv = s.moved_from && typeof s.moved_from === 'object' ? s.moved_from : null;
  const movedFrom = mv && typeof mv.branch === 'string' ? {
    branch: mv.branch, reason: String(mv.reason || ''), reasonText: typeof mv.reason_text === 'string' && mv.reason_text ? mv.reason_text : moveReasonText(String(mv.reason || '')),
    ...(typeof mv.pr === 'string' ? { pr: mv.pr } : {}), at: String(mv.at || ''),
  } : undefined;
  if (want('git') && worktree) {
    if (opts.cacheGit) {
      let key = `${stateNow}|${stageNow}|${s.attempt || ''}|${rec?.finished || ''}`;
      // A run that is not running changes its commits or staged files only through its git files, so those are the key.
      if (stateNow !== 'running') key += `|${stampOf(worktreeInputs(worktree, commonDirOf(ctx.root), branchNow))}`;
      const g = gitFactsOf(ctx, slug, worktree, key, stateNow === 'running', opts.refresh === true, opts.gitMaxAgeMs);
      redCommit = g.facts.redCommit;
      gitAgeMs = g.ageMs;
      if (opts.changes !== false) changes = g.facts.changes;
    } else {
      if (opts.changes !== false) {
        const c = runChanges(ctx, slug);
        if (!('error' in c)) changes = { changed: c.changed, uncommitted: c.uncommitted, files: c.files };
      }
      redCommit = redCommitOf(worktree, slug);
    }
  }
  const discarded = (readText(path.join(ctx.reg, `${slug}.discarded`)) || '').trim();
  const rawStage = typeof s.stage === 'string' ? s.stage : '';
  // The state was worked out above; working it out again would ask `ps` a second time for a running run.
  const state = stateNow;
  const stage = rawStage || (state === 'running' ? (FROM_TO_STAGE[rec?.from || 'spec'] || 'Spec') : '');
  return {
    slug,
    state,
    stage,
    agent: s.agent || '',
    model: s.model || '',
    effort: s.effort || '',
    models: s.models && typeof s.models === 'object' ? s.models : {},
    attempt: s.attempt || '',
    note: s.note || '',
    // Only a structured record makes the wait panel: a note's free text is never treated as proof of a wait.
    wait: (() => {
      const w = s.wait;
      if (!w || typeof w !== 'object' || w.reason !== 'usage-limit' || typeof w.since !== 'string') return undefined;
      return { reason: 'usage-limit' as const, since: w.since, ...(typeof w.until === 'string' ? { until: w.until } : {}) };
    })(),
    agentStarted: s.agent_started || '',
    ...stepOf(s.step, typeof s.stage === 'string' ? s.stage : ''),
    runStarted: s.run_started || '',
    updated: s.updated || rec?.finished || rec?.started || '',
    record: rec,
    dir,
    worktree,
    branch: branchNow,
    ...(movedFrom ? { movedFrom } : {}),
    base: rec?.base || '',
    message: rec?.message || '',
    questions,
    permissions: permState ? permState.pending : [],
    deniedPermissions: permState ? permState.denied.map(d => ({
      stage: d.stage || '',
      tool: d.tool,
      detail: d.detail,
      rule: d.rule || ruleFor(d.tool, { command: d.detail }, dir || ctx.root, permState.allow),
      protected: typeof d.protected === 'boolean' ? d.protected : isProtected(d.tool, d.detail),
    })) : [],
    tests: dir ? testCounts(readJson(path.join(logs, 'tests.json'))) : null,
    stageFiles: stageFiles && stageFiles.stages && typeof stageFiles.stages === 'object' ? stageFiles.stages : {},
    changes,
    tail: dir && want('tail') ? tail(path.join(logs, 'run.out'), opts.tailLines ?? 40) : [],
    docs: docFiles(docsDir),
    discarded,
    discardable: state === 'running' ? '' : discardableStage({ state, stage }, stageFiles && typeof stageFiles.stages === 'object' ? stageFiles.stages : null),
    discardedStage: state === 'ready' && s.discarded_stage && typeof s.discarded_stage.stage === 'string'
      ? { stage: s.discarded_stage.stage, at: String(s.discarded_stage.at || '') } : null,
    redCommit,
    gitAgeMs,
    // Where the stop said the run resumes, when it named one; else from the stage it stopped at.
    resumeFrom: typeof s.resume_from === 'string' && s.resume_from && s.state !== 'running' ? s.resume_from : resumeStage(stage, exists(path.join(docsDir, 'test-issues.md'))),
    handoff: (() => { const h = dir ? readHandoff({ root: logs, log: '.' }) : null; return h ? { to: h.to, ...(h.finding ? { finding: { from: h.finding.from, reason: h.finding.reason } } : {}), ...(h.user ? { user: h.user } : {}) } : null; })(),
    reviewRounds: (() => { const r = readJson(path.join(logs, 'review-rounds.json')); return Array.isArray(r) ? r as ReviewRoundView[] : []; })(),
    testIssues: exists(path.join(docsDir, 'test-issues.md')) ? readText(path.join(docsDir, 'test-issues.md')) : null,
    ...(() => {
      try { return readRunOptions(ctx.reg, slug); } catch (e) { return { optionsError: (e as Error).message }; }
    })(),
    createPr: (() => {
      const optFile = path.join(logs, 'finalise-options.json');
      if (fs.existsSync(optFile)) {
        try { return JSON.parse(fs.readFileSync(optFile, 'utf8')).createPr === true; } catch { /* ignore */ }
      }
      return false;
    })(),
    ...(() => {
      // The run commits its link in its own brief; the status names the draft PR CI opened, the record one created from the
      // Completed page once no checkout of the branch was left; the main checkout's brief has it once merged and pulled.
      const p = getPrFromBrief(readText(path.join(docsDir, 'brief.md')) || '')
        || (typeof status?.ci?.pr === 'string' && status.ci.pr ? status.ci.pr as string : null)
        || (typeof rec?.pr === 'string' && rec.pr ? rec.pr : null)
        || getPrFromBrief(readText(path.join(ctx.root, ctx.backlogDir, slug, 'brief.md')) || '');
      if (opts.checkPr === false || !want('git') || (!p && state !== 'done' && stage.toLowerCase() !== 'finalise' && stage !== 'Resolve conflicts')) {
        return {
          pr: p || null,
          prState: null,
          prDraft: null,
          prCi: null,
          prFailing: [],
          prConflicts: null,
        };
      }
      const b = branchNow;
      // Never waits for gh: the last known status, refreshed in the background (a cold cache shows it on the next load).
      const st = getPrStatusCached(ctx.root, p || b, ctx.env, prPollOptions(ctx.env)).status;
      return {
        pr: p || (st ? st.url : null),
        prState: st ? st.state : null,
        prDraft: st?.isDraft ?? null,
        prCi: st?.ci ?? null,
        prFailing: st?.failing ?? [],
        prConflicts: st?.conflicts ?? null,
      };
    })(),
    ci: ciView(ctx.root, ctx.env, status, readText(path.join(docsDir, 'brief.md'))),
    hasPrComments: (() => { const t = runDoc('pr-comments.md'); return t !== null && !prCommentsEmpty(t); })(),
    undo: (() => { const c = readCheckpoint(ctx, slug); return c ? { from: c.from, at: c.at } : null; })(),
    mergeFix: stage === 'Resolve conflicts' && ['failed', 'paused'].includes(state) ? mergeFixKept(worktree, branchNow, logs) : false,
    ciSummary: ciSummaryOf(runDoc('ci-failure.md') || ''),
    // A round still marked running when the run is not running it (or runs another agent) was cut short.
    attempts: readRounds(logs).map(r => (r.running && !(state === 'running' && (s.agent || '') === r.agent) ? { ...r, running: false, warnings: [...r.warnings, 'the round did not finish: the run stopped'] } : r)),
    ...timelineOf(logs),
    stepPlan: PLANNED_STEPS,
    recovery: ['paused', 'failed', 'refused', 'stopped', 'interrupted'].includes(state)
      ? stageRecoveryHint({
          slug,
          stage,
          state,
          exitCode: rec?.exit_code ? Number(rec.exit_code) : undefined,
          docsDir,
          runOut: dir ? tail(path.join(logs, 'run.out'), 40) : [],
          questions,
          permissions: permState ? permState.pending : [],
          hasTestIssues: exists(path.join(docsDir, 'test-issues.md')),
          resumeFrom: typeof s.resume_from === 'string' && s.resume_from ? s.resume_from : undefined,
        })
      : null,
  };
}

/** One card of the board: a run in short. */
export type RunCard = Pick<RunView, 'slug' | 'state' | 'stage' | 'agent' | 'model' | 'effort' | 'attempt' | 'note' | 'updated' | 'message' | 'tests' | 'branch'> & {
  questions: number;
  permissions: number;
  deniedPermissions?: number;
  changes: { changed: number; uncommitted: number } | null;
  /** The pull request of a finished run, as last read from GitHub (once an hour, or when the user syncs it); null for a run that is not done. */
  pullRequest: PrCard | null;
  /** Tokens, time and cost of every start of the item so far (the run page's "Whole run"); null before any agent round. */
  usage: UsageTotals | null;
  /** Where each stage that began stands (started, completed, failed, paused, stopped) and when, oldest first: the board strip reads it, not the order of the stages. */
  stages: Array<{ stage: string; status: StageStatus; started: string; ended: string | null }>;
  /** Who ended an interrupted or stopped run, as its record says; absent when the record does not say. */
  stoppedBy?: 'you' | 'signal' | 'gone';
};

export interface PrCard {
  url: string | null;
  /** Null until the first check answers (or when the check failed and nothing was known). */
  state: 'OPEN' | 'MERGED' | 'CLOSED' | null;
  number?: number;
  /** The PR is still a draft (sync can offer to mark it ready for review). */
  isDraft: boolean;
  /** When GitHub was last asked, ISO time; null before the first answer. */
  checkedAt: string | null;
  /** The last check failed. */
  failed: boolean;
  /** The CI of the PR: null before it is known; 'none' when the PR has no checks. */
  ci: CiState | null;
  /** The names of the failing checks. */
  failing: string[];
  /** Whether the branch conflicts with its base; null before it is known. */
  conflicts: 'none' | 'conflicting' | 'unknown' | null;
}

const prCard = (url: string | null, r: PrRead): PrCard => ({
  url: r.status?.url || url,
  state: r.status ? r.status.state : null,
  ...(r.status?.number ? { number: r.status.number } : {}),
  isDraft: Boolean(r.status?.isDraft),
  checkedAt: r.ageMs === null ? null : new Date(Date.now() - r.ageMs).toISOString(),
  failed: Boolean(r.failed),
  ci: r.status?.ci ?? null,
  failing: r.status?.failing ?? [],
  conflicts: r.status?.conflicts ?? null,
});

/** The key GitHub is asked about for a run: the PR link in its brief, else its branch. */
function prKeyOf(ctx: RunContext, slug: string, v: Pick<RunView, 'pr' | 'branch'>): string {
  return v.pr || v.branch || `${ctx.branchPrefix}${slug}`;
}

/** Asks GitHub about the pull request of <slug> now (the "Sync PR status" button) and answers it as the board card shows it. */
export async function syncRunPr(ctx: RunContext, slug: string): Promise<PrCard> {
  const v = runView(ctx, slug, { changes: false, tailLines: 0, checkPr: false });
  return prCard(v.pr || null, await syncPrStatus(ctx.root, prKeyOf(ctx, slug, v), ctx.env));
}

export interface BoardView {
  /** The backlog items, null when the project has no backlog index. */
  items: BacklogItem[] | null;
  runs: RunCard[];
  maxParallel: number;
  running: number;
  /** What the brief cleanups said lately (see addNotice); absent when there is none. */
  notices?: Notice[];
}

/** The files of a run's logs folder that a board card is made from; everything else there (run.out, agents' logs) is left alone. */
const BOARD_LOG_FILES = ['status.json', 'permissions.json', 'stage-files.json', 'tests.json', 'finalise-options.json', 'attempts.jsonl', 'resolve-conflicts.json'];
const BOARD_ITEM_FILES = ['brief.md', 'questions.md', 'test-issues.md', 'pr-comments.md', 'ci-failure.md'];

/**
 * What the board is made from: the folders to watch for a change, and the files whose modification time and size
 * make its fingerprint (see web/server/board-watch.ts). No git call and no file is read: folders are listed, no more.
 */
export function boardInputs(ctx: RunContext): { folders: string[]; files: string[] } {
  const backlog = path.join(ctx.root, ctx.backlogDir);
  // The project's own folder is watched for one file only, its settings (see boardIgnores).
  const folders = new Set<string>([ctx.reg, backlog, ctx.root]);
  const files = new Set<string>([ctx.reg, backlog, path.join(backlog, 'index.md'), path.join(ctx.root, 'sdlc.config.json'), path.join(ctx.reg, PR_STATUS_FILE)]);
  let items: string[] = [];
  try { items = fs.readdirSync(backlog, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name); } catch { /* no backlog */ }
  for (const item of items) { folders.add(path.join(backlog, item)); files.add(path.join(backlog, item, 'brief.md')); }
  for (const slug of projectSlugs(ctx, { keep: true })) {
    files.add(path.join(ctx.reg, `${slug}.json`));
    files.add(path.join(ctx.reg, `${slug}.discarded`));
    const worktree = runWorktree(ctx, slug);
    for (const dir of new Set([worktree, ctx.root])) {
      if (!dir) continue;
      const docs = path.join(dir, ctx.backlogDir, slug);
      folders.add(docs);
      folders.add(path.join(docs, 'logs'));
      for (const f of BOARD_ITEM_FILES) files.add(path.join(docs, f));
      for (const f of BOARD_LOG_FILES) files.add(path.join(docs, 'logs', f));
    }
  }
  // Folders that do not exist yet are named too: the watcher waits for them (see web/server/board-watch.ts).
  return { folders: [...folders], files: [...files] };
}

/** Whether a change to <file> in <dir> cannot change the board: temporary and heartbeat files, and in a logs folder anything a card does not read. */
export function boardIgnores(dir: string, file: string, root?: string): boolean {
  if (file.endsWith('.tmp') || file.endsWith('.live.json')) return true;
  if (root && dir === root) return file !== 'sdlc.config.json';
  return path.basename(dir) === 'logs' && !BOARD_LOG_FILES.includes(file);
}

/**
 * How old a card's file counts and Red tests commit may be for a run that is not running: they are read again when
 * the run's git files change (a commit, a staged file) and otherwise every 10 minutes, which is how long an edit that
 * is neither staged nor committed in a finished run's working tree can go unseen on the board. A running run: 30 s.
 */
export const BOARD_GIT_MAX_AGE_MS = 600_000;

/**
 * The board: the backlog and a card for every run of this checkout (see projectSlugs). A card takes its git facts from
 * the cache the run page uses, so a board read of runs that did not move runs no git command for them.
 */
export function boardView(ctx: RunContext, opts: { changes?: boolean } = {}): BoardView {
  keepPrStatusIn(ctx.root, path.join(ctx.reg, PR_STATUS_FILE));
  const backlog = backlogItems({ root: ctx.root, backlogDir: ctx.backlogDir, branchPrefix: ctx.branchPrefix }, { keepBranches: true });
  const runPrs = new Map<string, string>();
  const runs = projectSlugs(ctx, { keep: true }).map((slug): RunCard => {
    const v = runView(ctx, slug, { changes: opts.changes, tailLines: 0, checkPr: false, parts: ['live', 'git'], cacheGit: true, gitMaxAgeMs: BOARD_GIT_MAX_AGE_MS });
    if (v.pr || v.ci?.pr) runPrs.set(slug, (v.pr || v.ci?.pr)!);
    const pr = v.state === 'done' ? getPrStatusCached(ctx.root, prKeyOf(ctx, slug, v), ctx.env, prPollOptions(ctx.env)) : null;
    // Merged: the pull request link in the main checkout's brief goes (no git call for a brief already looked at).
    if (pr?.status?.state === 'MERGED') cleanMergedRunBrief(ctx, slug, v.record, pr.status.url);
    return {
      slug, state: v.state, stage: v.stage, agent: v.agent, model: v.model, effort: v.effort, attempt: v.attempt, note: v.note, updated: v.updated,
      message: v.message, tests: v.tests, branch: v.branch, questions: v.questions.length, permissions: v.permissions.length,
      deniedPermissions: v.deniedPermissions.length,
      changes: v.changes && { changed: v.changes.changed, uncommitted: v.changes.uncommitted },
      // Never waits for gh: the last known status, asked again at most once an hour (a cold cache fills within a poll).
      pullRequest: pr ? prCard(v.pr || null, pr) : null,
      usage: v.timeline?.usage ?? null,
      stages: (v.timeline?.stages ?? []).map(t => ({ stage: t.stage, status: t.status, started: t.started, ended: t.ended })),
      ...(v.record?.stoppedBy ? { stoppedBy: v.record.stoppedBy } : {}),
    };
  });
  // A backlog item's PR link: the pipeline commits it on the run's branch and never writes the main checkout, whose brief has
  // it only once the PR is merged and pulled (or an older one: a moved run's), so the run's own link comes first.
  const runPr = new Map(runs.map(r => [r.slug, r.pullRequest?.url || runPrs.get(r.slug) || null]));
  const items = backlog ? backlog.items.map(i => { const pr = runPr.get(i.slug); return pr && pr !== i.pr ? { ...i, pr } : i; }) : null;
  const notices = recentNotices(ctx.root);
  return { items, runs, maxParallel: ctx.maxParallel, running: runs.filter(r => r.state === 'running').length, ...(notices.length ? { notices } : {}) };
}
