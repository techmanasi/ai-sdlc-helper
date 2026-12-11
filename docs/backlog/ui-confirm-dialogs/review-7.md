# Review 7: ui-confirm-dialogs

Verdict: **changes** (1 blocker, 0 missing tests)

## Blocker
- **Block Ctrl-K / Cmd-K command palette shortcut while confirmation dialog is open** ([ConfirmModal.tsx](file:///Volumes/Work/Projects/trials/ai-sdlc-helper-sdlc/ui-confirm-dialogs/web/ui/src/ConfirmModal.tsx#L34-L40), [confirmDialog.ts](file:///Volumes/Work/Projects/trials/ai-sdlc-helper-sdlc/ui-confirm-dialogs/web/ui/src/confirmDialog.ts#L20-L37), [App.tsx](file:///Volumes/Work/Projects/trials/ai-sdlc-helper-sdlc/ui-confirm-dialogs/web/ui/src/App.tsx#L154-L161))
  - `ConfirmModal.tsx` only calls `e.preventDefault()` when `ctl.key(...)` returns an action other than `'none'`, and never calls `e.stopPropagation()`. For `Ctrl-K` or `Cmd-K`, `dialogKey` returns `{ kind: 'none' }`, so the `keydown` event bubbles from the dialog to the `window` listener in `App.tsx` and opens the command palette, allowing navigation away while a confirmation is open (idle or busy).
  - Put the suppression decision in a plain `web/ui/src` module (`web/ui/src/confirmDialog.ts`) so `ConfirmModal.tsx` suppresses `Ctrl-K` / `Cmd-K` (`preventDefault()` and `stopPropagation()`) for the whole time a confirmation is open (idle or busy).
  - Add a test in [confirm-dialog.test.ts](file:///Volumes/Work/Projects/trials/ai-sdlc-helper-sdlc/ui-confirm-dialogs/test/confirm-dialog.test.ts) using an event object whose `key`, `ctrlKey`, and `metaKey` are prototype getters (like a real `KeyboardEvent`) covering both `Ctrl-K` and `Cmd-K` in idle and busy states (and not suppressing when closed).

## Verified
- `ai-sdlc-helper run --file test/confirm-dialog.test.ts`: 84 passed, 0 failed, 0 skipped.
- `ai-sdlc-helper run --file test/ui-automation.test.ts`: 9 passed, 0 failed, 0 skipped.
- P1 (Escape and Tab/Shift-Tab with prototype-backed `KeyboardEvent` fields) is fixed in `web/ui/src/confirmDialog.ts` and tested in `test/confirm-dialog.test.ts` (`C82`–`C85`).

## Note (PR description)
- PR review P3 also requests attaching screenshots of both the per-stage Discard and whole-run Discard dialogs to the PR description per `docs/backlog/ui-confirm-dialogs/specs-1.md:40`.
