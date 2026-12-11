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
| U2 | Warning that `gemini-4-hydrogen-medium` has no effort 'medium', on every start | Fixed (#320) |
| U3 | A stage tile keeps showing the old agent after the picker changes it, until the run resumes | Open |
| U4 | The board and index call this item a feature; its brief says improvement | Open |
| U5 | The run header shows the pull request twice | Fixed (#320) |
| U6 | The "Draft PR" notice breaks into five lines | Fixed (#320) |
| U7 | Review asked, as missing tests, for code to be moved first; Implement was skipped and the findings repeated | Fixed (#317), seen working |
| U8 | A fix round's red gate stop was labelled Process | Fixed (#318) |
| U9 | Escape and Tab did not work in the new dialogs, with Review passed and tests green | Fixed by the pipeline in #315, checked in a browser |
| U10 | Two web apps on one machine signed each other out | Fixed (#319) |
| U11 | The Resume menu of a finished run still shows an old red gate message | Fixed (#320) |
| U12 | A Sync during a run left an uncommitted file, so Resolve conflicts after Finalise stopped | Fixed (#322) |
| U13 | `git diff` leaves out uncommitted new files, so Review could miss them | Fixed (#323) |
| U14 | Cmd-K and Ctrl-K opened the command palette behind a confirmation dialog | Fixed by the pipeline in #315, checked in a browser |
| U15 | A resumed Implement says "model default" while it runs a named model | Open |

Also asked for by the owner during the run: a Sync button inside the CI step (#316).
