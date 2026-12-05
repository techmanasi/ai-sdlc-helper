# Plan: the most critical open findings (2026-12-06)

21 open side-agent findings were checked by running them against `main`. The five most critical:

| Item | Problem | How it is handled |
|---|---|---|
| H29 | the global `ai-sdlc-helper` link points at a worktree 107 commits behind `main` | the owner relinks it; no code change |
| H22 | the Review fix-loop limit starts again on every start; a missing-test finding cannot pass the red gate | built on the run of `fix-loop-red-gate-kind`; not duplicated here |
| H21 | the committed cost record misses agent work after the last stage commit | fix 1 |
| P21c | forgetting a PR status while it is being refreshed lets the old status be cached | fix 2 |
| P19b | the Completed detail request holds the web server for 0.08 to 1.45 s | fix 3 |

Found while checking: `GIT_EDITOR` in the environment overrides `-c core.editor=true`, so continuing a rebase after
resolving a conflict can fail or open an editor (fix 4). The copy cleanup that froze the server was removed with #277.

Each fix is its own pull request into `feat/overnight-fixes`.

## 1. Cost record complete at the end of a run
`docs/backlog/cost-record-last-stretch`. Done when a run that ends or stops after Implement or Review leaves a committed
cost record holding every recorded agent round; a failure to commit or push it is shown and kept, and never fails a run
that otherwise passed.

## 2. A forgotten PR status stays forgotten
`src/pipeline/finalise.ts`. Done when a refresh that started before `forgetPrStatus` cannot write its answer to memory or
to the status files, and a later read asks again.

## 3. Completed detail without blocking
Gather the git facts with asynchronous calls, keep the synchronous path for the command line with the same answer, and
resolve git's path once per `PATH` value. Done when no detail request holds the event loop for more than 100 ms on this
repository, measured before and after.

## 4. The pipeline's git never opens an editor
Done when rebase, rebase --continue and pull --rebase succeed with `GIT_EDITOR` and `GIT_SEQUENCE_EDITOR` set to a
failing command, without changing the environment given to agents or to the project's commands.
