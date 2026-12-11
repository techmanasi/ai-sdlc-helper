import { dialogKey, type KeyInput } from './dialog.js';

type Where = { worktree?: string | null; branch?: string | null };
export type ConfirmRequest = ({ action: 'stop' | 'undo' | 'restart' | 'discard-run' } & Where) | ({ action: 'discard-stage'; stageKey: string; stage: string } & Where) | ({ action: 'discard-triage'; runId: string } & Where) | { action: 'load-draft' };
export interface ConfirmText { title: string; warning: string; confirmLabel: string; safeLabel: string; busyLabel: string; worktree: string; branch: string }
export function confirmText(r: ConfirmRequest): ConfirmText {
  const texts: Record<ConfirmRequest['action'], [string, string, string, string, string]> = {
    stop: ['Stop the run?', 'Stops the running agent. The worktree, branch, and files remain, and the run can be resumed.', 'Confirm stop', 'Keep running', 'Stopping…'],
    undo: ['Undo the last start?', 'Restores the branch and files to their state before the last start, stopping the run if it is running. What is thrown away is saved in git.', 'Confirm undo', 'Keep it', 'Undoing…'],
    'discard-stage': [`Discard ${r.action === 'discard-stage' ? r.stage : ''}?`, 'Deletes only the uncommitted files made by that stage. Other stages and commits remain.', `Confirm: discard ${r.action === 'discard-stage' ? r.stage : ''}`, 'Keep it', 'Discarding…'],
    restart: ['Restart the whole run from Spec?', 'Deletes the worktree and branch, saves the branch tip, and starts again from Spec.', 'Confirm: discard and start again', 'Keep it', 'Restarting…'],
    'discard-run': ['Discard the entire run?', 'Deletes the worktree, branch, and run record; the branch tip is saved.', 'Confirm discard', 'Keep it', 'Discarding…'],
    'discard-triage': ['Discard the triage run?', 'Deletes the triage run, its worktree, and drafts; this cannot be undone.', 'Yes, discard', 'No', 'Discarding…'],
    'load-draft': ['Replace current form?', 'Confirming replaces the current form with the draft without saving the current form. Cancelling leaves the form unchanged.', 'Replace', 'Cancel', 'Replacing…'],
  };
  const [title, warning, confirmLabel, safeLabel, busyLabel] = texts[r.action];
  return { title, warning, confirmLabel, safeLabel, busyLabel, worktree: 'worktree' in r ? r.worktree || '' : '', branch: 'branch' in r ? r.branch || '' : '' };
}
export interface ConfirmState<R> { request: R | null; busy: boolean; error: string }
export function suppressConfirmShortcut(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'preventDefault' | 'stopPropagation'>): boolean {
  if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'k') return false;
  e.preventDefault();
  e.stopPropagation();
  return true;
}
export function confirmController<R extends ConfirmRequest>(onChange: (s: ConfirmState<R>) => void) {
  let s: ConfirmState<R> = { request: null, busy: false, error: '' };
  const set = (next: ConfirmState<R>) => { s = next; onChange(s); };
  const cancel = () => { if (s.busy || !s.request) return false; set({ request: null, busy: false, error: '' }); return true; };
  return {
    state: () => s,
    open: (request: R) => { if (!s.busy) set({ request, busy: false, error: '' }); },
    cancel,
    backdrop: (onBackdrop: boolean) => { if (onBackdrop) cancel(); },
    key: <T>(e: Pick<KeyInput, 'key'> & Partial<KeyInput>, items: readonly T[], focused: T | null | undefined) => { const result = dialogKey({ key: e.key, shiftKey: e.shiftKey ?? false, ctrlKey: e.ctrlKey ?? false, altKey: e.altKey ?? false, metaKey: e.metaKey ?? false }, items, focused); if (result.kind === 'close') cancel(); return result; },
    confirm: async (work: (request: R) => unknown) => {
      if (!s.request || s.busy) return;
      const request = s.request; set({ request, busy: true, error: '' });
      try { await work(request); set({ request: null, busy: false, error: '' }); }
      catch (e) { set({ request, busy: false, error: e instanceof Error ? e.message : String(e) }); }
    },
  };
}
export interface ConfirmApi {
  stop(project: string, slug: string): Promise<unknown>; undo(project: string, slug: string): Promise<unknown>; discardStage(project: string, slug: string, stage: string): Promise<unknown>; restart(project: string, slug: string, from: undefined, env: Record<string, string>): Promise<unknown>; discard(project: string, slug: string): Promise<unknown>; triageDiscard(project: string, runId: string): Promise<unknown>;
}
export async function confirmedCall(r: ConfirmRequest, api: ConfirmApi, ctx: { project: string; slug?: string; env?: Record<string, string>; applyDraft?: () => void }): Promise<unknown> {
  const { project, slug = '', env = {} } = ctx;
  switch (r.action) {
    case 'stop': return api.stop(project, slug);
    case 'undo': return api.undo(project, slug);
    case 'discard-stage': return api.discardStage(project, slug, r.stageKey);
    case 'restart': return api.restart(project, slug, undefined, env);
    case 'discard-run': return api.discard(project, slug);
    case 'discard-triage': return api.triageDiscard(project, r.runId);
    case 'load-draft': return ctx.applyDraft?.();
  }
}
export function actionLabel(r: ConfirmRequest): string {
  switch (r.action) { case 'stop': return 'Stop'; case 'undo': return 'Undo'; case 'restart': return 'Restart'; case 'discard-stage': return `Discard ${r.stage}`; case 'load-draft': return 'Replace'; default: return 'Discard'; }
}
export function confirmOutcome(r: ConfirmRequest, label: string, outcome: { ok?: boolean; out?: string[]; err?: string[] } | null | undefined): { toast?: string; clearChoices: boolean } {
  if (outcome?.ok === false) throw new Error(`${label}: ${outcome.err?.join(' ') || 'refused'}`);
  const message = outcome?.out?.[outcome.out.length - 1];
  return { ...(message === undefined ? {} : { toast: message }), clearChoices: r.action === 'discard-run' };
}
export function confirmGuard(r: ConfirmRequest, context: { autoPending: boolean; canLaunch: boolean; limitError: string }): string | null {
  if (r.action !== 'restart') return null;
  if (context.autoPending) return 'Saving auto-accept; try again in a moment';
  return context.canLaunch ? null : context.limitError;
}
export function loadDraft(edited: boolean, apply: () => void, ask: () => void): void { if (edited) ask(); else apply(); }
export function returnTarget<T>(o: { navigated: boolean; opener: T | null; actions: readonly T[]; usable: (x: T) => boolean; heading: T | null; main: T | null }): T | null {
  if (!o.navigated) {
    if (o.opener !== null && o.usable(o.opener)) return o.opener;
    const index = o.opener === null ? -1 : o.actions.indexOf(o.opener);
    for (let distance = 1; distance <= o.actions.length; distance++) {
      for (const i of [index + distance, index - distance]) if (i >= 0 && i < o.actions.length && o.usable(o.actions[i])) return o.actions[i];
    }
  }
  return o.heading ?? o.main;
}
