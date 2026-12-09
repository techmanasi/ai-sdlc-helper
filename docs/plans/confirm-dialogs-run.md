# ui-confirm-dialogs run (2026-12-10)

Base branch for tool fixes: `feat/confirm-dialogs-run`. The task itself (`sdlc/ui-confirm-dialogs`) and the final PR
into `main` wait for the user.

1. Agents run unattended: Codex auto-approval is always allowed (removes #304); agy may read its own skills.
2. Run `ui-confirm-dialogs` from the web app on a build of this branch.
3. Record each finding below, fix tool findings here, repeat until none are left.
4. One more independent review of the result.

## Findings

### Second review of `main` (codex, 2026-12-10): 6 reported

| # | Finding | Outcome |
|---|---------|---------|
| R1 | Discard removes a checkout put at the run's old worktree path | Not fixed: a run's worktree belongs to the pipeline (owner's rule) |
| R2 | Discard and triage cleanup run `git worktree prune` for the whole repository | Fixed |
| R3 | Discard's `git branch <name> <tip>` stops working once git collects the commit | Fixed: kept under `refs/sdlc-discarded/` |
| R4 | On Windows, Stop can kill an unrelated process that reused the pid | Not fixed: Windows is untested and the README says so |
| R5 | Branch sync drops changes that exist only in a hand-made local merge commit | Not fixed: same owner's rule as R1 |
| R6 | The web app's token cookie is also sent to other servers on the same loopback host | Accepted by the owner, 2026-12-10: local only (the server listens on 127.0.0.1) |

### Run of `ui-confirm-dialogs`

| # | Finding | Outcome |
|---|---------|---------|
| U1 | agy's account is not eligible: Spec stopped as a generic Process failure, nothing in errors.log | Fixed (#314); Spec and Implement run on codex for this run |
| U2 | Warning that `gemini-4-hydrogen-medium` has no effort 'medium', on every start | Open |
| U3 | A stage tile keeps showing the old agent after the picker changes it, until the run resumes | Open |
| U4 | The board and index call this item a feature; its brief says improvement | Open |
