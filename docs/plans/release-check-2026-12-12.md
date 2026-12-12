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
