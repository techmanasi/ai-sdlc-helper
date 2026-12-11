# Review 4: ui-confirm-dialogs

Verdict: **pass** (0 blockers, 0 missing tests)

## Round 3 blockers: fixed
1. **Handling a refused action.** This logic moved from `Run.tsx` into `confirmOutcome` in `web/ui/src/confirmDialog.ts`. `onConfirmed` now uses `o?.ok` everywhere, so a null result is safe. Tests C62–C74 cover:
   - the error text and the `refused` fallback;
   - retry after a refusal;
   - the toast taken from the last `out` line;
   - a null or undefined result closing the dialog;
   - choices cleared only after a whole-run discard that was not refused.
2. **Restart guards.** The auto-accept-pending and launch-limit checks moved to `confirmGuard`. Tests C75–C76 show that a blocked restart keeps the dialog open with the message and never calls `api.restart`. Tests C77–C81 show that the guard applies only to restart.

## Checked
- `confirmDialog.ts` has no DOM dependencies. Its titles, warnings, confirm labels and safe labels match the spec table for all seven actions. The worktree and branch appear wherever the screen passes them.
- Each action has tests for confirming, and for cancelling with the safe button, Escape or a backdrop click. Cancelling never calls the API or applies the draft. The busy lock, error then retry, reopening after an error, and Tab and Shift-Tab wrapping are also tested.
- `ConfirmModal.tsx`:
  - The dialog has `role="dialog"`, `aria-modal` and a title. Initial focus goes to the safe action, and the confirm button uses `btn-d`.
  - While busy, the buttons are `aria-disabled` and the controller ignores cancel and a second confirm.
  - On close, focus goes back to the opener if it still exists. Otherwise it goes to the nearest remaining action, then to the page heading or `main`.
- No `window.confirm` and no inline `confirm` state is left in `web/ui/src`. The opener buttons stay in place.
- `sdlc-ui.js` has the dialog selectors plus `confirmDialog`, `confirmAccept` and `confirmCancel`. `test/confirm-dialog.test.ts` and `test/ui-automation.test.ts` both pass (exit 0).

## Notes (not blocking)
- Triage discard: if `refresh()` fails after a successful `triageDiscard`, the dialog shows that error, and Retry calls discard on a run that is already gone. The old inline flow behaved the same way.
- `NewItem` can mount two dialogs, the triage discard and the draft replace, and both use `id="confirm-title"`. Only one can be open at a time in practice.

## Not checked here
- PR screenshots of the per-stage Discard and whole-run Discard dialogs. Whoever opens the PR adds them.
