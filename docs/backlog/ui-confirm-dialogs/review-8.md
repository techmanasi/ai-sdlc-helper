# Review 8: ui-confirm-dialogs

Verdict: **pass** (0 blockers, 0 missing tests)

## Summary
- **P2 resolved**: [ConfirmModal.tsx](file:///Volumes/Work/Projects/trials/ai-sdlc-helper-sdlc/ui-confirm-dialogs/web/ui/src/ConfirmModal.tsx#L20-L25) now registers a capture-phase `keydown` listener on `window` while the dialog is open (both idle and busy) and calls [`suppressConfirmShortcut`](file:///Volumes/Work/Projects/trials/ai-sdlc-helper-sdlc/ui-confirm-dialogs/web/ui/src/confirmDialog.ts#L20-L25) to `preventDefault()` and `stopPropagation()` on `Ctrl-K` and `Cmd-K` before the shortcut can reach `App.tsx`.
- **Tests**: `test/confirm-dialog.test.ts` (`C86`–`C90`) verifies `suppressConfirmShortcut` using prototype-backed `KeyboardEvent`-like getters for both `Ctrl-K` and `Cmd-K` in idle and busy states, as well as leaving ordinary keys untouched.

## Verified
- `ai-sdlc-helper run --file test/confirm-dialog.test.ts`: 89 passed, 0 failed, 0 skipped.
- `ai-sdlc-helper run --file test/ui-automation.test.ts`: 9 passed, 0 failed, 0 skipped.
- `graft grep "window.confirm"`: no hits across indexed files.

## Note (PR description)
- PR review P3 requests attaching screenshots of both the per-stage Discard and whole-run Discard dialogs to the PR description per `docs/backlog/ui-confirm-dialogs/specs-1.md:40`.
