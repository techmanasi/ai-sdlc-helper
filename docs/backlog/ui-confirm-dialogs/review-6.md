# Review 6: ui-confirm-dialogs

Verdict: **pass** (0 blockers, 0 missing tests)

## Verified fixes since round 5
- `confirmController.key` in `web/ui/src/confirmDialog.ts` now reads `key`, `shiftKey`, `ctrlKey`, `altKey`, and `metaKey` explicitly instead of spreading the `KeyboardEvent`, so Escape and Tab/Shift-Tab work with native `KeyboardEvent` instances whose fields are prototype getters.
- `test/confirm-dialog.test.ts` adds `FakeKey` with prototype getters and tests `C82`–`C85` covering Escape cancellation, Tab/Shift-Tab wrapping, and busy-state Escape protection.

## Checked, no findings
- Shared dialog component (`web/ui/src/ConfirmModal.tsx`) and state module (`web/ui/src/confirmDialog.ts`) implement all seven listed actions with the required titles, warnings, confirm/safe labels, worktree/branch display, focus management, busy protection, error display, and retry/cancel behavior.
- `web/ui/src/Run.tsx` and `web/ui/src/NewItem.tsx` wire all seven actions through `useConfirm` / `ConfirmDialog` without `window.confirm` or inline `confirm` state, while leaving the run-level override and resume-stage dialogs unchanged.
- `tools/UI-automation/sdlc-ui.js` includes the dialog selectors and `confirmDialog` / `confirmAccept` / `confirmCancel` helpers.
- Targeted test runs after the final state pass:
  - `ai-sdlc-helper run --file test/confirm-dialog.test.ts`: 84 passed, 0 failed, 0 skipped.
  - `ai-sdlc-helper run --file test/ui-automation.test.ts`: 9 passed, 0 failed, 0 skipped.

## Not checked here
- PR description screenshots for the per-stage Discard and whole-run Discard dialogs (added when opening/updating the PR).
