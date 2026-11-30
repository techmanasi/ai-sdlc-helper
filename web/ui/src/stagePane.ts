// The stage pane under the run page's stage rail: which stage it shows, the colour of its outline, what a stage that has
// not started waits for, which round of a stage is on view, the pull request badge on Finalise, and when the rail may
// scroll a stage into view by itself. Pure, so the decisions are tested without a browser; RunInsights.tsx draws them.
import type { AttemptRound, CiState, RoundCause, RoundNext, RoundStartedBy, StageRound, StageSpan, StepSpan } from './api.js';
import { costText, durationText, spanSeconds, tokensText, type CostMode, type TileState } from './insights.js';
import { stepText } from 'ai-sdlc-helper/steps';

export interface PaneStage { key: string; name: string; state: TileState }

/**
 * The stage the pane follows when nothing is picked: the running stage, else the one that paused or failed, else the
 * stage a ready run resumes at, else (a finished run) the last stage that ran, else the first stage.
 */
export function followedStage(stages: readonly PaneStage[], run: { state: string; stage: string }): string {
  const live = stages.find(s => s.state === 'active' || s.state === 'paused' || s.state === 'failed');
  if (live) return live.key;
  if (run.state === 'ready') {
    const at = stages.find(s => s.name === run.stage);
    if (at) return at.key;
  }
  const ran = stages.filter(s => s.state === 'done');
  if (ran.length && run.state !== 'not started') return ran[ran.length - 1].key;
  return stages[0]?.key || '';
}

/** The stage on view: the one the user picked while it still exists, otherwise the followed one. */
export function shownStage(stages: readonly PaneStage[], followed: string, picked: string): string {
  return picked && stages.some(s => s.key === picked) ? picked : followed;
}

/**
 * The pane's outline and tab colour: red for a stage that stopped or failed, teal while it runs, green when done, grey
 * when it has not started (or was not needed).
 */
export type PaneTone = 'stop' | 'run' | 'done' | 'idle';
export function paneTone(state: TileState): PaneTone {
  if (state === 'failed' || state === 'paused') return 'stop';
  if (state === 'active') return 'run';
  if (state === 'done') return 'done';
  return 'idle';
}

/** The line beside the steps' heading saying why the pane shows this stage, or '' when the user picked it. */
export function followNote(state: TileState, followed: boolean): string {
  if (!followed) return '';
  if (state === 'active') return 'Following the running stage';
  if (state === 'paused') return 'Following the stage that waits for you';
  if (state === 'failed') return 'Following the stage where the run stopped';
  return '';
}

/**
 * The bar shown when the user picked a stage other than the followed one: what is on view, where the run is, and the
 * button back. Null when the pane shows the followed stage.
 */
export function backBar(stages: readonly PaneStage[], followed: string, shown: string): { text: string; back: string; live: boolean } | null {
  if (!followed || shown === followed) return null;
  const at = stages.find(s => s.key === followed);
  const on = stages.find(s => s.key === shown);
  if (!at || !on) return null;
  const notYet = on.state === 'pending' ? ', which has not started' : '';
  const where = at.state === 'active' ? `${at.name} is running. This pane goes back to the running stage by itself when the run moves on.`
    : at.state === 'paused' ? `${at.name} is waiting for you.`
      : at.state === 'failed' ? `The run stopped at ${at.name}.`
        : `The run is at ${at.name}.`;
  return { text: `You are looking at ${on.name}${notYet}. ${where}`, back: `Back to ${at.name}`, live: at.state === 'active' };
}

/** What a stage that has not started waits for, in order. */
const WAITS: Record<string, string[]> = {
  Plan: ['Spec'],
  'Red tests': ['Plan'],
  Implement: ['Red tests'],
  'Test repair': ['Implement, and only if it claims a test defect'],
  Review: ['Implement', 'Test repair, if needed'],
  Finalise: ['Review'],
  'Resolve conflicts': ['Finalise, and only if the pull request conflicts with its base'],
};
export function waitsFor(stage: string): string[] {
  return WAITS[stage] || [];
}

/** "Round 3" for a stage that ran more than once; '' for a single pass or none. */
export function roundLabel(passes: number | undefined): string {
  return passes && passes > 1 ? `Round ${passes}` : '';
}

/**
 * The passes of a stage on view, oldest first. A span from an older server or file has no rounds: its latest steps
 * stand in as the one pass.
 */
export function roundsOf(span: StageSpan | undefined): StageRound[] {
  if (!span) return [];
  if (span.rounds && span.rounds.length) return span.rounds;
  return [{ started: span.started, ended: span.ended, steps: span.steps }];
}

/**
 * The recorded words for a round's cause and next action. Nothing here is inferred from the stage's state: a run from
 * before round records still recorded how each round ended (the end row's state), and only that is used for it.
 */
const CAUSE_WORD: Record<RoundCause, string> = {
  passed: 'passed',
  'check-failed': 'check failed',
  questions: 'questions',
  permission: 'permission',
  limit: 'limit',
  error: 'error',
  stopped: 'stopped',
  'review-changes': 'review changes',
};
const NEXT_WORD: Record<RoundNext, string> = {
  'next-stage': 'next stage',
  retry: 'retry',
  pause: 'pause',
  stop: 'the run stopped',
};
const START_WORD: Record<RoundStartedBy, string> = {
  run: 'the run reached this stage',
  resume: 'resumed',
  retry: 'retry',
  review: 'review asked for changes',
  user: 'you started it',
};

export interface RoundMark { n: number; tone: 'done' | 'stop' | 'run' | 'idle'; label: string }

/** How a round with no cause recorded ended, from the run's end row (older runs): passed, failed, paused or stopped. */
const ENDED_WORD: Partial<Record<NonNullable<StageRound['status']>, string>> = { completed: 'passed', failed: 'failed', paused: 'paused', stopped: 'stopped' };
const endedWord = (round: StageRound): string => (round.ended && !round.cause && round.status ? ENDED_WORD[round.status] || '' : '');

/**
 * One mark per recorded round, oldest first. An unclosed round is running; a passed one is done; a round whose end
 * cause was recorded is a stop; a round with no cause recorded has no claim to make, so it is idle.
 */
export function roundMarks(rounds: readonly StageRound[]): RoundMark[] {
  return rounds.map((round, i) => {
    const running = !round.ended;
    const cause = !running ? (round.cause ? CAUSE_WORD[round.cause] : endedWord(round)) : '';
    return {
      n: i + 1,
      tone: running ? 'run' as const : !cause ? 'idle' as const : cause === 'passed' ? 'done' as const : 'stop' as const,
      label: running ? 'running' : cause || '',
    };
  });
}

/** The tile's accessible name: a cause or "running" per round; a round with no cause is just its number. */
export function roundMarksLabel(rounds: readonly StageRound[]): string {
  if (!rounds.length) return '';
  return `Rounds: ${roundMarks(rounds).map(m => (m.label ? `${m.n} ${m.label}` : `${m.n}`)).join(', ')}`;
}

export interface AttemptMark { n: number; tone: 'done' | 'stop' | 'run' | 'idle'; label: string }

/**
 * One mark per recorded Implement attempt, then one dashed mark for each attempt the recorded iteration limit still
 * allows. Only recorded exit codes, gate failures and running rows decide a mark's state.
 */
export function attemptMarks(attempts: readonly AttemptRound[], maxAttempts?: number): AttemptMark[] {
  const marks: AttemptMark[] = attempts.map((a, i) => {
    const failed = !a.running && (a.exitCode !== 0 || (a.gate?.failing?.length ?? 0) > 0);
    return {
      n: i + 1,
      tone: a.running ? 'run' as const : failed ? 'stop' as const : 'done' as const,
      label: a.running ? 'running' : failed ? 'failed' : 'done',
    };
  });
  const left = maxAttempts && Number.isFinite(maxAttempts) ? Math.max(0, Math.floor(maxAttempts) - attempts.length) : 0;
  for (let i = 0; i < left; i++) marks.push({ n: attempts.length + i + 1, tone: 'idle', label: 'left' });
  return marks;
}

/** The tile's accessible name: one entry per recorded attempt, plus the remaining attempts when a max is known. */
export function attemptMarksLabel(attempts: readonly AttemptRound[], maxAttempts?: number): string {
  return attemptGroupsLabel([{ marks: attemptMarks(attempts, maxAttempts), end: null, cause: '' }], 0);
}

export interface AttemptGroup {
  marks: AttemptMark[];
  end: RoundMark['tone'] | null;
  cause: string;
}

export function attemptGroups(rounds: readonly StageRound[], attempts: readonly AttemptRound[], maxAttempts?: number): AttemptGroup[] {
  const rows = attempts.filter(a => a.stage === 'implement');
  const marks = attemptMarks(rows, maxAttempts);
  const remaining = new Map(rows.map((row, i) => [row, marks[i]]));
  const ends = roundMarks(rounds);
  const groups = rounds.map((round, i): AttemptGroup => {
    const members: AttemptMark[] = [];
    for (const row of roundAttempts(round, 'implement', rows)) {
      const mark = remaining.get(row);
      if (mark) {
        members.push(mark);
        remaining.delete(row);
      }
    }
    return { marks: members, end: round.ended ? ends[i].tone : null, cause: ends[i].label };
  });
  if (remaining.size || !rounds.length) groups.push({ marks: [...remaining.values()], end: null, cause: '' });
  groups[groups.length - 1].marks.push(...marks.slice(rows.length));
  return groups;
}

/**
 * The groups a tile has room for: the newest `keep`, with the count of older rounds folded into one "+N" chip, so a
 * stage with many rounds keeps its marks inside the tile. The tile's label still names every round.
 */
export function shownGroups<T>(groups: readonly T[], keep = 5): { folded: number; shown: T[] } {
  if (groups.length <= keep) return { folded: 0, shown: [...groups] };
  return { folded: groups.length - keep, shown: groups.slice(-keep) };
}

export function attemptGroupsLabel(groups: readonly AttemptGroup[], roundCount: number): string {
  return groups.map((group, i) => {
    const recorded = group.marks.filter(m => m.tone !== 'idle');
    const left = group.marks.length - recorded.length;
    const numbered = i < roundCount;
    if (!numbered && !recorded.length) return '';
    const parts = recorded.map(m => `${numbered ? 'attempt ' : ''}${m.n} ${m.label}`);
    if (group.cause && (group.end || !parts.length)) parts.push(group.cause);
    if (left) parts.push(`${left} left`);
    const title = numbered ? `Round ${i + 1}` : 'Attempts';
    return parts.length ? `${title}: ${parts.join(', ')}` : title;
  }).filter(Boolean).join('. ');
}

export function fixLoopBadge(rounds: readonly StageRound[], reviewRounds: readonly { outcome: string }[] = []): string {
  if (rounds[rounds.length - 1]?.startedBy !== 'review') return '';
  for (let i = reviewRounds.length - 1; i >= 0; i--) {
    const match = /fix loop (\d+) of (\d+)/.exec(reviewRounds[i].outcome);
    if (match) return match[0];
  }
  return '';
}

/** Why an attempt went back to Implementing, only from the gate result or the recorded error's first line. */
export function backToImplementText(attempt: AttemptRound, steps: readonly StepSpan[] = []): string {
  const failing = attempt.gate?.failing ?? [];
  // The last test run named the failing tests: the red tests (full suite in CI), else the unit tests or the full suite.
  const run = [...steps].reverse().find(step => step.id === 'run-red-tests' || step.id === 'run-unit-tests' || step.id === 'run-full-suite-locally');
  const kind = run ? (run.id === 'run-red-tests' ? 'red ' : 'unit ') : '';
  const reason = failing.length
    ? `${failing.length} ${kind}test${failing.length === 1 ? '' : 's'} ${run ? 'failed' : 'failing'}`
    : (attempt.error || '').split('\n').map(l => l.trim()).find(Boolean) || '';
  return reason ? `↩ Back to Implementing: ${reason}` : '';
}

/** An attempt's stage is the pane's stage, or one of its parallel agents (review-2…, review-summary; resolve-review-…, resolve-judge). */
const inStage = (attemptStage: string, key: string): boolean =>
  attemptStage === key || (key === 'review' && attemptStage.startsWith('review-')) || (key === 'resolve-conflicts' && attemptStage.startsWith('resolve-'));

/** The attempts that ran in this round: of this stage, recorded between the round's start and end (open while it runs). */
export function roundAttempts(round: StageRound, stageKey: string, attempts: readonly AttemptRound[]): AttemptRound[] {
  const start = Date.parse(round.started);
  const end = round.ended === null ? Infinity : Date.parse(round.ended);
  return attempts.filter(attempt => {
    const at = Date.parse(attempt.at);
    return inStage(attempt.stage, stageKey) && at >= start && at <= end;
  });
}

export type NumberedAttempt = { attempt: AttemptRound; n: number };

export function attemptsByRound(rounds: readonly StageRound[], attempts: readonly AttemptRound[]) {
  const perRound: NumberedAttempt[][] = rounds.map(() => []);
  const loose: NumberedAttempt[] = [];
  const owners = new Map<AttemptRound, NumberedAttempt[]>();
  rounds.forEach((round, index) => {
    for (const attempt of roundAttempts(round, 'implement', attempts)) {
      // A shared boundary cannot identify which round ran the attempt.
      owners.set(attempt, owners.has(attempt) ? loose : perRound[index]);
    }
  });
  attempts.forEach((attempt, index) => {
    if (attempt.stage === 'implement') (owners.get(attempt) ?? loose).push({ attempt, n: index + 1 });
  });
  return { perRound, loose };
}

export function findingsDoc(
  rounds: readonly StageRound[], roundIndex: number,
  reviewRounds: readonly { round: number; verdict: 'pass' | 'changes' }[], docs: readonly string[],
): string {
  if (rounds[roundIndex]?.cause !== 'review-changes') return '';
  const priorChanges = rounds.slice(0, roundIndex).filter(r => r.cause === 'review-changes').length;
  const review = reviewRounds.filter(r => r.verdict === 'changes')[priorChanges];
  if (!review) return '';
  const path = `review-${review.round}.md`;
  return docs.includes(path) ? path : '';
}

/**
 * The error a round shows behind "Show error": the newest attempt's that recorded one, else the reason the round itself
 * recorded when it stopped (a usage limit, a crash, a stop before any agent ran).
 */
export function roundError(round: StageRound, stageKey: string, attempts: readonly AttemptRound[]): string {
  return roundAttempts(round, stageKey, attempts).reverse().find(attempt => attempt.error?.trim())?.error ?? round.error?.trim() ?? '';
}

/**
 * Implement shows each attempt's error on its own row, so its round shows only an error no attempt row carries: the
 * reason the round stopped before or outside an attempt (the agent check, a crash, a stop during the tests).
 */
export function implementRoundError(round: StageRound, attempts: readonly AttemptRound[]): string {
  return roundAttempts(round, 'implement', attempts).some(attempt => attempt.error?.trim()) ? '' : round.error?.trim() ?? '';
}

/** The summed cost the attempts recorded; null when none recorded one. */
export function roundCostUsd(attempts: readonly AttemptRound[]): number | null {
  let total: number | null = null;
  for (const attempt of attempts) {
    const cost = attempt.usage?.costUsd;
    if (typeof cost === 'number' && Number.isFinite(cost)) total = (total ?? 0) + cost;
  }
  return total;
}

function recordedTokens(attempts: readonly AttemptRound[]): number | null {
  let total: number | null = null;
  for (const { tokens } of attempts) {
    if (tokens !== null && Number.isFinite(tokens)) total = (total ?? 0) + tokens;
  }
  return total;
}

export function roundTokens(round: StageRound, stageKey: string, attempts: readonly AttemptRound[]): number | null {
  return recordedTokens(roundAttempts(round, stageKey, attempts));
}

export function roundMoneyText(mode: CostMode, usd: number | null, tokens: number | null, live: boolean): string {
  if (mode === 'off') return '';
  const cost = mode === 'cost' && usd !== null && Number.isFinite(usd) ? `≈${costText(usd)}` : '';
  const count = tokens !== null && Number.isFinite(tokens) ? `${tokens === 0 ? '0' : tokensText(tokens)} tok` : '';
  const text = [cost, count].filter(Boolean).join(' · ');
  return text && live ? `${text} so far` : text;
}

export function roundLost(round: StageRound, stageKey: string, attempts: readonly AttemptRound[]) {
  if (!round.ended || !round.cause || round.cause === 'passed' || round.cause === 'review-changes') return null;
  const inRound = roundAttempts(round, stageKey, attempts);
  const last = inRound[inRound.length - 1];
  if (!last || last.running || !(Number.isFinite(last.exitCode) && last.exitCode !== 0 || last.gate?.failing.length)) return null;
  const usd = roundCostUsd([last]);
  const tokens = recordedTokens([last]);
  return usd === null && tokens === null ? null : { usd, tokens };
}

export function agentNote(rounds: readonly StageRound[], attempts: readonly AttemptRound[], stageKey: string): string {
  if (rounds.length < 2) return '';
  const first = rounds[0];
  const latest = rounds[rounds.length - 1];
  const changed = (first.agent && latest.agent && first.agent !== latest.agent)
    || (first.model && latest.model && first.model !== latest.model);
  const identity = changed ? [first.agent, first.model].filter(Boolean).join(' · ') : '';
  const cost = roundCostUsd(roundAttempts(first, stageKey, attempts));
  const details = [identity, cost === null ? '' : costText(cost)].filter(Boolean);
  return details.length ? `Round 1 used ${details.join(' · ')}` : '';
}

/** "agent · model", how long it ran: only the parts the record has. */
export function roundHeaderParts(round: StageRound, now: number): string[] {
  const agentModel = [round.agent, round.model].filter(Boolean).join(' · ');
  const duration = durationText(spanSeconds(round.started, round.ended, now));
  return [agentModel, duration].filter(Boolean);
}

const START_TONE: Record<RoundStartedBy, string> = {
  run: 'muted', resume: 's-paused', retry: 's-failed', review: 's-running', user: 's-paused',
};

/** The tone of "started: <reason>", by what started the round. */
export function roundStartTone(round: StageRound, previous?: StageRound): string {
  if (round.startedBy === 'review') return 'kind-loop';
  if (round.startedBy && previous?.cause) return `kind-${roundEndKind(previous)}`;
  return round.startedBy ? START_TONE[round.startedBy] : '';
}

/** Why a round began, only when the run recorded a reason. */
export function roundStartText(round: StageRound | undefined): string {
  const reason = round?.startedBy ? START_WORD[round.startedBy] : '';
  return reason ? `started: ${reason}` : '';
}

/** How a round ended and what came next, only when the run recorded an end cause; a running round has no end. */
/** Who ended an interrupted run, as its record says (src/runs/records.ts). */
export type StoppedBy = 'you' | 'signal' | 'gone';
const STOPPED_BY_WORD: Record<StoppedBy, string> = {
  you: 'Stopped by you',
  signal: 'Killed from outside, not by Stop',
  gone: 'The supervisor is gone (killed or crashed)',
};

const LATER_ACTION: Record<RoundStartedBy, string> = {
  resume: 'resumed',
  retry: 'retried',
  user: 'you started it again',
  review: 'review asked for changes',
  run: 'the run came back to it',
};

const END_KIND = {
  questions: 'questions', permission: 'permission', limit: 'account', error: 'process', stopped: 'stopped',
  'check-failed': 'check', 'review-changes': 'loop', passed: 'passed',
} as const satisfies Record<RoundCause, string>;

export function roundEndKind(round: StageRound, _stoppedBy?: StoppedBy) {
  return round.cause ? END_KIND[round.cause] : '';
}

export const roundEndGlyph = {
  questions: '?', permission: 'P', account: '$', process: '!', stopped: '■', check: '✗', loop: '↻', passed: '✓', '': '',
};

export function roundQuestions(round: StageRound | undefined) {
  return (round?.questions ?? []).map(q => {
    const answer = q.answer.trim().toLowerCase();
    return { ...q, took: answer === 'accept' || (!!answer && answer === q.suggested.trim().toLowerCase()) };
  });
}

/** The end of a round: its cause and what came next. A stop names who stopped it when the run's record says so. */
export function roundEndParts(round: StageRound | undefined, stoppedBy?: StoppedBy, next?: StageRound, nextNumber?: number): { cause: string; rest: string[] } | null {
  const ended = round ? endedWord(round) : '';
  if (ended === 'passed') return { cause: 'Passed', rest: [] };
  if (ended) return { cause: `${ended[0].toUpperCase()}${ended.slice(1)} · the reason was not recorded (a run from before round records)`, rest: [] };
  if (!round?.cause || !round.ended) return null;
  const word = CAUSE_WORD[round.cause];
  if (!word) return null;
  if (round.cause === 'questions' && round.questions?.length) {
    const count = round.questions.length;
    const rest: string[] = [];
    // answeredAt is an ISO stamp (UTC); the card shows the local time like the rest of the page.
    const answered = round.answeredAt ? Date.parse(round.answeredAt) : NaN;
    if (Number.isFinite(answered)) rest.push(`you answered at ${new Date(answered).toTimeString().slice(0, 5)}`);
    if (next && nextNumber !== undefined) rest.push(`round ${nextNumber}`);
    return { cause: `Asked ${count} question${count === 1 ? '' : 's'}`, rest };
  }
  const stopped = round.cause === 'stopped';
  let cause = word[0].toUpperCase() + word.slice(1);
  if (stopped && stoppedBy) cause = STOPPED_BY_WORD[stoppedBy];
  if (round.cause === 'limit') cause = round.agent ? `Out of credits (${round.agent})` : 'Out of credits';
  const rest: string[] = [];
  const action = next?.startedBy && LATER_ACTION[next.startedBy];
  if (!stopped && round.next && !(action && (round.next === 'retry' || round.next === 'pause'))) {
    rest.push(round.cause === 'questions' && round.next === 'pause' ? 'paused for your answers' : NEXT_WORD[round.next]);
  }
  if (next && action) {
    const switched = round.agent && round.model && next.agent && next.model
      && (round.agent !== next.agent || round.model !== next.model);
    const time = next.started?.slice(11, 16);
    rest.push(`${switched ? `switched to ${next.agent} · ${next.model} and ` : ''}${action}${time ? ` at ${time}` : ''}`);
    if (nextNumber !== undefined) rest.push(`round ${nextNumber}`);
  }
  return { cause, rest };
}

export function roundEndText(round: StageRound | undefined, stoppedBy?: StoppedBy, next?: StageRound, nextNumber?: number): string {
  const end = roundEndParts(round, stoppedBy, next, nextNumber);
  return end ? [end.cause, ...end.rest].join(' → ') : '';
}

/**
 * The hand-off between two rounds, when the earlier round recorded both its end and the time the user answered.
 * A count is used only when the caller has one recorded for that round.
 */
export function answeredBetween(prev: StageRound | undefined, next: StageRound | undefined, questions?: number): string {
  if (!prev?.ended || !prev.answeredAt || !next) return '';
  if (prev.cause === 'questions' && prev.questions?.length) return '';
  const from = Date.parse(prev.ended);
  const to = Date.parse(prev.answeredAt);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return '';
  const sec = Math.floor((to - from) / 1000);
  const mm = String(Math.floor(sec / 60)).padStart(2, '0');
  const ss = String(sec % 60).padStart(2, '0');
  return `You answered${questions && questions > 0 ? ` ${questions}` : ''} · ${mm}:${ss}`;
}

/** The step that starts an attempt: a stage's main agent (not a check of the agent, a panel or an audit). */
const ATTEMPT_START: ReadonlySet<string> = new Set(['write-spec', 'write-plan', 'write-red-tests', 'implement', 'repair-tests', 'review-code', 'resolve-conflicts']);

/** The steps an Implement attempt runs after its agent; a stage's other steps come before its first attempt. */
const ATTEMPT_STEPS: ReadonlySet<string> = new Set([
  'implement', 'check-tests-unchanged', 'run-red-tests', 'run-unit-tests', 'run-lint', 'run-integration-tests', 'run-full-suite-in-ci', 'resolve-pr-conflicts', 'run-full-suite-locally',
]);

/** The test runs whose failures an attempt's gate counts. */
const TEST_STEPS: ReadonlySet<string> = new Set(['run-red-tests', 'run-unit-tests', 'run-full-suite-locally', 'run-full-suite-in-ci']);

/** An agent step starts an attempt. Older timelines can lack either side of the pairing. */
export function attemptSteps(round: StageRound, attemptsOfRound: readonly AttemptRound[]) {
  const before: StepSpan[] = [];
  const perAttempt: StepSpan[][] = [];
  let current = before;
  for (const step of round.steps) {
    if (ATTEMPT_START.has(step.id)) {
      current = [];
      perAttempt.push(current);
    }
    current.push(step);
  }
  return perAttempt.length === attemptsOfRound.length ? { before, perAttempt } : null;
}

/** The plan's step ids that come before the first attempt. */
export function beforeAttemptPlan(plan: readonly string[] = []) {
  return plan.filter(id => !ATTEMPT_STEPS.has(id));
}

/** A pill of an attempt row: `id` names the step, so the screen can link the word "CI" in its label. */
type AttemptPill = { id: string; label: string; state: 'ok' | 'bad' | 'live' | 'todo' | 'cut'; time: string; tokens?: number };

function elapsedClock(seconds: number | null) {
  if (seconds === null) return '';
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function attemptRunning(attempt: AttemptRound, steps: readonly StepSpan[], isLast: boolean, state: TileState) {
  const last = steps[steps.length - 1];
  return state === 'active' && isLast && !!(attempt.running || (last && !last.ended && !attempt.exitCode && !attempt.gate));
}

/** Closed windows end at the next agent start or the round end. Agent duration alone excludes checks. */
export function attemptDuration(attempt: AttemptRound, steps: readonly StepSpan[], now: number, end?: string | null, running = !!attempt.running) {
  const first = steps[0];
  if (!first && !running) return null;
  return spanSeconds(first?.started ?? attempt.at, end ?? steps[steps.length - 1]?.ended ?? null, running ? now : NaN);
}

function attemptDurationText(seconds: number | null, running: boolean) {
  return running ? ['running', elapsedClock(seconds)].filter(Boolean).join(' · ') : durationText(seconds);
}

export function attemptPills(steps: readonly StepSpan[], attempt: AttemptRound, isLast: boolean, roundState: TileState,
  now: number, plan: readonly string[] = [], end?: string | null): AttemptPill[] {
  const running = attemptRunning(attempt, steps, isLast, roundState);
  const failing = attempt.gate?.failing.length ?? 0;
  const failedKey = attempt.exitCode ? 'agent' : failing ? 'tests' : '';
  const ids = steps.map(step => step.id);
  const lastOf = (set: ReadonlySet<string>) => ids.reduce((found, id, i) => (set.has(id) ? i : found), -1);
  const failedIndex = failedKey === 'agent' ? lastOf(ATTEMPT_START) : failedKey === 'tests' ? lastOf(TEST_STEPS) : -1;
  const pills = steps.map((step, index): AttemptPill => {
    const last = index === steps.length - 1 && isLast;
    const cut = last && (roundState === 'paused' || roundState === 'failed') && (!step.ended || step.ended === end);
    let state: AttemptPill['state'] = 'ok';
    if (index === failedIndex || step.failed) state = 'bad';
    else if (cut) state = 'cut';
    else if (!failedKey && attempt.error && index === steps.length - 1) state = 'bad';
    else if (running && last && !step.ended) state = 'live';
    const seconds = spanSeconds(step.started, step.ended ?? (last ? end ?? null : null), state === 'live' ? now : NaN);
    const label = step.failed ? `${stepText(step, 'short')} · ${step.failed}` : stepText(step, 'short');
    const time = state === 'cut' ? (seconds === null ? 'stopped' : `stopped at ${elapsedClock(seconds)}`)
      : state === 'live' ? elapsedClock(seconds) : durationText(seconds);
    const failedTests = state === 'bad' && TEST_STEPS.has(step.id) && failing > 0;
    return {
      id: step.id, label: failedTests ? `${label} · ${failing} failing` : label, state,
      time: failedTests ? '' : time,
      ...(ATTEMPT_START.has(step.id) && attempt.tokens != null ? { tokens: attempt.tokens } : {}),
    };
  });
  if (running && steps.length) {
    const planned = plan.filter(id => ATTEMPT_STEPS.has(id));
    const furthest = Math.max(...steps.map(step => planned.indexOf(step.id)));
    for (const id of planned.slice(furthest + 1)) {
      pills.push({ id, label: stepText({ id }, 'short'), state: 'todo', time: '' });
    }
  }
  return pills;
}

export function attemptRowDetails(item: NumberedAttempt, steps: readonly StepSpan[], isLast: boolean, state: TileState,
  end: string | null | undefined, now: number, plan: readonly string[], mode: CostMode, max?: number) {
  const a = item.attempt;
  const running = attemptRunning(a, steps, isLast, state);
  const failed = !running && (!!a.exitCode || !!a.gate?.failing.length || !!a.error);
  return {
    title: `Attempt ${item.n}${running && max ? ` of ${max}` : ''}`,
    duration: attemptDurationText(attemptDuration(a, steps, now, end, running), running),
    pills: attemptPills(steps, a, isLast, state, now, plan, end),
    back: backToImplementText(a, steps),
    money: roundMoneyText(mode, a.usage?.costUsd ?? null, a.tokens, running),
    tone: running ? 'running' : failed ? 'failed' : 'done',
  };
}

/** A normal end row closes the last step even on failure. An abrupt stop may only have a status timestamp. */
export function stepPills(round: StageRound | undefined, state: TileState, plan: readonly string[], updated: string, now: number) {
  const steps = round?.steps ?? [];
  const recorded = steps.map((step, i) => {
    // An earlier round that failed or was stopped recorded that in its end row, whatever the stage's state is now.
    const stopped = state === 'failed' || state === 'paused' || round?.status === 'failed' || round?.status === 'stopped';
    const cut = stopped && i === steps.length - 1 && (!step.ended || step.ended === round?.ended);
    const live = !step.ended && state === 'active';
    const end = step.ended || round?.ended || null;
    const seconds = spanSeconds(step.started, end, live ? now : Date.parse(updated));
    const time = durationText(seconds);
    return {
      id: step.id,
      label: step.failed ? `${stepText(step)} · ${step.failed}` : stepText(step),
      state: cut ? 'cut' : live ? 'open' : step.failed ? 'bad' : 'done',
      time: cut ? (seconds === null ? 'failed' : `failed at ${time}`) : time,
    };
  });
  // A stage can skip optional steps or retry a step. Only preview steps beyond its furthest recorded one.
  const lastPlanned = steps.reduce((last, step) => Math.max(last, plan.indexOf(step.id)), -1);
  return recorded.concat(plan.slice(lastPlanned + 1).map(id => ({ id, label: stepText({ id }), state: 'plan', time: '' })));
}

/** The round on view: the one picked (1-based) when it exists, else the latest. */
export function pickRound(rounds: readonly StageRound[], picked: number): number {
  return picked >= 1 && picked <= rounds.length ? picked : rounds.length;
}

/** The pull request badge on the Finalise tile, once a pull request exists. */
export function prBadge(pr: { pr?: string | null; prState?: 'OPEN' | 'MERGED' | 'CLOSED' | null; prCi?: CiState | null }): { text: string; tone: 'ok' | 'wait' | 'bad' | 'plain'; title: string } | null {
  if (!pr.pr) return null;
  const num = pr.pr.match(/\/pull\/(\d+)/)?.[1];
  const name = num ? `Pull request #${num}` : 'The pull request';
  if (pr.prState === 'MERGED') return { text: 'PR · merged', tone: 'ok', title: `${name} is merged` };
  if (pr.prState === 'CLOSED') return { text: 'PR · closed', tone: 'plain', title: `${name} was closed without merging` };
  if (pr.prCi === 'passed') return { text: 'PR · CI ✓', tone: 'ok', title: `${name} is open and its CI passed` };
  if (pr.prCi === 'failed') return { text: 'PR · CI ✕', tone: 'bad', title: `${name} is open and its CI failed` };
  if (pr.prCi === 'in progress') return { text: 'PR · CI …', tone: 'wait', title: `${name} is open; CI is running` };
  return { text: 'PR · open', tone: 'wait', title: `${name} is open; CI has not reported yet` };
}

/** How long after the user scrolls the rail it is left alone, rather than jumping under their hand. */
export const HANDS_OFF_MS = 4000;
export function mayAutoScroll(lastUserScroll: number, now: number): boolean {
  return now - lastUserScroll >= HANDS_OFF_MS;
}

/**
 * On a rail that overflows, replace the leading done stages with one fold tile. Stop at the first stage that is not
 * done or is on view: folding must never hide a running, paused, failed or picked stage. Keep one stage if every stage
 * is done and there is no pick, so the rail never becomes only a fold tile.
 */
export function foldDone<T extends PaneStage>(tiles: readonly T[], widthFits: boolean, picked: string): { folded: T[]; shown: T[] } {
  if (widthFits) return { folded: [], shown: [...tiles] };
  let count = 0;
  while (count < tiles.length && tiles[count].state === 'done' && tiles[count].key !== picked) count++;
  if (count === tiles.length) count = Math.max(0, count - 1);
  return { folded: tiles.slice(0, count), shown: tiles.slice(count) };
}

/** The fold button's accessible name, including exactly which recorded stages it represents. */
export function doneFoldLabel(folded: readonly PaneStage[]): string {
  if (!folded.length) return '';
  return `${folded.length} stage${folded.length === 1 ? '' : 's'} done: ${folded.map(s => s.name).join(', ')}`;
}

/**
 * Where an edge arrow scrolls: the nearest tile whose middle is beyond that edge, brought into view by scrollTarget.
 * Null means that side has no hidden tile and its arrow is not shown.
 */
export function edgeScrollTarget(tiles: ReadonlyArray<{ left: number; width: number }>, scrollLeft: number, viewWidth: number, direction: 'left' | 'right'): number | null {
  const end = scrollLeft + viewWidth;
  const ordered = direction === 'left' ? [...tiles].reverse() : tiles;
  const tile = ordered.find(t => direction === 'left' ? t.left + t.width / 2 < scrollLeft : t.left + t.width / 2 > end);
  return tile ? scrollTarget(tile, scrollLeft, viewWidth) : null;
}

/**
 * How many tiles are cut off at each edge of a rail that scrolls sideways: a tile counts as hidden on a side when less
 * than half of it shows. <tiles> are each tile's left offset and width inside the scrolled content.
 */
export function hiddenCounts(tiles: ReadonlyArray<{ left: number; width: number }>, scrollLeft: number, viewWidth: number): { left: number; right: number } {
  let left = 0, right = 0;
  const end = scrollLeft + viewWidth;
  for (const t of tiles) {
    const mid = t.left + t.width / 2;
    if (mid < scrollLeft) left++;
    else if (mid > end) right++;
  }
  return { left, right };
}

/**
 * Where to scroll the rail so the tile is in view with a margin, or null when it already is. On the left edge it lands
 * <pad> pixels in; past the right edge its right side lands <pad> pixels short of the edge.
 */
export function scrollTarget(tile: { left: number; width: number }, scrollLeft: number, viewWidth: number, pad = 48): number | null {
  if (tile.left < scrollLeft) return Math.max(0, tile.left - pad);
  if (tile.left + tile.width > scrollLeft + viewWidth) return Math.max(0, tile.left + tile.width - viewWidth + pad);
  return null;
}

/**
 * On a phone the pane opens under a stage only when asked: a tap, or by itself when the followed stage paused, was
 * interrupted or failed. A running or finished stage does not open it.
 */
export function phoneOpens(followedState: TileState | undefined): boolean {
  return followedState === 'paused' || followedState === 'failed';
}
