# Shared confirmation dialogs

## Scope

Replace the inline confirmations for Stop, Undo, per-stage Discard, Restart, whole-run Discard, and triage Discard, and replace the browser confirmation for loading a draft into an edited form, with one shared confirmation dialog component in `web/ui/src`. Preserve each action's existing behavior. Leave the existing run-level override and resume-stage dialogs unchanged. No `window.confirm` remains in `web/ui/src`.

The original action button remains in place while its dialog is open; opening a dialog does not swap buttons or shift the layout. `Run.tsx` no longer uses its `confirm` state for inline confirmation modes.

## Dialog behavior

The dialog has `role="dialog"`, `aria-modal="true"`, and an accessible name supplied by its title. Its warning and actions appear together. Focus moves into the dialog on opening, initially to the safe action. Tab stays inside the dialog using the existing `dialog.ts` focus and keyboard behavior. Escape, clicking the backdrop, or activating the safe action cancels without invoking the action. On close, focus returns to the opening button if it still exists; otherwise, after navigation focus moves to the destination page's main heading or main content, or, when staying on the page, to the nearest remaining action.

The confirm button uses the danger style `btn-d`. Opening the dialog and pressing Enter with initial focus on the safe action must not confirm. Confirmation requires an explicit click on the confirm button or Enter or Space while that button is focused.

After confirmation, show the busy state on the confirm button while the action runs. During that time, the dialog cannot be dismissed by the safe action, Escape, or backdrop click, and the action cannot be started again. If the action fails, keep the dialog open, display the error in it, and allow the user to retry or cancel. A successful action retains its existing outcome and closes the dialog.

## Actions and warnings

Show the worktree path and branch where the screen already knows them. Describe only the consequences and recovery guarantees below; do not promise additional recovery.

| Opening action | Confirm label | Safe label | Dialog warning / outcome |
| --- | --- | --- | --- |
| Stop | Confirm stop | Keep running | Stops the running agent. The worktree, branch, and files remain, and the run can be resumed. |
| Undo | Confirm undo | Keep it | Restores the branch and files to their state before the last start, stopping the run if it is running. What is thrown away is saved in git. |
| Discard <stage> | Confirm: discard <stage> | Keep it | Deletes only the uncommitted files made by that stage. Other stages and commits remain. |
| Restart | Confirm: discard and start again | Keep it | Deletes the worktree and branch, saves the branch tip, and starts again from Spec. |
| Discard (whole run) | Confirm discard | Keep it | Deletes the worktree, branch, and run record; the branch tip is saved. |
| Discard (triage) | Yes, discard | No | Deletes the triage run, its worktree, and drafts; this cannot be undone. |
| Load draft into an edited form | Replace | Cancel | Title: “Replace current form?” Confirming replaces the current form with the draft without saving the current form. Cancelling leaves the form unchanged. |

Loading a draft into an unedited form continues without a confirmation. For all listed actions, cancelling never calls the action's API function or applies the draft.

## Acceptance criteria

- Each listed action uses the shared dialog, with its corresponding confirm and safe labels and the relevant warning above. The applicable worktree path and branch are shown when already known to the screen.
- Opening, safe cancellation, Escape, backdrop cancellation, focus containment and restoration, explicit confirmation, busy protection, failure, retry, and cancellation after failure behave as described above. No action runs on cancellation or twice while busy.
- Stop, Undo, both kinds of Discard on the Run page, Restart, triage Discard, and draft replacement preserve the action outcomes and recovery statements specified above. The UI makes no claim of a run without a record.
- A plain `web/ui/src` dialog-state module, without DOM dependencies, supports and is tested for open, confirm, cancel, Escape, backdrop, busy cancellation prevention, and error followed by retry. Each listed action is tested through that module for its dialog text and confirm label, and for cancellation without an API call.
- Update `tools/UI-automation/sdlc-ui.js` selectors and functions for the dialog controls in the same change; `test/ui-automation.test.ts` passes.
- The PR description includes screenshots of at least the per-stage Discard and whole-run Discard dialogs.
