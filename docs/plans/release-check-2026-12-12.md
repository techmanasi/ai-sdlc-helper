# Release check, 2026-12-12

Round 1 ran on main at 6493aea: a read-only codex review (gpt-6.2-astra) of everything since a284613 plus a packaged-install smoke test on Node 18.14, then two independent reviews of its eight findings (one Opus, one Sonnet, neither seeing the other). The raw material is in `.git/release-checks/2026-12-12-round1/`.

## Round 1 findings

| # | Finding | Opus | Sonnet | Decision |
|---|---|---|---|---|
| 1 | Discard resolves the branch tip by short name, so a tag named `sdlc/<slug>` wins; the tip is read before the stop, so a commit landing in between is not saved | partly, not a blocker | partly, not a blocker | Fix: use `refs/heads/<branch>`, read the tip after the stop |
| 2 | Branch sync drops its stash by position; another worktree's stash made in that gap shifts it | partly, not a blocker | partly, not a blocker | Fix: check the position still holds the sha before dropping |
| 3 | Sync PR writes `pr-comments.md` through a symlink committed on the run branch | partly, not a blocker | partly, not a blocker | Fix: refuse a symlink or a path leaving the worktree |
| 4 | A stage agent can write `logs/permissions.json`, which the launcher trusts | partly, hardening | partly, hardening | Parked: needs the permission state moved out of the worktree (several readers), a design change |
| 5 | Triage Discard trusts the worktree and branch recorded inside the agent-writable `run.json`, and falls back to `rm -rf` | blocker | partly | Fix: use the registry's path, check it is the triage worktree of that run, delete only what `git worktree list` knows |
| 6 | Triage recovery and Discard signal a pid without its start time | confirmed, narrow | confirmed, very unlikely | Fix: record and compare the start time |
| 7 | A valid slug `triage` shares `.git/sdlc-runs/triage.json` with the dashboard's triage registry; startup recovery rewrites the run record as `{}` | not a blocker | blocker | Fix: the registry gets its own file name; the slug stays valid |
| 8 | The dev server hands its sign-in URL to any local client | confirmed, dev only | confirmed, dev only | Parked: dev only (`scripts/` is not in the package; the endpoint exists only with `SDLC_DEV=1`). The fix written for it (branch `fix/rc-dev-signin`, not pushed) opens a new browser window on every server restart and lands on the API port instead of Vite, which changes the maintainers' dev loop and was not tried in a browser. Needs a decision on how the dev page should sign in |

Neither reviewer called findings 1, 2, 3, 6 or 8 a blocker; they differ on 5 and 7. Findings 1, 2, 3, 5, 6 and 7 are fixed in #326 and #327; 4 and 8 are parked, with reasons above.

Smoke test: the packaged build installs and runs on Node 18.14 with the `engines` warning (`>=18.18`, which `doctor` also states). A Node 18.18 was not available to test.

## Round 2 findings (feature branch at 6d9771b: main plus the round 1 fixes)

Codex reported 9 blockers; a fresh Opus and a fresh Sonnet reviewed them independently and agreed: **none is a release blocker**. Each needs a hand-moved worktree or checkout, a hostile agent, a race of milliseconds, Windows (README: untested), or an item named `triage` with an old pending run. Both confirmed the code paths are real.

| # | Finding | Opus | Sonnet | Decision |
|---|---|---|---|---|
| 1 | Triage Discard's `rm -rf` fallback after `git worktree move` plus a restored backup | partly | partly | Accepted: it deletes only the tool's own `triage-<id>` folder, already validated |
| 2 | An unreadable triage `run.json` leaves Start, Resume and Discard at 409 with no way out in the UI | confirmed, low likelihood | partly | Fix: Discard works from the validated registry pointer when `run.json` is unreadable |
| 3 | A CLI start of an item named `triage` overwrites an old pending triage registry | confirmed, very narrow | partly | Fix: migrate the old registry before the record is written |
| 4 | Windows: no process start time, so Discard can kill a reused pid | confirmed, Windows only | partly | Parked with the untested-Windows note |
| 5 | Stash drop still has a millisecond gap | partly | partly | Accepted: the commit stays reachable through the run's saved ref |
| 6 | Discard's `git branch -D` is unconditional after the tip is kept | partly | partly | Fix: delete the branch only if it is still at the kept tip |
| 7 | Sync PR writes into any directory at the recorded worktree path | partly | partly | Accepted: needs a hand-swapped checkout holding the tool's own file |
| 8 | Review rollback writes through a symlink | confirmed, hostile agent | partly | Accepted: an agent that can create a symlink can already do more |
| 9 | `rg --pre` (also `git grep -O`, `sort --compress-program`) runs a program under `Bash(rg:*)` | confirmed, hardening | partly | Parked with finding 4 of round 1: the same agents can write code and run the test command |

Also noted, not a blocker: the Claude launcher falls back to the permission mode `bypass`, which Claude does not accept, when a caller passes no mode. Every caller passes one today.

## Outcome

Round 2 findings 2, 3 and 6 were fixed in #328 and merged into this branch. Both independent reviewers found no release blocker in round 2, so there is no round 3. Parked, with reasons above: round 1 findings 4 and 8, round 2 findings 4 and 9. Not tested: Windows, Node 18.18.
