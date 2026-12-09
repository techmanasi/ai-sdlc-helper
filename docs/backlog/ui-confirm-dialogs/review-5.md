# Review 5: ui-confirm-dialogs

Verdict: **changes** (1 blocker, 0 missing tests)

## Blocker: Escape and Tab do nothing with a real keyboard event
Found in a real browser and confirmed in the code. `confirmController.key` in `web/ui/src/confirmDialog.ts:29` copies the event with `{...defaults, ...e}`. `ConfirmModal.tsx` passes the native `KeyboardEvent` (Preact does not wrap events). On that event, `key`, `shiftKey`, `ctrlKey`, `altKey` and `metaKey` are getters on the prototype, so spreading drops them and `key` is `undefined`. As a result:
- Escape does not cancel the dialog.
- Tab and Shift-Tab are not kept inside the dialog, so focus leaves to `body`.

The existing tests pass plain object literals, so they cannot catch this.

**Fix:** read the five fields explicitly before calling `dialogKey`.

**Tests to add:** use an event object whose fields are prototype getters, as a real `KeyboardEvent`'s are. They must show:
- Escape cancels without calling the API.
- Tab moves from the last action to the first.
- Shift-Tab moves from the first action to the last.
- Escape leaves the request open while the action is busy.

## Checked, no new findings
- The round 2 findings are fixed and tested. `confirmOutcome` handles refusals, the `refused` fallback, the toast and a null result. `confirmGuard` holds the restart guards. Choices are cleared only after a whole-run discard that was not refused. Tests C62–C81 cover this.
- The text, labels, worktree and branch, the cancel paths without an API call, the busy lock, retry after an error, and the focus return target are as reported in review 4.
- No `window.confirm` and no inline `confirm` state is left. `sdlc-ui.js` has been updated with the dialog selectors and functions.

## Not checked here
- PR screenshots of the per-stage Discard and whole-run Discard dialogs. Whoever opens the PR adds them.
