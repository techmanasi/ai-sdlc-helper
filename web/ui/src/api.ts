import { pageTrace } from './pageTrace.js';
import { errorText } from './errorText.js';
import type { NoticeItem } from './notices.js';

// The server's API, as the app uses it. The shapes mirror the engine's (RunView, BoardView …); the app keeps its own
// copy so the browser build never pulls in Node code.

export type ViewState = 'not started' | 'running' | 'paused' | 'done' | 'failed' | 'interrupted' | 'stopped' | 'refused' | 'ready';
export interface StageSetting { harness?: string; model?: string; effort?: string }
export interface ModelInfo { id: string; name: string; displayName?: string; supportsEffort: boolean; supportedEfforts?: string[]; defaultEffort?: string; providerId?: string; providerName?: string }
export interface SettingsView {
  config: {
    review?: { maxLoops: number };
    agent?: { harness: string; model: string | null; effort: string | null; stages: Record<string, StageSetting> };
    tests?: { retry: boolean | null; maxWorkers: number | 'auto' | null; preliminary?: 'scoped' | 'full' };
    /** Resolved git settings: the prefix is what a new run's branch gets. */
    git?: { branchPrefix?: string; base?: string | null };
  } | null;
  errors: string[]; warnings: string[]; raw: string | null;
  hash: string; overrides: { worktreeBase?: string; maxParallel?: number; boardSilenceSeconds?: number; run?: RunBehaviourSettings }; registered: boolean;
  boardSilenceEnvSeconds?: number | null;
  harnesses: string[]; stages: string[]; efforts: string[];
  /** Harnesses that run one model through several providers: their picker offers a provider filter (absent on an older server). */
  multipleProviderHarnesses?: string[];
  stageDefaults: Record<string, { model: string; effort: string }>;
  models: Record<string, ModelInfo[]>;
  /** Why an agent's models could not be listed (absent on an older server). */
  modelProblems?: Record<string, string>;
  activeRuns: string[];
  /** The agent settings of sdlc.config.json alone, the personal ones alone, and where each effective setting comes from. */
  fileAgent: { harness?: string; model?: string; effort?: string; stages?: Record<string, StageSetting> };
  personalAgent: { harness?: string; model?: string; effort?: string; stages?: Record<string, StageSetting> };
  sources: AgentSources;
  files: { project: string; personal: string };
}
export type Source = 'personal' | 'project';
export interface AgentSources { harness?: Source; model?: Source; effort?: Source; stages: Record<string, { harness?: Source; model?: Source; effort?: Source }> }
/** The run behaviour settings one user saves for a project, and the server's view of them (see src/config/run-behaviour.ts). */
export interface RunBehaviourSettings {
  allowMerged?: boolean;
  autoAccept?: boolean;
  limitRetry?: number;
  limitMaxWait?: number;
  env?: Record<string, string>;
}
export interface RunBehaviourView {
  saved: RunBehaviourSettings | null;
  /** The run-behaviour names the server's own environment sets, name → value: these win over the saved ones. */
  envSet: Record<string, string>;
  registered: boolean;
}
export interface Project { name: string; path: string; registered: boolean }
export interface BacklogItem { status: string; slug: string; type: string | null; priority: string | null; title: string; note: string; hasBrief: boolean }
export interface TestCounts { passed: number; failed: number; skipped: number; total: number }
export interface RunCard {
  slug: string; state: ViewState; stage: string; agent: string; model: string; effort: string; attempt?: string; note: string; updated: string;
  message: string; tests: TestCounts | null; branch: string; questions: number; permissions: number; deniedPermissions?: number;
  changes: { changed: number; uncommitted: number } | null;
  /** The pull request of a finished run, last read from GitHub; null while the run is not done. */
  pullRequest?: PrCard | null;
  /** Tokens, time and cost of the whole run so far; null (or absent from an older server) before any agent round. */
  usage?: UsageTotals | null;
  /** Each stage that began, with how it stands and when (absent from an older server). */
  stages?: Array<{ stage: string; status: StageStatus; started: string; ended: string | null }>;
  /** Who ended an interrupted or stopped run, as its record says (absent when it does not say, or from an older server). */
  stoppedBy?: 'you' | 'signal' | 'gone';
}
export type CiState = 'in progress' | 'passed' | 'failed' | 'none';
export interface PrCard { url: string | null; state: 'OPEN' | 'MERGED' | 'CLOSED' | null; number?: number; isDraft: boolean; checkedAt: string | null; failed: boolean; ci: CiState | null; failing: string[]; conflicts: 'none' | 'conflicting' | 'unknown' | null }
/** What "Sync PR" brings: the PR's state and CI, the number of review comments saved, and the error lines of a failing CI. */
export interface PrSync { ok: boolean; pr: PrCard; count: number; summary: string[]; notes?: string[]; err?: string[] }
export interface Board { items: BacklogItem[] | null; runs: RunCard[]; maxParallel: number; running: number; notices?: NoticeItem[] }
export interface Question { n: number; title: string; body: string; suggested: string; answer: string }
export interface Ask { stage: string; tool: string; detail: string; rule: string; protected: boolean }
export interface StageRecovery {
  stage: string;
  diagnosis: string;
  /** The kind of stop, when the failure text names one: 'account' (billing, auth, quota) or 'process' (a crash, a timeout). */
  kind?: 'account' | 'process';
  autoAction?: { label: string; command: string; env?: Record<string, string> };
  manualAction?: { file?: string; instruction: string };
  escapeHatch?: { label: string; command: string };
}
/** The structured usage-limit wait of status.json; absent when the run is not waiting. */
export interface WaitView { reason: 'usage-limit'; since: string; until?: string }

export interface RunView extends Omit<RunCard, 'questions' | 'permissions' | 'changes' | 'deniedPermissions'> {
  wait?: WaitView;
  /** Per stage: its model and effort; harness and harnessModel (the agent and the model handed to it, '' for the agent's default) on newer runs. */
  models: Record<string, { model: string; effort: string; harness?: string; harnessModel?: string }>;
  agentStarted: string; runStarted: string;
  /** The step the stage reached, by id (src/pipeline/steps.ts); `label` only for a step this UI does not know. */
  step?: { i: number; n: number; id: string; detail?: string; label?: string; started: string };
  record: Record<string, unknown> | null;
  dir: string | null; worktree: string | null; base: string;
  questions: Question[]; permissions: Ask[]; deniedPermissions?: Ask[];
  stageFiles: Record<string, string[]>;
  changes: { changed: number; uncommitted: number; files: string[] } | null;
  tail: string[]; docs: string[]; discarded: string; discardedStage?: { stage: string; at: string } | null; discardable?: string; movedFrom?: { branch: string; reason: string; reasonText?: string; pr?: string; at: string }; resumeFrom: string; handoff: { to: string; finding?: { from: string; reason: string }; user?: { note: string; at: string } } | null; redCommit: string; gitAgeMs: number | null;
  /** The agent, model and effort chosen for this run. */
  choices?: Record<string, string>;
  createPr?: boolean; autoAccept?: boolean; optionsError?: string; pr?: string | null; prState?: 'OPEN' | 'MERGED' | 'CLOSED' | null; prDraft?: boolean | null; hasPrComments?: boolean; undo?: { from: string; at: string } | null; mergeFix?: boolean;
  prCi?: CiState | null; prFailing?: string[]; prConflicts?: 'none' | 'conflicting' | 'unknown' | null; ciSummary?: string[];
  ci?: { enabled: boolean; state: string; pr: string | null; prDraft: boolean; reason?: string; failingChecks: string[]; warnings: string[]; sha?: string; runUrl?: string } | null;
  testIssues?: string | null;
  reviewRounds?: { round: number; verdict: 'pass' | 'changes'; outcome: string; findings: { kind: 'blocker' | 'missing-test'; file: string; criterion: string; reason: string; status: 'open' | 'fixed' | 'still open' }[] }[];
  recovery?: StageRecovery | null;
  /** What each agent round did, with its warnings (logs/attempts.jsonl). */
  attempts?: AttemptRound[];
  /** Every stage's steps, time, tokens and cost, and the test lock (from logs/attempts.jsonl); absent on an older server. */
  timeline?: Timeline;
  /** The step ids each stage runs, by stage name (absent from an older server). */
  stepPlan?: Record<string, readonly string[]>;
}
/** A recorded step, by id (src/pipeline/steps.ts); `label` only for a step this UI does not know. */
export interface StepSpan { id: string; detail?: string; label?: string; started: string; ended: string | null; /** Why the step ended without passing. */ failed?: string }
export interface UsageTotals { rounds: number; durationSec: number; turns: number; tokens: number; input: number; output: number; cacheRead: number; cacheWrite: number; costUsd: number | null; estimatedUsd?: number; unpriced?: number }
export type StageStatus = 'started' | 'completed' | 'failed' | 'paused' | 'stopped';
/** Why a round ended, what came next and what started it: present only when the run recorded it. */
export type RoundCause = 'passed' | 'check-failed' | 'questions' | 'permission' | 'limit' | 'error' | 'stopped' | 'review-changes';
export type RoundNext = 'next-stage' | 'retry' | 'pause' | 'stop';
export type RoundStartedBy = 'run' | 'resume' | 'retry' | 'review' | 'user';
export interface StageRound {
  started: string; ended: string | null; status?: StageStatus; steps: StepSpan[];
  cause?: RoundCause; next?: RoundNext; agent?: string; model?: string; startedBy?: RoundStartedBy; answeredAt?: string;
  questions?: { n: number; title: string; suggested: string; answer: string }[];
  /** Why the round stopped, as the run output said it: present when the run recorded it. */
  error?: string;
}
export interface StageSpan { stage: string; started: string; ended: string | null; status?: StageStatus; passes: number; steps: StepSpan[]; rounds?: StageRound[]; usage: UsageTotals }
export interface LockView { sha: string; origRedSha: string; at: string; source: 'red-tests' | 'test-repair'; tests: number | null; files: number | null; relocks: number; guards: Array<{ at: string; stage: string; restored: string[] }> }
export interface LockOpen { at: string; reason: 'retry' | 'review-findings' | 'test-repair'; sha: string }
export interface Timeline { stages: StageSpan[]; lock: LockView | null; lockOpen?: LockOpen | null; usage: UsageTotals }
export interface AttemptRound {
  at: string; stage: string; agent: string; durationSec: number | null; exitCode: number; responseChars: number;
  turns: number | null; tokens: number | null;
  usage?: { input: number | null; output: number | null; cacheRead: number | null; cacheWrite: number | null; costUsd: number | null };
  model?: string;
  denied: Array<{ tool: string; detail: string }>;
  filesChanged: string[]; warnings: string[];
  /** The round has started and not finished. */
  running?: boolean;
  gate?: { failing: string[]; warnings: string[] };
  /** Short excerpt of the recorded failure of this round; absent when it did not fail. */
  error?: string;
  /** The agent's log file, relative to the run's logs dir; absent when no such file was written. */
  log?: string;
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
  date?: string | null;
  /** The last check of the PR failed: gh's message. */
  prError?: string;
  /** Rows first: the PR is still being asked for; the settled list says whether the row stays. */
  prPending?: true;
  /** Stages recorded in logs/attempts.jsonl; absent when that timeline is unavailable or holds no stage records. */
  stages?: Array<{ stage: string; status: StageStatus }>;
}

/** Every PR whose check failed, also of tasks the list leaves out (absent when all answered). */
export type PrCheckErrors = { slug: string; pr: string; message: string }[];

export interface CommitInfo {
  sha: string;
  message: string;
  author?: string;
  date?: string;
}

export interface FileChange {
  path: string;
  status: string;
  additions?: number;
  deletions?: number;
}

export interface CompletedTaskDetail extends CompletedTask {
  brief: string;
  commits: CommitInfo[];
  files: FileChange[];
  diffStat: string;
  prComments?: string | null;
}

export interface Outcome { ok: boolean; code: number; out: string[]; err: string[] }
export interface Check { name: string; ok: boolean; required: boolean; detail: string; fix?: string }

/** One editor the Default editor dialog offers; the server resolves the system one's command for this machine. */
export interface EditorChoice { id: string; name: string; cmd: string }
/** The saved default editor: the choice's id, and the custom command when one was saved. */
export interface EditorSettingView { choice: string; custom?: string }

export type TriageState = 'running' | 'choosing' | 'waiting' | 'ready' | 'interrupted' | 'stopped' | 'failed' | 'done';
export type DraftStatus = 'pending' | 'saved' | 'skipped';
export interface TriageItem { slug: string; type: string; priority: string; title: string; summary: string }
export interface BacklogEditView {
  slug: string; title: string; type: 'feature' | 'bug'; priority: string | null; brief: string | null; marker: string;
  status: string; archived: boolean; editable: boolean; reason: string; hash: string;
}
export interface TriageDraft { slug: string; type: 'bug' | 'feature'; priority: string; title: string; brief: string }
export interface TriageQuestion { id: string; text: string; suggested: string }
export interface TriageRun { runId: string; state: TriageState; worktree: string; slugs: string[]; drafts: { slug: string; status: DraftStatus }[] }
export interface TriageEvent { event: string; data: any }

export interface CodeIndexerStatus {
  name: string;
  command: string | null;
  index: string | null;
  installed: boolean;
  indexed: boolean;
  setup: string | null;
  build: string | null;
  canBuild: boolean;
}

export interface CodeSearchStatusResponse {
  setting: string;
  current: string;
  indexers: CodeIndexerStatus[];
}

export interface CodeSearchSetupRequest {
  indexer: string;
  build?: boolean;
}

export interface CodeSearchSetupResponse {
  ok: boolean;
  codeSearch: string;
  output?: string;
  checks: Check[];
}

export class ApiError extends Error {
  output?: string;
  constructor(message: string, output?: string) {
    super(message);
    this.name = 'ApiError';
    this.output = output;
  }
}

async function failure(r: Response): Promise<ApiError> {
  const text = await r.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  return new ApiError(
    errorText(data, text, `${r.status} ${r.statusText}`),
    data && typeof data.output === 'string' ? data.output : undefined,
  );
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const t0 = performance.now();
  const r = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  pageTrace('request', { why: `${method} ${path.replace(/^\/api\/projects\/[^/]+/, '/api/projects/:project').split('?')[0]}`, ms: Math.round((performance.now() - t0) * 1000) / 1000, code: r.status });
  if (!r.ok) throw await failure(r);
  const text = await r.text();
  return (text ? JSON.parse(text) : null) as T;
}

/** Reads a Server-Sent Events response (a POST cannot use EventSource) and calls onEvent for each event until the stream ends. */
async function stream(method: string, path: string, body: unknown, onEvent: (e: TriageEvent) => void, signal?: AbortSignal): Promise<void> {
  const r = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  if (!r.ok) throw await failure(r);
  const reader = r.body!.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    buf += decoder.decode(value, { stream: true });
    for (let i = buf.indexOf('\n\n'); i >= 0; i = buf.indexOf('\n\n')) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const name = /^event: (.*)$/m.exec(block)?.[1];
      const data = /^data: (.*)$/m.exec(block)?.[1];
      if (name && data) onEvent({ event: name, data: JSON.parse(data) });
    }
  }
}

const p = (project: string) => `/api/projects/${encodeURIComponent(project)}`;
const r = (project: string, slug: string) => `${p(project)}/runs/${encodeURIComponent(slug)}`;

export const api = {
  session: () => call<{ version: string; projects: Project[] }>('GET', '/api/session'),
  projects: () => call<{ projects: Project[] }>('GET', '/api/projects'),
  addProject: (path: string, name?: string) => call<Outcome & { projects: Project[] }>('POST', '/api/projects', { path, name }),
  doctor: (project: string) => call<{ checks: Check[] }>('GET', `${p(project)}/doctor`),
  codeSearch: (project: string) => call<CodeSearchStatusResponse>('GET', `${p(project)}/code-search`),
  setupCodeSearch: (project: string, body: CodeSearchSetupRequest) =>
    call<CodeSearchSetupResponse>('POST', `${p(project)}/code-search/setup`, body),
  runEventsUrl: (project: string, slug: string) => `${r(project, slug)}/events`,
  eventsUrl: (project: string) => `/api/events?project=${encodeURIComponent(project)}`,
  board: (project: string) => call<Board>('GET', `${p(project)}/board`),
  settings: (project: string, opts?: { refresh?: boolean }) => call<SettingsView>('GET', `${p(project)}/settings${opts?.refresh ? '?refresh=1' : ''}`),
  editSettings: (project: string, patch: Record<string, unknown>, hash?: string) =>
    call<{ ok: boolean; errors: string[]; hash: string; activeRuns: string[] }>('POST', `${p(project)}/settings`, { patch, hash }),
  editOverrides: (project: string, patch: Record<string, unknown>) =>
    call<{ ok: boolean; errors: string[] }>('POST', `${p(project)}/overrides`, { patch }),
  runBehaviour: (project: string) => call<RunBehaviourView>('GET', `${p(project)}/run-behaviour`),
  saveRunBehaviour: (project: string, run: RunBehaviourSettings) =>
    call<{ ok: boolean; errors?: string[] }>('PUT', `${p(project)}/run-behaviour`, run),
  editor: () => call<{ editor: EditorSettingView; editors: EditorChoice[] }>('GET', '/api/editor'),
  saveEditor: (setting: { choice: string; custom?: string | null }) => call<{ ok: true; editor: EditorSettingView }>('PUT', '/api/editor', setting),
  openInEditor: (path: string, project?: string) => call<{ ok: true }>('POST', '/api/editor/open', { path, project }),
  brief: (project: string, slug: string) => call<{ brief: string | null }>('GET', `${p(project)}/backlog/${encodeURIComponent(slug)}`),
  editView: (project: string, slug: string) => call<BacklogEditView>('GET', `${p(project)}/backlog/${encodeURIComponent(slug)}/edit`),
  editItem: (project: string, slug: string, body: { title: string; type: string; priority?: string; brief: string; hash: string }) =>
    call<{ ok: true; index: string; brief: string; hash: string; notSaved: string[] }>('POST', `${p(project)}/backlog/${encodeURIComponent(slug)}`, body),
  addItem: (project: string, item: { slug: string; type: string; title: string; brief: string; start?: boolean; env?: Record<string, string> }) =>
    call<{ ok: boolean; started: Outcome | null }>('POST', `${p(project)}/backlog`, item),
  run: (project: string, slug: string, o: { parts?: string; refresh?: boolean } = {}) => {
    const q = [o.parts ? `parts=${o.parts}` : '', o.refresh ? 'refresh=1' : ''].filter(Boolean).join('&');
    return call<RunView>('GET', `${r(project, slug)}${q ? `?${q}` : ''}`);
  },
  file: (project: string, slug: string, path: string) => call<{ text: string }>('GET', `${r(project, slug)}/file?path=${encodeURIComponent(path)}`),
  syncPr: (project: string, slug: string) => call<PrSync>('POST', `${r(project, slug)}/pr-sync`, {}),
  markPrReady: (project: string, slug: string) => call<PrSync>('POST', `${r(project, slug)}/pr-ready`, {}),
  syncPrProgress: (project: string, slug: string) => call<{ label: string }>('GET', `${r(project, slug)}/pr-sync-progress`),
  ciFix: (project: string, slug: string, env?: Record<string, string>) => call<{ ok: boolean; summary: string[]; err?: string[]; resumed: Outcome }>('POST', `${r(project, slug)}/ci-fix`, { env }),
  start: (project: string, slug: string, from?: string, env?: Record<string, string>, note?: string) => call<Outcome>('POST', `${r(project, slug)}/start`, { from, env, note }),
  stop: (project: string, slug: string) => call<Outcome>('POST', `${r(project, slug)}/stop`, {}),
  discard: (project: string, slug: string) => call<Outcome>('POST', `${r(project, slug)}/discard`, { stop: true }),
  undo: (project: string, slug: string) => call<Outcome>('POST', `${r(project, slug)}/undo`, {}),
  discardStage: (project: string, slug: string, stage?: string, resume = false) => call<Outcome & { resumed?: Outcome }>('POST', `${r(project, slug)}/discard-stage`, { stage, stop: true, resume }),
  restart: (project: string, slug: string, from?: string, env?: Record<string, string>, note?: string) => call<Outcome>('POST', `${r(project, slug)}/restart`, { from, env, note }),
  answers: (project: string, slug: string, answers: Record<number, string>, env?: Record<string, string>, accepted: number[] = []) =>
    call<{ total: number; answered: number; resumed: Outcome | null }>('POST', `${r(project, slug)}/answers`, { answers, accepted, env }),
  permit: (project: string, slug: string, which: string, choice: 'allow' | 'always' | 'deny', env?: Record<string, string>, resume?: boolean) =>
    call<{ ok: boolean; pending: number; resumed: Outcome | null }>('POST', `${r(project, slug)}/permissions`, { which, choice, env, resume }),
  stopWait: (project: string, slug: string) => call<{ ok: true }>('POST', `${r(project, slug)}/stop-wait`, {}),
  retryNow: (project: string, slug: string) => call<{ ok: true }>('POST', `${r(project, slug)}/retry-now`, {}),
  setOptions: (project: string, slug: string, options: { createPr?: boolean; autoAccept?: boolean }) =>
    call<{ ok: boolean; createPr: boolean; autoAccept?: boolean }>('POST', `${r(project, slug)}/options`, options),
  createRunPr: (project: string, slug: string) =>
    call<{ ok: boolean; pr: string | null; out: string[]; err: string[] }>('POST', `${r(project, slug)}/pr`, {}),
  getRunPr: (project: string, slug: string) =>
    call<{ pr: string | null; state: 'OPEN' | 'MERGED' | 'CLOSED' | null; markdown: string | null }>('GET', `${r(project, slug)}/pr`),
  testIssues: (project: string, slug: string) => call<{ slug: string; text: string | null }>('GET', `${r(project, slug)}/test-issues`),
  saveTestIssues: (project: string, slug: string, text: string, resume = true, env?: Record<string, string>) =>
    call<{ ok: boolean; text: string; resumed: Outcome | null }>('POST', `${r(project, slug)}/test-issues`, { text, resume, env }),
  completed: (project: string) => call<{ completed: CompletedTask[]; prErrors?: PrCheckErrors; notices?: NoticeItem[] }>('GET', `${p(project)}/completed`),
  /** The rows at once, from git and the cache: PRs not known yet are prPending (then ask completed for the settled list). */
  completedRows: (project: string) => call<{ completed: CompletedTask[]; prErrors?: PrCheckErrors; notices?: NoticeItem[] }>('GET', `${p(project)}/completed?rows=first`),
  completedTask: (project: string, slug: string) => call<CompletedTaskDetail>('GET', `${p(project)}/completed/${encodeURIComponent(slug)}`),
  createCompletedPr: (project: string, slug: string) =>
    call<{ ok: boolean; pr: string | null; out: string[]; err: string[] }>('POST', `${p(project)}/completed/${encodeURIComponent(slug)}/pr`, {}),
  syncCompletedPrComments: (project: string, slug: string) =>
    call<PrSync>('POST', `${p(project)}/completed/${encodeURIComponent(slug)}/sync`, {}),
  archiveTask: (project: string, slug: string) => call<{ ok: boolean; archived: boolean }>('POST', `${p(project)}/archive/${encodeURIComponent(slug)}`, {}),
  archiveAll: (project: string, opts?: { olderThanDays?: number }) => call<{ ok: boolean; count: number; archived: string[] }>('POST', `${p(project)}/archive`, opts || {}),
  command: (project: string, args: string[]) => call<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }>('POST', `${p(project)}/command`, { args }),
  triage: (project: string) => call<{ run: TriageRun | null }>('GET', `${p(project)}/triage`),
  triageStart: (project: string, body: { report: string; quick: boolean }, onEvent: (e: TriageEvent) => void, signal?: AbortSignal) =>
    stream('POST', `${p(project)}/triage`, body, onEvent, signal),
  triageEvents: (project: string, runId: string, onEvent: (e: TriageEvent) => void, signal?: AbortSignal) =>
    stream('GET', `${p(project)}/triage/events?runId=${encodeURIComponent(runId)}`, undefined, onEvent, signal),
  triageItems: (project: string, runId: string, slugs: string[]) => call<{ ok: true; run: TriageRun }>('POST', `${p(project)}/triage/items`, { runId, slugs }),
  triageAnswer: (project: string, runId: string, slug: string, answers: Record<string, string>) =>
    call<{ ok: true; run: TriageRun }>('POST', `${p(project)}/triage/answer`, { runId, slug, answers }),
  triageSaved: (project: string, runId: string, slug: string) => call<{ ok: true; run: TriageRun }>('POST', `${p(project)}/triage/saved`, { runId, slug }),
  triageSkip: (project: string, runId: string, slug: string) => call<{ ok: true; run: TriageRun }>('POST', `${p(project)}/triage/skip`, { runId, slug }),
  triageStop: (project: string, runId: string) => call<{ ok: true; run: TriageRun }>('POST', `${p(project)}/triage/stop`, { runId }),
  triageResume: (project: string, runId: string) => call<{ ok: true; run: TriageRun }>('POST', `${p(project)}/triage/resume`, { runId }),
  triageDiscard: (project: string, runId: string) => call<{ ok: true }>('POST', `${p(project)}/triage/discard`, { runId }),
};

/** Splits a command line into arguments: spaces separate, single or double quotes group. */
export function splitArgs(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote = '';
  let has = false;
  for (const ch of line) {
    if (quote) { if (ch === quote) quote = ''; else cur += ch; continue; }
    if (ch === '"' || ch === "'") { quote = ch; has = true; continue; }
    if (/\s/.test(ch)) { if (cur || has) out.push(cur); cur = ''; has = false; continue; }
    cur += ch;
  }
  if (cur || has) out.push(cur);
  return out;
}

/** A word for a displayed command: quote it only when the shell would split it. */
export const shellArg = (a: string): string =>
  /^[\w./:=@%+,-]+$/.test(a) ? a : `'${a.replace(/'/g, "'\\''")}'`;

/** A command line for display: arguments with spaces or quotes are quoted. */
export const cliLine = (args: string[]): string =>
  ['ai-sdlc-helper', ...args].map(shellArg).join(' ');
