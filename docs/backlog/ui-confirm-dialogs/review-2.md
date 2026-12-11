# Review 2: ui-confirm-dialogs

Verdict: **changes** (no blockers, 2 missing tests, the same ones left open from round 1)

## What is there
- `confirmDialog.ts` has no DOM dependencies. Its texts match the spec table for all seven actions, and it shows the worktree and branch when the screen passes them. The controller covers open, safe cancel, Escape through `dialog.ts`, backdrop, the busy lock, and error then retry. It also has `confirmedCall`, `actionLabel`, `loadDraft` and `returnTarget`.
- `ConfirmModal.tsx` has `role="dialog"`, `aria-modal`, and `aria-labelledby` pointing at the title. Focus starts on the safe action. The confirm button uses `btn-d`. While busy, both buttons carry `aria-disabled` and the controller refuses to cancel or confirm again. Focus goes back to the opener, then the nearest action, then the heading or main.
- `Run.tsx` no longer has the `confirm` state. Opener buttons stay where they are. No `window.confirm` is left in `web/ui/src`. Triage Discard and draft loading in `NewItem.tsx` use the shared dialog. Triage discard still resets the drawer and refreshes.
- `sdlc-ui.js` adds the dialog selectors plus `confirmDialog`, `confirmAccept` and `confirmCancel`.
- `test/confirm-dialog.test.ts` and `test/ui-automation.test.ts` both pass (exit 0). New this round: C52–C61, covering action labels, the closed controller, error clearing and Shift-Tab wrap.

## Still missing (from round 1, not addressed)
1. **Resolved refusals.** Run APIs refuse by returning `{ok:false, err}`. Only `Run.onConfirmed` turns that into the dialog error, and no test runs it. For whole-run discard it also reads `o.ok` without a null guard. Move this into `confirmDialog.ts` and test the error text, the `refused` fallback, success closing, and a null result.
2. **Restart guards and the discard env reset.** The auto-accept-pending and launch-limit checks, and `setEnv(withoutChoices)` after a successful whole-run discard, exist only in component code and are untested.

`test-cases-1.md` records both as open. `decisions.md` says Implement was skipped because "tests already pass". That does not settle them: the behaviour was never moved into a module that can be tested.

## Not checked here
- PR screenshots of the per-stage Discard and whole-run Discard dialogs. Whoever opens the PR adds them.
