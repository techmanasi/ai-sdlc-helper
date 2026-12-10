import { describe, it, expect, vi } from 'vitest';
import { actionLabel, confirmController, confirmText, confirmedCall, loadDraft, returnTarget } from '../web/ui/src/confirmDialog.js';
import type { ConfirmRequest } from '../web/ui/src/confirmDialog.js';
import * as confirmDialog from '../web/ui/src/confirmDialog.js';

const where = { worktree: '/work/tree', branch: 'feature/demo' };
const cases: { id: string; request: ConfirmRequest; title: string; warning: string; confirmLabel: string; safeLabel: string; busyLabel: string; method: string; args: unknown[] }[] = [
  { id: 'C1', request: { action: 'stop', ...where }, title: 'Stop the run?', warning: 'Stops the running agent. The worktree, branch, and files remain, and the run can be resumed.', confirmLabel: 'Confirm stop', safeLabel: 'Keep running', busyLabel: 'Stopping…', method: 'stop', args: ['p', 's'] },
  { id: 'C2', request: { action: 'undo', ...where }, title: 'Undo the last start?', warning: 'Restores the branch and files to their state before the last start, stopping the run if it is running. What is thrown away is saved in git.', confirmLabel: 'Confirm undo', safeLabel: 'Keep it', busyLabel: 'Undoing…', method: 'undo', args: ['p', 's'] },
  { id: 'C3', request: { action: 'discard-stage', stageKey: 'plan', stage: 'Plan', ...where }, title: 'Discard Plan?', warning: 'Deletes only the uncommitted files made by that stage. Other stages and commits remain.', confirmLabel: 'Confirm: discard Plan', safeLabel: 'Keep it', busyLabel: 'Discarding…', method: 'discardStage', args: ['p', 's', 'plan'] },
  { id: 'C4', request: { action: 'restart', ...where }, title: 'Restart the whole run from Spec?', warning: 'Deletes the worktree and branch, saves the branch tip, and starts again from Spec.', confirmLabel: 'Confirm: discard and start again', safeLabel: 'Keep it', busyLabel: 'Restarting…', method: 'restart', args: ['p', 's', undefined, { A: 'B' }] },
  { id: 'C5', request: { action: 'discard-run', ...where }, title: 'Discard the entire run?', warning: 'Deletes the worktree, branch, and run record; the branch tip is saved.', confirmLabel: 'Confirm discard', safeLabel: 'Keep it', busyLabel: 'Discarding…', method: 'discard', args: ['p', 's'] },
  { id: 'C6', request: { action: 'discard-triage', runId: 'triage-1', ...where }, title: 'Discard the triage run?', warning: 'Deletes the triage run, its worktree, and drafts; this cannot be undone.', confirmLabel: 'Yes, discard', safeLabel: 'No', busyLabel: 'Discarding…', method: 'triageDiscard', args: ['p', 'triage-1'] },
  { id: 'C7', request: { action: 'load-draft' }, title: 'Replace current form?', warning: 'Confirming replaces the current form with the draft without saving the current form. Cancelling leaves the form unchanged.', confirmLabel: 'Replace', safeLabel: 'Cancel', busyLabel: 'Replacing…', method: 'applyDraft', args: [] },
];

function setup() {
  const api = { stop: vi.fn(), undo: vi.fn(), discardStage: vi.fn(), restart: vi.fn(), discard: vi.fn(), triageDiscard: vi.fn() };
  const applyDraft = vi.fn();
  const ctx = { project: 'p', slug: 's', env: { A: 'B' }, applyDraft };
  const ctl = confirmController<ConfirmRequest>(vi.fn());
  return { api, applyDraft, ctx, ctl, work: (r: ConfirmRequest) => confirmedCall(r, api, ctx) };
}

class FakeKey {
  constructor(private value: string, private shift = false) {}
  get key() { return this.value; }
  get shiftKey() { return this.shift; }
  get ctrlKey() { return false; }
  get altKey() { return false; }
  get metaKey() { return false; }
}

describe('confirmation actions', () => {
  it.each(cases.map((c, i) => ({ ...c, caseId: `C${52 + i}`, label: ['Stop', 'Undo', 'Discard Plan', 'Restart', 'Discard', 'Discard', 'Replace'][i] })))('$caseId identifies $id for action feedback', ({ request, label }) => {
    expect(actionLabel(request)).toBe(label);
  });
  it.each(cases)('$id supplies exact dialog text and location', ({ request, title, warning, confirmLabel, safeLabel, busyLabel }) => {
    expect(confirmText(request)).toEqual({ title, warning, confirmLabel, safeLabel, busyLabel, worktree: request.action === 'load-draft' ? '' : where.worktree, branch: request.action === 'load-draft' ? '' : where.branch });
  });
  it.each(cases.map((c, i) => ({ ...c, caseId: `C${8 + i}` })))('$caseId confirms $id with the correct action and arguments', async ({ request, method, args }) => {
    const { api, applyDraft, ctl, work } = setup();
    ctl.open(request);
    await ctl.confirm(work);
    const calls = { ...api, applyDraft };
    for (const [name, fn] of Object.entries(calls)) {
      if (name === method) { expect(fn).toHaveBeenCalledOnce(); expect(fn).toHaveBeenCalledWith(...args); }
      else expect(fn).not.toHaveBeenCalled();
    }
    expect(ctl.state().request).toBeNull();
  });
  it.each(cases.flatMap((c, i) => ['safe', 'escape', 'backdrop'].map((way, j) => ({ ...c, way, caseId: `C${15 + i * 3 + j}` }))))('$caseId cancels $id via $way without invoking work', async ({ request, way }) => {
    const { api, applyDraft, ctl, work } = setup();
    ctl.open(request);
    if (way === 'safe') ctl.cancel();
    else if (way === 'escape') ctl.key({ key: 'Escape' }, [], null);
    else ctl.backdrop(true);
    await ctl.confirm(work);
    expect(ctl.state().request).toBeNull();
    for (const fn of Object.values({ ...api, applyDraft })) expect(fn).not.toHaveBeenCalled();
  });
});

type Outcome = { ok?: boolean; out?: string[]; err?: string[] } | null | undefined;
type OutcomeResult = { toast?: string; clearChoices: boolean };
type GuardContext = { autoPending: boolean; canLaunch: boolean; limitError: string };
const helpers = confirmDialog as unknown as {
  confirmOutcome: (request: ConfirmRequest, label: string, outcome: Outcome) => OutcomeResult;
  confirmGuard: (request: ConfirmRequest, context: GuardContext) => string | null;
};
const guardContext: GuardContext = { autoPending: false, canLaunch: true, limitError: 'Launch limit reached' };

describe('Run confirmation outcomes', () => {
  it('C62 keeps a refused stage discard open and retries successfully', async () => {
    const { ctl, api, ctx } = setup();
    const request: ConfirmRequest = { action: 'discard-stage', stageKey: 'plan', stage: 'Plan' };
    api.discardStage.mockResolvedValueOnce({ ok: false, err: ['busy'] }).mockResolvedValueOnce({ ok: true });
    const work = async (r: ConfirmRequest) => helpers.confirmOutcome(r, actionLabel(r), await confirmedCall(r, api, ctx) as Outcome);
    ctl.open(request);
    await ctl.confirm(work);
    expect(ctl.state()).toEqual({ request, busy: false, error: 'Discard Plan: busy' });
    await ctl.confirm(work);
    expect(api.discardStage).toHaveBeenCalledTimes(2);
    expect(ctl.state()).toEqual({ request: null, busy: false, error: '' });
  });
  it('C63 reports a refusal without details', async () => {
    const { ctl } = setup(); const request: ConfirmRequest = { action: 'discard-stage', stageKey: 'plan', stage: 'Plan' };
    ctl.open(request);
    await ctl.confirm(r => helpers.confirmOutcome(r, actionLabel(r), { ok: false }));
    expect(ctl.state()).toEqual({ request, busy: false, error: 'Discard Plan: refused' });
  });
  it('C64 closes a successful action and returns its last output as toast', async () => {
    const { ctl } = setup(); const request: ConfirmRequest = { action: 'stop' };
    let result: OutcomeResult | undefined;
    ctl.open(request);
    await ctl.confirm(r => { result = helpers.confirmOutcome(r, actionLabel(r), { ok: true, out: ['a', 'b'] }); });
    expect(ctl.state().request).toBeNull();
    expect(result).toEqual({ toast: 'b', clearChoices: false });
  });
  it.each([{ id: 'C65', outcome: undefined }, { id: 'C66', outcome: null }])('$id accepts a discard with no response body', async ({ outcome }) => {
    const { ctl } = setup(); const request: ConfirmRequest = { action: 'discard-run' };
    let result: OutcomeResult | undefined;
    ctl.open(request);
    await ctl.confirm(r => { result = helpers.confirmOutcome(r, actionLabel(r), outcome); });
    expect(ctl.state()).toEqual({ request: null, busy: false, error: '' });
    expect(result?.clearChoices).toBe(true);
  });
  it('C67 clears saved choices for a successful whole-run discard', () => {
    expect(helpers.confirmOutcome({ action: 'discard-run' }, 'Discard', { ok: true }).clearChoices).toBe(true);
  });
  it('C68 refuses a whole-run discard before choices can be cleared', () => {
    expect(() => helpers.confirmOutcome({ action: 'discard-run' }, 'Discard', { ok: false, err: ['busy'] })).toThrow('Discard: busy');
  });
  it.each(cases.filter(c => c.request.action !== 'discard-run').map((c, i) => ({ ...c, caseId: `C${69 + i}` })))('$caseId does not clear choices for $id', ({ request }) => {
    expect(helpers.confirmOutcome(request, actionLabel(request), { ok: true }).clearChoices).toBe(false);
  });
});

describe('Run confirmation guards', () => {
  it.each([
    { id: 'C75', context: { ...guardContext, autoPending: true }, error: 'Saving auto-accept; try again in a moment' },
    { id: 'C76', context: { ...guardContext, canLaunch: false }, error: 'Launch limit reached' },
  ])('$id keeps a guarded restart open without calling the API', async ({ context, error }) => {
    const { ctl, api, ctx } = setup(); const request: ConfirmRequest = { action: 'restart' };
    ctl.open(request);
    await ctl.confirm(r => {
      const refusal = helpers.confirmGuard(r, context);
      if (refusal) throw new Error(refusal);
      return confirmedCall(r, api, ctx);
    });
    expect(ctl.state()).toEqual({ request, busy: false, error });
    expect(api.restart).not.toHaveBeenCalled();
  });
  it.each(cases.filter(c => ['stop', 'undo', 'discard-stage', 'discard-run'].includes(c.request.action)).map((c, i) => ({ ...c, caseId: `C${77 + i}` })))('$caseId does not guard $id when restart is blocked', ({ request }) => {
    expect(helpers.confirmGuard(request, { ...guardContext, autoPending: true, canLaunch: false })).toBeNull();
  });
  it('C81 permits restart when both launch guards pass', () => {
    expect(helpers.confirmGuard({ action: 'restart' }, guardContext)).toBeNull();
  });
});

describe('confirmation controller and helpers', () => {
  it.each([
    { id: 'C86', ctrl: true, meta: false, busy: false },
    { id: 'C87', ctrl: false, meta: true, busy: false },
    { id: 'C88', ctrl: true, meta: false, busy: true },
    { id: 'C89', ctrl: false, meta: true, busy: true },
  ])('$id suppresses the command palette shortcut while busy=$busy', async ({ ctrl, meta, busy }) => {
    const { ctl } = setup();
    ctl.open(cases[0].request);
    let finish = () => {};
    const pending = busy ? ctl.confirm(() => new Promise<void>(resolve => { finish = resolve; })) : undefined;
    const preventDefault = vi.fn(); const stopPropagation = vi.fn();
    class Shortcut {
      get key() { return 'k'; }
      get ctrlKey() { return ctrl; }
      get metaKey() { return meta; }
      preventDefault = preventDefault;
      stopPropagation = stopPropagation;
    }
    const shortcut = (confirmDialog as unknown as { suppressConfirmShortcut: (event: Shortcut) => boolean }).suppressConfirmShortcut;
    expect(shortcut(new Shortcut())).toBe(true);
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(stopPropagation).toHaveBeenCalledOnce();
    expect(ctl.state().request).toEqual(cases[0].request);
    finish(); await pending;
  });
  it('C90 leaves an ordinary key available to the dialog', () => {
    const preventDefault = vi.fn(); const stopPropagation = vi.fn();
    const shortcut = (confirmDialog as unknown as { suppressConfirmShortcut: (event: { key: string; ctrlKey: boolean; metaKey: boolean; preventDefault: () => void; stopPropagation: () => void }) => boolean }).suppressConfirmShortcut;
    expect(shortcut({ key: 'Tab', ctrlKey: false, metaKey: false, preventDefault, stopPropagation })).toBe(false);
    expect(preventDefault).not.toHaveBeenCalled();
    expect(stopPropagation).not.toHaveBeenCalled();
  });
  it('C82 cancels on Escape with prototype-backed keyboard fields', async () => {
    const { ctl, api, applyDraft, work } = setup();
    ctl.open(cases[0].request);
    expect(ctl.key(new FakeKey('Escape'), [], null)).toEqual({ kind: 'close' });
    expect(ctl.state().request).toBeNull();
    await ctl.confirm(work);
    for (const fn of Object.values({ ...api, applyDraft })) expect(fn).not.toHaveBeenCalled();
  });
  it('C83 wraps Tab with prototype-backed keyboard fields', () => {
    const { ctl } = setup(); ctl.open(cases[0].request);
    expect(ctl.key(new FakeKey('Tab'), ['safe', 'confirm'], 'confirm')).toEqual({ kind: 'focus', target: 'safe' });
  });
  it('C84 wraps Shift-Tab with prototype-backed keyboard fields', () => {
    const { ctl } = setup(); ctl.open(cases[0].request);
    expect(ctl.key(new FakeKey('Tab', true), ['safe', 'confirm'], 'safe')).toEqual({ kind: 'focus', target: 'confirm' });
  });
  it('C85 prevents prototype-backed Escape from dismissing busy work', async () => {
    const { ctl } = setup(); const request = cases[0].request;
    ctl.open(request);
    let finish!: () => void;
    const pending = ctl.confirm(() => new Promise<void>(resolve => { finish = resolve; }));
    ctl.key(new FakeKey('Escape'), [], null);
    expect(ctl.state()).toEqual({ request, busy: true, error: '' });
    finish(); await pending;
  });
  it('C59 ignores confirmation and cancellation while closed', async () => {
    const { ctl } = setup(); const work = vi.fn();
    expect(ctl.cancel()).toBe(false);
    await ctl.confirm(work);
    expect(work).not.toHaveBeenCalled();
    expect(ctl.state()).toEqual({ request: null, busy: false, error: '' });
  });
  it('C60 clears a previous error when opening another request', async () => {
    const { ctl } = setup(); ctl.open(cases[0].request);
    await ctl.confirm(vi.fn().mockRejectedValue(new Error('failed')));
    ctl.open(cases[1].request);
    expect(ctl.state()).toEqual({ request: cases[1].request, busy: false, error: '' });
  });
  it('C61 wraps Shift-Tab from the first action to the last', () => {
    const { ctl } = setup(); ctl.open(cases[0].request);
    expect(ctl.key({ key: 'Tab', shiftKey: true }, ['safe', 'confirm'], 'safe')).toEqual({ kind: 'focus', target: 'confirm' });
  });
  it('C36 opens a request and publishes a new state', () => {
    const changed = vi.fn();
    const ctl = confirmController<ConfirmRequest>(changed);
    ctl.open(cases[0].request);
    expect(ctl.state()).toEqual({ request: cases[0].request, busy: false, error: '' });
    expect(changed).toHaveBeenCalledWith(ctl.state());
  });
  it('C37 ignores clicks inside the dialog and unrelated keys', () => {
    const { ctl } = setup(); ctl.open(cases[0].request);
    ctl.backdrop(false);
    expect(ctl.key({ key: 'Enter' }, ['safe', 'confirm'], 'safe')).toEqual({ kind: 'none' });
    expect(ctl.state().request).toEqual(cases[0].request);
  });
  it('C38 wraps Tab from the last action to the first', () => {
    const { ctl } = setup(); ctl.open(cases[0].request);
    expect(ctl.key({ key: 'Tab' }, ['safe', 'confirm'], 'confirm')).toEqual({ kind: 'focus', target: 'safe' });
  });
  it('C39 prevents dismissal, replacement and duplicate work while busy', async () => {
    const { ctl } = setup(); ctl.open(cases[0].request);
    let finish!: () => void;
    const work = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    const pending = ctl.confirm(work);
    expect(ctl.state().busy).toBe(true);
    expect(ctl.cancel()).toBe(false);
    ctl.key({ key: 'Escape' }, [], null); ctl.backdrop(true); ctl.open(cases[1].request);
    await ctl.confirm(work);
    expect(ctl.state().request).toEqual(cases[0].request);
    expect(work).toHaveBeenCalledOnce();
    finish(); await pending;
    expect(ctl.state().request).toBeNull();
  });
  it('C40 reports failure and clears the error on a successful retry', async () => {
    const { ctl } = setup(); ctl.open(cases[0].request);
    await ctl.confirm(vi.fn().mockRejectedValue(new Error('failed')));
    expect(ctl.state()).toEqual({ request: cases[0].request, busy: false, error: 'failed' });
    const retry = vi.fn(() => { expect(ctl.state().error).toBe(''); });
    await ctl.confirm(retry);
    expect(retry).toHaveBeenCalledOnce(); expect(ctl.state().request).toBeNull();
  });
  it('C41 permits cancellation after failure', async () => {
    const { ctl } = setup(); ctl.open(cases[0].request);
    await ctl.confirm(vi.fn().mockRejectedValue(new Error('failed')));
    expect(ctl.cancel()).toBe(true); expect(ctl.state().request).toBeNull();
  });
  it.each([{ id: 'C42', edited: false }, { id: 'C43', edited: true }])('$id routes draft loading when edited=$edited', ({ edited }) => {
    const apply = vi.fn(); const ask = vi.fn(); loadDraft(edited, apply, ask);
    expect(apply).toHaveBeenCalledTimes(edited ? 0 : 1); expect(ask).toHaveBeenCalledTimes(edited ? 1 : 0);
  });
  it.each([
    { id: 'C44', navigated: false, opener: 'b', usable: ['a', 'b', 'c'], heading: 'h', main: 'm', expected: 'b' },
    { id: 'C45', navigated: false, opener: 'b', usable: ['a', 'c'], heading: 'h', main: 'm', expected: 'c' },
    { id: 'C46', navigated: false, opener: 'b', usable: ['a'], heading: 'h', main: 'm', expected: 'a' },
    { id: 'C47', navigated: true, opener: 'b', usable: ['b'], heading: 'h', main: 'm', expected: 'h' },
    { id: 'C48', navigated: true, opener: 'b', usable: ['b'], heading: null, main: 'm', expected: 'm' },
    { id: 'C49', navigated: false, opener: 'b', usable: [], heading: 'h', main: 'm', expected: 'h' },
  ])('$id selects focus return target', ({ navigated, opener, usable, heading, main, expected }) => {
    expect(returnTarget({ navigated, opener, actions: ['a', 'b', 'c'], usable: x => usable.includes(x), heading, main })).toBe(expected);
  });
  it('C50 omits unavailable location values', () => {
    expect(confirmText({ action: 'stop' })).toMatchObject({ worktree: '', branch: '' });
  });
});
