# Review 3: ui-confirm-dialogs

Verdict: **changes** (2 blockers, 0 missing tests)

The source has not changed since round 2. The two open findings come back as **blockers**, not missing tests: neither can be tested until the logic moves out of `Run.tsx` into an importable module. `decisions.md` skipped Implement because "tests already pass", but no test covers either behaviour, so that reason does not hold.

## Still fine
- `confirmDialog.ts` has no DOM dependencies. Its texts, confirm and safe labels match the spec table for all seven actions, and it shows the worktree and branch when the screen passes them. It covers open, safe cancel, Escape, backdrop, the busy lock, and error then retry (C36–C61).
- `ConfirmModal.tsx` has `role="dialog"`, `aria-modal`, and its title as the name. Focus starts on the safe action, the confirm button uses `btn-d`, and while busy no cancel or second confirm gets through. Focus goes back to the opener, then the nearest action, then the heading or main.
- No `window.confirm` and no inline `confirm` state is left. Opener buttons stay in place. Triage Discard and draft loading use the shared dialog.
- `test/confirm-dialog.test.ts` and `test/ui-automation.test.ts` both pass (exit 0).

## Blockers
1. **How a refused action is handled (`Run.tsx:431-445`).** The Run APIs report a refusal as `{ok:false, err}`. Only `onConfirmed` turns that into the dialog error, and no test runs it. Line 440 also reads `o.ok` without a null guard, while line 441 uses `o?.ok`. Move this into `confirmDialog.ts` and test:
   - the error text, and the `refused` fallback when `err` is empty
   - the toast taken from `out`
   - that a null result closes the dialog without an error
   - that choices are cleared only after a whole-run discard that was not refused
2. **Restart guards (`Run.tsx:432-435`).** The auto-accept-pending check and the launch-limit check exist only in component code. Move them into a `confirmDialog.ts` guard and test that a guarded restart keeps the dialog open with the message and never calls `api.restart`.

## Not checked here
- PR screenshots of the per-stage Discard and whole-run Discard dialogs. Whoever opens the PR adds them.
