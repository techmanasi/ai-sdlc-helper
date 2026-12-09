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
| R6 | The web app's token cookie is also sent to other servers on the same loopback host | Not fixed: needs a design decision from the owner |
