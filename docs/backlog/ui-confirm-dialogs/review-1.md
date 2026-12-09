# Review 1: ui-confirm-dialogs

Verdict: **changes** (no blockers, 2 missing tests)

## What is there
- `web/ui/src/confirmDialog.ts` is a DOM-free module: texts for all 7 actions match the spec table, a controller (open, cancel, Escape through `dialog.ts`, backdrop, busy lock, error and retry), `confirmedCall`, `loadDraft`, `returnTarget`.
- `ConfirmModal.tsx` renders `role="dialog"`, `aria-modal`, a title-labelled name, focus starts on the safe action, `btn-d` confirm, and busy uses `aria-disabled` and a spinner. Enter on the safe button cancels it rather than confirming.
- Run.tsx no longer has `confirm` state. The opener buttons stay where they are, Stop/Undo/Discard stage/Restart/Discard run go through the dialog with worktree and branch, and the triage Discard and the draft load in NewItem.tsx use it too. No `window.confirm` is left in `web/ui/src`.
- `sdlc-ui.js` adds selectors plus `confirmDialog`/`confirmAccept`/`confirmCancel`.
- Tests pass: `test/confirm-dialog.test.ts` and `test/ui-automation.test.ts` (both exit 0).

## Missing tests
1. **Refusal outcomes are untested.** The run APIs return `{ok:false, err}` instead of throwing. Only `Run.tsx` `onConfirmed` turns that into a dialog error, and no test runs it. The module tests cover only thrown errors. Move this into `confirmDialog.ts` and test it.
2. **Restart guards and discard-run env reset are untested.** These come from the old `launch()`: the auto-accept-pending and launch-limit checks, and `setEnv(withoutChoices)` after a successful discard. They now live only in component code.

## Not checked here
- PR screenshots of the per-stage Discard and whole-run Discard dialogs. Whoever opens the PR adds them.
