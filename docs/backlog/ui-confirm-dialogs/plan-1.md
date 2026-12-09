# Plan: shared confirmation dialogs

Spec: `specs-1.md`. Decisions: `decisions.md`.

## Shape

| File | Change |
| --- | --- |
| `web/ui/src/confirmDialog.ts` | new, DOM-free: texts, dialog state, action-to-API mapping, focus-return choice |
| `web/ui/src/ConfirmDialog.tsx` | new: the one shared component and `useConfirm` hook |
| `web/ui/src/Run.tsx` | Stop, Undo, stage Discard, Restart, run Discard use it |
| `web/ui/src/NewItem.tsx` | triage Discard and draft replacement use it |
| `web/ui/src/styles.css` | `aria-disabled` button style, wrapping for paths |
| `tools/UI-automation/sdlc-ui.js` | selectors and functions |
| `test/confirm-dialog.test.ts` | new |
| `test/ui-automation.test.ts` | one new case |

The override and resume-stage dialogs (`Run.tsx` `forceAsk`, `resumeAsk`) and the stop card's `cardAsk` (`#stop-card-confirm`) stay as they are.

## Step 1: `web/ui/src/confirmDialog.ts`

Import `dialogKey`, `KeyInput`, `DialogAction` from `./dialog.js`. Use `.js` extensions, as `recovery.ts` does, so `tsc -p test` resolves them. No DOM globals.

### Requests and text

```ts
interface Where { worktree?: string | null; branch?: string | null }
export type ConfirmRequest =
  | ({ action: 'stop' | 'undo' | 'restart' | 'discard-run' } & Where)
  | ({ action: 'discard-stage'; stageKey: string; stage: string } & Where)
  | ({ action: 'discard-triage'; runId: string } & Where)
  | { action: 'load-draft' };

export interface ConfirmText { title: string; warning: string; confirmLabel: string; safeLabel: string; busyLabel: string; worktree: string; branch: string }
export function confirmText(r: ConfirmRequest): ConfirmText
```

`worktree` and `branch` are `''` when not given (always for `load-draft`).

| action | title | warning (exact) | confirm | safe | busy |
| --- | --- | --- | --- | --- | --- |
| stop | Stop the run? | Stops the running agent. The worktree, branch, and files remain, and the run can be resumed. | Confirm stop | Keep running | Stopping… |
| undo | Undo the last start? | Restores the branch and files to their state before the last start, stopping the run if it is running. What is thrown away is saved in git. | Confirm undo | Keep it | Undoing… |
| discard-stage | Discard `<stage>`? | Deletes only the uncommitted files made by that stage. Other stages and commits remain. | Confirm: discard `<stage>` | Keep it | Discarding… |
| restart | Restart the whole run from Spec? | Deletes the worktree and branch, saves the branch tip, and starts again from Spec. | Confirm: discard and start again | Keep it | Restarting… |
| discard-run | Discard the entire run? | Deletes the worktree, branch, and run record; the branch tip is saved. | Confirm discard | Keep it | Discarding… |
| discard-triage | Discard the triage run? | Deletes the triage run, its worktree, and drafts; this cannot be undone. | Yes, discard | No | Discarding… |
| load-draft | Replace current form? | Confirming replaces the current form with the draft without saving the current form. Cancelling leaves the form unchanged. | Replace | Cancel | Replacing… |

### State

```ts
export interface ConfirmState<R> { request: R | null; busy: boolean; error: string }
export function confirmController<R extends ConfirmRequest>(onChange: (s: ConfirmState<R>) => void)
```

It holds the state in a closure, so a second click is refused synchronously, before any re-render. Each change calls `onChange` with a new object. Methods:

- `state()`
- `open(request)`: ignored while busy; clears the error.
- `cancel(): boolean`: closes; returns false and does nothing while busy or closed.
- `backdrop(onBackdrop: boolean)`: calls `cancel()` only when the click target is the backdrop itself.
- `key(e: KeyInput, items, focused): DialogAction<T>`: returns `dialogKey(...)` and calls `cancel()` on `close`.
- `confirm(work: (request: R) => unknown): Promise<void>`: no-op when closed or busy. Sets `busy`, clears the error and awaits `work`. On success it closes. On a throw it keeps the request, sets `busy: false` and sets `error` to the message.

### Calls

```ts
export interface ConfirmApi {
  stop(project: string, slug: string): Promise<unknown>;
  undo(project: string, slug: string): Promise<unknown>;
  discardStage(project: string, slug: string, stage: string): Promise<unknown>;
  restart(project: string, slug: string, from: undefined, env: Record<string, string>): Promise<unknown>;
  discard(project: string, slug: string): Promise<unknown>;
  triageDiscard(project: string, runId: string): Promise<unknown>;
}
export function confirmedCall(r: ConfirmRequest, api: ConfirmApi, ctx: { project: string; slug?: string; env?: Record<string, string>; applyDraft?: () => void }): Promise<unknown>
export function actionLabel(r: ConfirmRequest): string  // 'Stop', 'Undo', `Discard ${stage}`, 'Restart', 'Discard'; used for busy and toasts
export function loadDraft(edited: boolean, apply: () => void, ask: () => void): void  // ask when edited, else apply
```

`confirmedCall` is the only place that maps an action to its API function. `load-draft` calls `ctx.applyDraft()`.

### Focus return

```ts
export function returnTarget<T>(o: { navigated: boolean; opener: T | null; actions: readonly T[]; usable: (x: T) => boolean; heading: T | null; main: T | null }): T | null
```

- Not navigated and the opener is usable: the opener.
- Not navigated otherwise: the nearest usable entry in `actions` around the opener's index (after first, then before, widening).
- Navigated, or nothing usable: `heading ?? main`.

A disabled opener counts as gone, because it cannot take focus (for example Stop after a successful stop).

## Step 2: `web/ui/src/ConfirmDialog.tsx`

### `useConfirm<R>()`

Returns `{ state, ctl, ask(request, opener: HTMLElement) }`.

- Create the controller once: `useState(() => confirmController<R>(setState))`.
- `ask` records the following in a ref before the dialog renders, then calls `ctl.open`:
  - the opener;
  - `document.querySelectorAll('main button, main a.btn')`, as an array;
  - `location.hash`.
- Pass the opener from `e.currentTarget`. Do not read `document.activeElement`, since Safari does not focus clicked buttons.

### `ConfirmDialog` (props: the hook's result and `onConfirm(request)`)

Renders nothing when `state.request` is null. Otherwise:

```tsx
<div class="overlay confirm-overlay" role="dialog" aria-modal="true" aria-labelledby="confirm-title" aria-describedby="confirm-warning" tabIndex={-1} ref={root}
     onClick={e => ctl.backdrop(e.target === e.currentTarget)} onKeyDown={...}>
  <section class="pn dialog dialog-s">
    <div class="ph"><h2 id="confirm-title">{title}</h2></div>
    <div class="pb col">
      <p class="small s-failed" id="confirm-warning">{warning}</p>
      {worktree && <p class="small muted confirm-path confirm-worktree">Worktree <span class="mono">{worktree}</span></p>}
      {branch && <p class="small muted confirm-path confirm-branch">Branch <span class="mono">{branch}</span></p>}
      <ErrorBox error={state.error} />
      <div class="row" style={{ justifyContent: 'flex-end' }}>
        <button type="button" class="btn confirm-safe" aria-disabled={state.busy} onClick={() => ctl.cancel()}>{safeLabel}</button>
        <button type="button" class="btn btn-d confirm-go" aria-disabled={state.busy} aria-busy={state.busy} onClick={() => ctl.confirm(onConfirm)}>
          {state.busy ? <><Spinner /> {busyLabel}</> : confirmLabel}
        </button>
```

- Write the ids literally (`id="confirm-title"`), because the UI-automation drift test matches the source.
- Use `aria-disabled`, not `disabled`, while busy. A disabled focused button drops focus to `body`, and Tab would then leave the dialog. The controller already refuses both cancel and a second confirm.
- `onKeyDown`: follow the pattern in `Projects.tsx` `EditorDialog`, with `wrappers` and `focusable`, and `ctl.key` in place of `dialogKey`. Call `preventDefault()` for `close`, `focus` and `prevent`.
- No `<form>`, so Enter only activates the focused button.
- Focus lives in an inner component (or an effect keyed on open/closed):
  - On open, focus the safe button.
  - In the cleanup (every close, and unmount by navigation), run `setTimeout(restore, 0)` so the openers have re-rendered.
  - `restore` calls `returnTarget`. `usable` means `isConnected`, not `:disabled`, and `getClientRects().length > 0`. `navigated` means the hash changed, `heading` is `main h1` and `main` is `main`.
  - Set `tabindex="-1"` on a heading or `main` before focusing it.

### `styles.css`

- Add `.btn[aria-disabled="true"] { opacity: .55; cursor: not-allowed; }`.
- Add `.confirm-path { margin: 0; overflow-wrap: anywhere; }`.

## Step 3: `web/ui/src/Run.tsx`

1. Replace the `confirm` state (line 240) with `const confirmation = useConfirm();`. It must stay above the `if (!v)` return.
2. In `act`, remove `setConfirm('')`. Otherwise `act` and `launch` are unchanged for their other users.
3. Next to `act`, add `actConfirmed(label, work)`. It reports failure by throwing, so the dialog can show it:
   - `setBusy(label)`, then `await work()`.
   - If `ok === false`, `await load(true)` and throw `new Error(`${label}: ${err.join(' ') || 'refused'}`)`.
   - Otherwise toast the last `out` line and `await load(true)`.
   - `finally { setBusy(''); }`
4. Add `onConfirmed(r)`:
   - For `restart`, apply the same guards as `launch`, but throw: `autoPending !== null` gives 'Saving auto-accept; try again in a moment', and `!canLaunch` gives `limitError`.
   - Call `actConfirmed(actionLabel(r), async () => { const o = await confirmedCall(r, api, { project, slug, env: envObj }); ... })`.
   - For `discard-run`, keep `if (o.ok !== false) setEnv(withoutChoices)`.
   - Return `o`.
5. Openers. Each is always the single original button, with its current class, label and `disabled` rule. Its `onClick` is `e => confirmation.ask({...}, e.currentTarget)`, with `worktree: v.worktree, branch: v.branch`:
   - Stop (lines 897-899).
   - Undo last start (lines 900-902). Keep `v.undo &&` and the `title`.
   - Restart whole run from Spec… and Discard entire run… (lines 948-957).
   - Discard `<stage>`… (lines 1059-1061), with `stageKey: s.key, stage: s.name`. Keep the visibility condition at line 1058.
6. Delete the three inline warning paragraphs (lines 959-961).
7. Render `<ConfirmDialog {...confirmation} onConfirm={onConfirmed} />` beside the `resumeAsk` block (about line 1737). `onConfirm` is read at click time, so a retry uses the current `envObj` and guards.

## Step 4: `web/ui/src/NewItem.tsx`

### `TriageDrawer`

- Replace `confirmDiscard` with `useConfirm()`.
- The Discard button (lines 192-198) is always rendered. It calls `ask({ action: 'discard-triage', runId: id, worktree: run.worktree }, e.currentTarget)`.
- `onConfirm` does the following. It does not use `act`, which swallows errors into the drawer.
  - `setBusy(true); setError('')`.
  - `await confirmedCall(r, api, { project })`.
  - Reset as today: `setRun(null); setState(''); setDrafts([]); setItems([]); setQuestions(null); setLog([])`.
  - `await refresh()`.
  - `finally setBusy(false)`.
- Render `<ConfirmDialog>` inside the drawer's `<section>`, outside the `{run && ...}` block, so it survives the run state changing.
- Change the prop to `onLoad: (d: Draft, opener: HTMLElement) => void`. "Load into form" passes `e.currentTarget`.

### `NewItem`

- Add `useConfirm<{ action: 'load-draft'; draft: Draft }>()`.
- `applyDraft(d)` is the current body of `onLoad` after the `window.confirm` line.
- `onLoad = (d, opener) => loadDraft(edited, () => applyDraft(d), () => confirmation.ask({ action: 'load-draft', draft: d }, opener))`.
- `onConfirm = r => confirmedCall(r, api, { project, applyDraft: () => applyDraft(r.draft) })`.
- Render `<ConfirmDialog>` at the end of the page root.

After this step, `window.confirm` no longer appears in `web/ui/src`.

## Step 5: `tools/UI-automation/sdlc-ui.js`

- Bump `VERSION`.
- Add to `SELECTORS`:
  - `confirmDialog: '.confirm-overlay[role="dialog"]'`
  - `confirmTitle: '#confirm-title'`
  - `confirmWarning: '#confirm-warning'`
  - `confirmWorktree: '.confirm-worktree'`
  - `confirmBranch: '.confirm-branch'`
  - `confirmSafe: '.confirm-safe'`
  - `confirmGo: '.confirm-go'`
- Add these functions and export them in `api`:
  - `confirmDialog()`: returns `{ title, warning, worktree, branch, safe, confirm, busy, errors }`, or null when closed.
  - `confirmAccept()`: clicks `.confirm-go`. It throws when there is no dialog or it is busy (`aria-disabled="true"`).
  - `confirmCancel()`: the same for `.confirm-safe`.
- In `snapshot()`, add `confirm` to `base` when a dialog is open, so run and New item screens both report it.

## Step 6: tests

### `test/confirm-dialog.test.ts` (new; imports `../web/ui/src/confirmDialog.js`)

The API fake has one `vi.fn()` per `ConfirmApi` method.

State:
- `open` sets the request.
- `cancel`, `key` with Escape, and `backdrop(true)` each close without running the work.
- `backdrop(false)` and other keys leave the dialog open.
- Tab at the last item returns a `focus` action.
- While `confirm` is pending (a deferred promise): `busy` is true; `cancel`, Escape and backdrop do nothing; `open` is ignored; a second `confirm` does not call the work again.
- A rejection keeps the dialog open with the error and `busy: false`. A retry clears the error, calls again and closes on success. Cancel after a failure closes.

Each of the seven actions, table-driven:
- `confirmText` gives the exact title, warning, confirm and safe labels, plus worktree and branch when given and `''` when not.
- Open then cancel (each of the three ways) with `confirm` wired to `confirmedCall` and the fake: no fake method or `applyDraft` is called.
- Open then confirm: exactly the one expected method is called once with the expected arguments (`applyDraft` for the draft).

Helpers:
- `loadDraft(false, ...)` applies and does not ask. `loadDraft(true, ...)` asks and does not apply.
- `returnTarget`: usable opener; disabled or removed opener goes to the nearest action after, then before; navigated goes to the heading, else main.

### `test/ui-automation.test.ts`

Add a case: the seven selector keys exist, and `help()` names `confirmDialog`, `confirmAccept` and `confirmCancel`. The existing drift test checks the classes and ids against the markup.

### Run

- `ai-sdlc-helper run --file test/confirm-dialog.test.ts`
- `ai-sdlc-helper run --file test/ui-automation.test.ts`
- `npm run typecheck` and `npm run lint`. The full suite runs in CI.

## Step 7: docs (checked in Review, no tests)

- `CHANGELOG.md`, under `## [Unreleased]`: the confirmations are now one dialog, and a failed or refused action stays in the dialog for retry.
- `docs/web-ui.md`: line 25 ("Stop (second press confirms)") and line 178 now describe the confirmation dialog.

## Step 8: check in the browser and screenshots

Run `npm run build:ui`, then with `sdlcUI` and the keyboard check:

- No layout shift when a dialog opens.
- The safe button has initial focus, and Enter there cancels.
- Tab stays inside the dialog, including while busy.
- Escape and backdrop cancel.
- Focus returns to the opener, or to the nearest action after Stop or a discard.

Do not confirm a destructive action on a real run of the user's. The PR description carries screenshots of at least the per-stage Discard and whole-run Discard dialogs.

## Dependencies

- none
