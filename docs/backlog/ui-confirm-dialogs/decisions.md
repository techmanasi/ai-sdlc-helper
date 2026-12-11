# Decisions for ui-confirm-dialogs

## Round 1 (2026-12-10)

### Q1: Loss and recovery details
For each of the seven actions, what exact consequences and recovery guarantees should the dialog describe, including the applicable worktree path and branch, affected files, run record, drafts, and whether a branch tip or other recovery copy is saved? This determines the warning text and prevents promising recovery where it is not guaranteed.
**Suggested:** Preserve the existing action semantics and any verified recovery guarantees; show the applicable path and branch when available, distinguish permanently lost data from recoverable data, and state explicitly when an action cannot be undone.
**Answer:** State what each action does today and promise nothing more. Stop: stops the running agent; the worktree, branch and files stay and the run can be resumed. Undo: puts the branch and files back as they were before the last start (stops the run if running); what is thrown away is saved in git. Discard <stage>: deletes only the uncommitted files that stage made; other stages and commits stay. Restart: deletes the worktree and the branch (its tip is saved), then starts over from Spec. Discard run: deletes the worktree, the branch (its tip is saved) and the run record. Triage Discard: deletes the triage run, its worktree and its drafts; it cannot be undone. Show the worktree path and branch where the screen already knows them.

### Q2: Existing ad hoc dialogs
Should the existing run-level override and resume-stage dialogs also move to the shared confirm component? The brief presents this as optional, so the implementation scope and acceptance criteria are unclear.
**Suggested:** Leave those two dialogs unchanged in this feature and migrate only the seven listed actions.
**Answer:** Accepted the suggestion: Leave those two dialogs unchanged in this feature and migrate only the seven listed actions.

### Q3: Draft replacement labels and saving
What title and confirm/cancel labels should replace the browser confirmation for loading a draft, and should confirming save the current form before replacing it? The existing prompt supplies no button labels or explicit preservation guarantee.
**Suggested:** Use title “Replace current form?”, confirm “Replace”, and cancel “Cancel”; replace the current form without saving it, matching the existing flow.
**Answer:** Accepted the suggestion: Use title “Replace current form?”, confirm “Replace”, and cancel “Cancel”; replace the current form without saving it, matching the existing flow.

### Q4: Focus when the opener disappears
Where should focus go after a successful action if its original button no longer exists, such as when the action navigates away or removes the run? Returning focus to the opener is impossible in that case.
**Suggested:** Return focus to the opening button when it still exists; otherwise move focus to the destination page's main heading or main content after navigation, or to the nearest remaining action when staying on the page.
**Answer:** Accepted the suggestion: Return focus to the opening button when it still exists; otherwise move focus to the destination page's main heading or main content after navigation, or to the nearest remaining action when staying on the page.

## Review round 1: Implement skipped (2026-12-09)

All findings were missing-test and their tests already pass on the current tree.
