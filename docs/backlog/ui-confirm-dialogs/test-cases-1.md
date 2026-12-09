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

## Remaining review findings

The controller tests do not cover Run's handling of resolved API outcomes. Review requires tests for each run action refusing with an error, a refusal with no error, a successful outcome, restart blocked while auto-accept is saving or the launch limit is reached, and the run discard's choices reset on success but not refusal. Those behaviors currently live inside `Run`'s `onConfirmed`, not in an importable DOM-free module. Extracting them requires a source change outside this task's permitted files; the existing controller tests do not prove them. These findings remain open.

## Review and browser checks

- Check the shared dialog's accessible name, modal semantics, danger styling, path wrapping and initial safe focus; Enter on the safe action cancels, and Enter or Space on confirm acts only when focused.
- Check Tab containment including during busy work, the busy indicator and error presentation, and focus restoration after navigation or removal of an action.
- Check each screen opens the shared dialog without replacing the original button or shifting layout, passes known locations, and preserves action outcomes and stated recovery guarantees. Verify override, resume-stage and stop-card dialogs remain unchanged and no browser confirmation remains.
- Exercise automation snapshot, accept, cancel and busy refusal against a running UI; capture the stage and whole-run discard screenshots for the PR. Do not confirm destructive actions on a real user run.
- Review documentation changes and the PR screenshots. Review test files for compliance with test-writing constraints; do not test those constraints by inspecting test files.
