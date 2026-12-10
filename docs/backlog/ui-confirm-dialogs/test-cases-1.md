# Confirmation dialog test matrix

The automated cases exercise the planned DOM-free controller and the UI automation script. Each ID is a separate test or parameterized row.

| ID | Case |
| --- | --- |
| C1–C7 | Exact title, warning, labels, busy label and location for Stop, Undo, stage Discard, Restart, run Discard, triage Discard and draft replacement, respectively. |
| C8–C14 | Confirm each corresponding action and verify its sole API call and arguments, including draft application. |
| C15–C35 | For those seven actions in the same order, cancel via safe button, Escape and backdrop respectively; no action is invoked. |
| C36 | Opening publishes the request. |
| C37 | A click inside the dialog and an unrelated key do not close it. |
| C38 | Tab wraps from the last action to the first. |
| C39 | Pending confirmation blocks cancellation, Escape, backdrop, replacement and duplicate execution; success closes. |
| C40 | Failure remains visible and a retry clears the error and closes on success. |
| C41 | Cancellation after failure closes. |
| C42–C43 | Unedited draft applies immediately; edited draft asks first. |
| C44–C49 | Focus target selects usable opener, next action, previous action, navigation heading, navigation main, or fallback heading, respectively. |
| C50 | Missing location is represented by empty values. |
| C51 | Automation exposes the seven selectors and three confirmation commands. |
| C52–C58 | Action feedback labels for Stop, Undo, stage Discard, Restart, run Discard, triage Discard and draft replacement. |
| C59 | A closed controller rejects cancellation and does not run confirmation work. |
| C60 | Opening another request clears a prior error. |
| C61 | Shift-Tab wraps from the first action to the last. |
| C62 | A resolved stage-discard refusal displays its error, stays open and permits a successful retry. |
| C63 | A refusal without details displays the fallback message. |
| C64 | Success closes the dialog and returns the final output line as a toast. |
| C65–C66 | A whole-run discard with an undefined or null outcome closes and clears choices. |
| C67–C68 | A successful whole-run discard clears choices; a refusal throws before choices are cleared. |
| C69–C74 | Each other action leaves choices intact on success. |
| C75–C76 | Restart is blocked while auto-accept saves or the launch limit is reached; the error stays in the dialog and the API is not called. |
| C77–C80 | Stop, Undo, stage Discard and run Discard bypass the restart guards. |
| C81 | Restart is allowed when both guards pass. |
| C82 | Escape from a prototype-backed keyboard event closes without an API call. |
| C83 | Tab from a prototype-backed keyboard event wraps from confirm to safe. |
| C84 | Shift-Tab from a prototype-backed keyboard event wraps from safe to confirm. |
| C85 | Escape from a prototype-backed keyboard event cannot dismiss a busy dialog. |
| C86–C89 | Ctrl-K and Cmd-K from prototype-backed keyboard events prevent default and propagation while the dialog is idle and busy, respectively. |
| C90 | An ordinary key is not suppressed by the command palette shortcut handler. |

The new red cases require DOM-free exports `confirmOutcome(request, label, outcome)` and `confirmGuard(request, context)` in `confirmDialog.ts`, and the Run component must use them. `confirmOutcome` returns `{ toast?: string, clearChoices: boolean }` or throws for a refusal. Component wiring remains a review item because the helper tests alone do not establish that Run calls them.

The shortcut cases require a DOM-free `suppressConfirmShortcut(event): boolean` export that calls both event methods for Ctrl-K or Cmd-K and returns whether it suppressed the event. The modal must invoke it for keydown while open; verify that wiring in the browser.

## Review and browser checks

- Check the shared dialog's accessible name, modal semantics, danger styling, path wrapping and initial safe focus; Enter on the safe action cancels, and Enter or Space on confirm acts only when focused.
- Check Tab containment including during busy work, the busy indicator and error presentation, and focus restoration after navigation or removal of an action.
- Check each screen opens the shared dialog without replacing the original button or shifting layout, passes known locations, and preserves action outcomes and stated recovery guarantees. Verify override, resume-stage and stop-card dialogs remain unchanged and no browser confirmation remains.
- Exercise automation snapshot, accept, cancel and busy refusal against a running UI; capture the stage and whole-run discard screenshots for the PR. Do not confirm destructive actions on a real user run.
- Review documentation changes and the PR screenshots. Review test files for compliance with test-writing constraints; do not test those constraints by inspecting test files.
