// The recovery options a stopped run can act on. Every word and link here comes from a field the server already
// returns: the stop kind (web/ui/src/stopKind.ts), the recorded stage, diagnosis, note and attempt error, and the
// stages resume.ts says are allowed. Nothing here claims a retry happened or a top-up was checked.
import { cliLine, type RunView } from './api.js';
import type { StopKind } from './stopKind.js';
import { RESUME_STAGES, resumeOptions, type ResumeOption } from './resume.js';

export type RecoveryAction = 'resume' | 'resume-at' | 'switch-model' | 'top-up';

export interface RecoveryOption {
  id: string;
  label: string;
  detail?: string;
  /** One of the calls the run page already makes; no new backend action is invented here. */
  action: RecoveryAction;
  /** Stage key the option acts on ('' when no stage is recorded). */
  stage: string;
  /** Stage name for the in-page confirmation. */
  stageName?: string;
  /** The billing URL from the recorded failure text; a top-up option is offered only with one. */
  billingUrl?: string;
  /** Ask in-page before acting (Resume at a later stage). */
  confirm?: boolean;
}

/** Only the recorded fields the recovery options read; a RunView fits this shape. */
export interface RecoveryView {
  state?: string;
  stage?: string;
  resumeFrom?: string;
  redCommit?: string;
  testIssues?: string | null;
  note?: string;
  pr?: RunView['pr'];
  prState?: RunView['prState'];
  prConflicts?: RunView['prConflicts'];
  recovery?: RunView['recovery'];
  attempts?: RunView['attempts'];
  questions?: RunView['questions'];
  permissions?: RunView['permissions'];
  tail?: string[];
  /** The item's files (logs/run.out among them when the run wrote one). */
  docs?: string[];
}

/** The stages of a stop that need a way on. Questions and permissions have their own controls on the run page. */
const RECOVERY_KINDS: readonly StopKind[] = ['account', 'waiting', 'stopped', 'repository', 'stage-check', 'loop', 'process'];

/** The stopped stage, named the way resume.ts names it (the record's name, never a guess from the state). */
function stoppedStageOf(view: RecoveryView): { key: string; name: string } {
  const named = (view.recovery?.stage || view.stage || '').trim();
  const hit = RESUME_STAGES.find(s => s.name.toLowerCase() === named.toLowerCase() || s.key === named.toLowerCase());
  if (hit) return { key: hit.key, name: hit.name };
  return { key: view.resumeFrom || '', name: named };
}

/** The first allowed stage after the one being retried; Review is the bailout the design names. */
function laterStageOf(allowed: ResumeOption[], fromKey: string): ResumeOption | undefined {
  const from = RESUME_STAGES.findIndex(s => s.key === fromKey);
  if (from < 0) return undefined;
  const later = allowed.filter((o, i) => i > from && o.enabled);
  return later.find(o => o.key === 'review') || later[0];
}

/** The first billing URL a record actually contains; no provider URL is invented when the error has none. */
export function billingUrlOf(view: RecoveryView): string {
  const recorded = [
    view.recovery?.diagnosis || '', view.note || '',
    ...(view.attempts || []).map(a => a.error || ''),
    ...(view.tail || []),
  ];
  for (const text of recorded) {
    for (const found of text.match(/https?:\/\/[^\s"'<>`]+/g) || []) {
      const url = found.replace(/[.,;:)\]]+$/, '');
      if (/billing|credits|top-?up/i.test(url)) return url;
    }
  }
  return '';
}

/** The latest attempt that recorded an error: the one the error disclosure shows. */
const latestFailure = (view: RecoveryView) => [...(view.attempts || [])].reverse().find(a => (a.error || '').trim());

/** The timeout (ms) the agent process ran out of, when the latest failed attempt recorded it; else null. */
export function timeoutOf(view: RecoveryView): number | null {
  const match = latestFailure(view)?.error?.match(/agent process timed out after (\d+)ms/);
  return match ? Number(match[1]) : null;
}

/** The recorded error text to disclose, with the log file when the record names one. */
export function errorDetailsOf(view: RecoveryView): { text: string; source: string } | null {
  const failed = latestFailure(view);
  if (failed) return { text: (failed.error || '').trim(), source: failed.log ? `logs/${failed.log}` : '' };
  const diagnosis = (view.recovery?.diagnosis || view.note || '').trim();
  return diagnosis ? { text: diagnosis, source: '' } : null;
}

/** The CLI line of a resume, in the same form the run page copies elsewhere. */
export const recoveryCliLine = (slug: string, stage: string): string =>
  cliLine(['start', slug, ...(stage ? ['--from', stage] : [])]);

/**
 * The ordered options for this stop. A test failure gets no top-up; a later stage is offered only when resume.ts
 * says it works; a paused run with no recorded error is left to its questions and permission controls.
 */
export function recoveryOptions(kind: StopKind | null, view: RecoveryView): RecoveryOption[] {
  if (!kind || !RECOVERY_KINDS.includes(kind)) return [];
  if (view.state === 'paused' && !(view.recovery?.kind || view.note || (view.attempts || []).some(a => (a.error || '').trim()))) return [];

  const allowed = resumeOptions({
    redCommit: view.redCommit || '',
    hasTestIssues: view.testIssues != null,
    resumeFrom: view.resumeFrom || '',
  });
  const stopped = stoppedStageOf(view);
  const atStop = allowed.find(o => o.key === stopped.key);
  const primary = (atStop?.enabled ? atStop : undefined)
    || allowed.find(o => o.suggested && o.enabled)
    || allowed.find(o => o.enabled);
  if (!primary) return [];
  // A bailout is a stage *after the stop*, so it is anchored to the recorded stopped stage, not to the resume pick.
  const later = laterStageOf(allowed, stopped.key || primary.key);
  const out: RecoveryOption[] = [];

  // Only a recorded billing link gets a button: without one there is nothing to open.
  const billingUrl = billingUrlOf(view);
  if ((kind === 'account' || kind === 'waiting') && billingUrl) {
    out.push({
      id: 'top-up',
      label: 'Open billing',
      detail: `Top up, then retry ${primary.name} — retry is a separate press; the run cannot check your balance.`,
      action: 'top-up',
      stage: primary.key,
      billingUrl,
    });
  }

  const resumeWord = kind === 'repository' || kind === 'stopped' || kind === 'loop' || primary.key !== stopped.key;
  const retryLabel = `${resumeWord ? 'Resume from' : 'Retry'} ${primary.name}`;
  out.push({
    id: 'resume',
    label: retryLabel,
    detail: `Start ${primary.name} again on the existing branch.`,
    action: 'resume',
    stage: primary.key,
  });

  if (kind === 'account' || kind === 'waiting' || kind === 'process') {
    out.push({
      id: 'switch-model',
      label: 'Switch model',
      detail: `Pick another model for ${stopped.name || primary.name}, then retry.`,
      action: 'switch-model',
      stage: stopped.key || primary.key,
    });
  }

  if (later) {
    out.push({
      id: 'resume-at',
      label: `Resume at ${later.name}`,
      detail: `Start ${later.name} on the branch as it is now; the earlier stages do not run again.`,
      action: 'resume-at',
      stage: later.key,
      stageName: later.name,
      confirm: true,
    });
  }
  return out;
}

/** The one way on a stopped run offers, shown under its failed round. */
export type WayOn =
  | { from: 'option'; label: string; option: RecoveryOption }
  | { from: 'auto'; label: string };

/**
 * One button, not a menu: a top-up when a limit was recorded with a billing link (a retry cannot help before it), else
 * the fix the server recommends, else a retry. Skipping ahead stays in "Resume at…", so it is never this button.
 */
export function wayOn(options: readonly RecoveryOption[], recovery: RecoveryView['recovery'], state: string): WayOn | null {
  const topUp = options.find(o => o.action === 'top-up');
  if (topUp) return { from: 'option', label: topUp.label, option: topUp };
  if (recovery?.autoAction && ['paused', 'failed', 'refused'].includes(state)) return { from: 'auto', label: recovery.autoAction.label };
  const retry = options.find(o => o.action === 'resume');
  return retry ? { from: 'option', label: retry.label, option: retry } : null;
}

/** The stage the way on belongs under: the one the record names, matched by name or key. */
export function wayOnStage(view: RecoveryView): string {
  return stoppedStageOf(view).key;
}

export function isResumeCommand(command: string): boolean {
  return /(?:^|\s)--from\s+\S+/.test(command) || command.includes(' permit ');
}

/**
 * True when the run's recorded way on only restarts `stage`: a `--from <stage>` command with no other flag, no permit and
 * no environment of its own. The UI's own retry of that stage would then be the same press under a second label.
 */
export function restartsOnly(auto: { command: string; env?: Record<string, string> } | undefined, stage: string): boolean {
  if (!auto || (auto.env && Object.keys(auto.env).length) || auto.command.includes(' permit ')) return false;
  const flags = auto.command.match(/(?:^|\s)--\S+/g) || [];
  return flags.length === 1 && auto.command.match(/(?:^|\s)--from\s+(\S+)\s*$/)?.[1] === stage;
}

/** The action behind a stop-card button. */
export type CardAction =
  | { do: 'answer-here'; label: 'Answer here' }
  | { do: 'accept-all'; label: 'Accept all suggestions' }
  | { do: 'allow-once'; label: 'Allow once' }
  | { do: 'resume-without'; label: 'Resume without them' }
  | { do: 'option'; label: string; option: RecoveryOption }
  | { do: 'raise-timeout'; label: 'Raise timeout'; ms: number; stage: string }
  | { do: 'auto'; label: string }
  | { do: 'resolve-conflicts'; label: 'Resolve conflicts' }
  | { do: 'copy-fix'; label: string; command: string }
  | { do: 'open-log'; label: string; path: string }
  | { do: 'details'; label: string };

/** The stop card under the stopped round: one main way on, the other ways the kind offers, and a note when one is true. */
export interface StopCard {
  primary: CardAction;
  more: CardAction[];
  note: string;
}

/** The states a stop card is shown for: every stop that needs a press to go on. */
const CARD_STATES = ['paused', 'failed', 'refused', 'stopped', 'interrupted'];

/** The notes the design gives each kind, kept only where the run page makes them true. */
const CARD_NOTES: Partial<Record<StopKind, string>> = {
  stopped: 'Nothing to fix: it resumes on the same branch.',
  'stage-check': 'Skipping ahead is a bailout, behind a confirmation.',
  account: 'The run cannot check your balance: retry once the account can run the model.',
};

/** Questions whose current draft or saved answer is blank, in panel order. */
export function unansweredQuestions(questions: RunView['questions'], drafts: Record<number, string>) {
  return questions.filter(q => !(drafts[q.n] ?? q.answer).trim());
}

/**
 * The card for this stop, or null when it needs no press (running, done). A questions pause offers Answer here, plus
 * Accept all suggestions only when every question carries one; a permission pause offers Allow once (this run only) or
 * Resume without them. Every other stop's main button is the one way on (wayOn); the others follow the design's list
 * for the kind, each only when a record backs it: Open log with a recorded log, Show error with a recorded attempt
 * error, a later stage only for a stage check.
 */
export function stopCard(kind: StopKind | null, options: readonly RecoveryOption[], view: RecoveryView): StopCard | null {
  if (!kind || !CARD_STATES.includes(view.state || '')) return null;
  if (kind === 'questions' && view.state === 'paused' && view.questions?.length) {
    return {
      primary: { do: 'answer-here', label: 'Answer here' },
      more: view.questions.every(q => q.suggested?.trim()) ? [{ do: 'accept-all', label: 'Accept all suggestions' }] : [],
      note: '',
    };
  }
  if (kind === 'permission' && view.state === 'paused' && view.permissions?.length) {
    return {
      primary: { do: 'allow-once', label: 'Allow once' },
      more: [{ do: 'resume-without', label: 'Resume without them' }],
      note: '',
    };
  }
  const way = wayOn(options, view.recovery, view.state || '');
  if (!way) return null;
  let primary: CardAction = way.from === 'auto' ? { do: 'auto', label: way.label } : { do: 'option', label: way.label, option: way.option };
  if (kind === 'stopped' && primary.do === 'option' && primary.option.action === 'resume') primary = { ...primary, label: 'Resume where it stopped' };

  const more: CardAction[] = [];
  const byId = (id: string) => options.find(o => o.id === id);
  const resume = byId('resume');
  // One press, one button: the resume option stays out when it is the main button, or when the run's own way on
  // (Retry Implement stage) restarts the same stage.
  const sameAsAuto = primary.do === 'auto' && !!resume && restartsOnly(view.recovery?.autoAction, resume.stage);
  if (resume && !sameAsAuto && !(primary.do === 'option' && primary.option === resume)) more.push({ do: 'option', label: resume.label, option: resume });
  const switchModel = byId('switch-model');
  if (switchModel) more.push({ do: 'option', label: switchModel.label, option: switchModel });
  if (kind === 'process' || kind === 'stage-check') {
    const failed = latestFailure(view);
    const log = failed?.log ? `logs/${failed.log}` : (view.docs || []).includes('logs/run.out') ? 'logs/run.out' : '';
    if (log) more.push({ do: 'open-log', label: 'Open log', path: log });
    if (failed) more.push({ do: 'details', label: kind === 'stage-check' ? 'Open details' : 'Show error' });
  }
  const later = byId('resume-at');
  if (later && kind === 'stage-check') more.push({ do: 'option', label: later.label, option: later });
  const timeout = kind === 'process' ? timeoutOf(view) : null;
  if (timeout !== null && resume) {
    const ms = timeout * 2;
    return {
      primary: { do: 'raise-timeout', label: 'Raise timeout', ms, stage: resume.stage },
      more: [primary, ...more],
      note: `Retries with a ${Math.ceil(ms / 60000)} min timeout (was ${Math.ceil(timeout / 60000)} min).`,
    };
  }
  let note = CARD_NOTES[kind] || '';
  if (kind === 'repository') {
    const auto = view.recovery?.autoAction;
    if (auto && !isResumeCommand(auto.command)) {
      if (primary.do === 'option' && primary.option === resume) more.unshift(primary);
      // The page cannot run git, so the button copies the command; its label says so, not that it applies the fix.
      primary = { do: 'copy-fix', label: 'Copy the command', command: auto.command };
      note = `${auto.label}: run this in the run's worktree, then resume: ${auto.command}`;
    } else if (!auto && view.pr && view.prState !== 'MERGED' && view.prConflicts === 'conflicting') {
      more.unshift(primary);
      primary = { do: 'resolve-conflicts', label: 'Resolve conflicts' };
    }
  }
  return { primary, more, note };
}
