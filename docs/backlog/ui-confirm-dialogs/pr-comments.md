# Pull Request Review Comments

PR: https://github.com/techmanasi/ai-sdlc-helper/pull/315
State: MERGED
Total comments: 1

## Discussion & Review Comments

### @imaimai86 (2026-12-09)

CI passes, but the confirmation dialog still has two keyboard issues.

- **P1 · Restore Escape and focus trapping.** In `web/ui/src/confirmDialog.ts:29`, spreading the native `KeyboardEvent` drops inherited properties such as `key` and `shiftKey`. Escape can therefore leave the dialog open, and Tab or Shift-Tab can move focus behind it. Read the fields directly and add a regression test using a native event or inherited getters. Cover Escape and both directions of Tab.
- **P2 · Block the command palette while a confirmation is open.** In `web/ui/src/ConfirmModal.tsx:37`, Ctrl-K and Cmd-K can bubble from a dialog button to the window listener and open the palette. This allows navigation away while an action is pending. Suppress the shortcut for the full time the confirmation is open and verify it in both idle and busy states.
- **P3 · Attach both Discard screenshots.** Please add the per-stage and whole-run Discard dialogs to the PR description so reviewers can compare the warnings, as required by `docs/backlog/ui-confirm-dialogs/specs-1.md:40`.
