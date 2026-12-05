# Plan: stop git calls from freezing the web server

Status: planned, not built.

The web server answers every request on one thread, so a synchronous git call holds up every page and stream until it
returns. Two places matter.

## Measured (macOS, Node 22, 2026-12-05)

| Where | git first on `PATH` | 11 `PATH` folders before git |
|---|---|---|
| Completed detail request, this repository | 80 ms | 1.0 s |
| Completed detail request, branch changing 3000 files | not measured | 1.45 s |
| Completed list after the first load, 237 merged tasks | 0.9 s | 14.2 s |
| The same list with the copy cleanup switched off | not measured (restart load: 0.08 s) | 0.23 s |

- The detail request makes 16 synchronous git calls: base detection, branch lookup, `log`, three `diff`s and two
  `show`s, among others.
- On the machine measured, starting a bare `git` from Node took about 65 ms with a long `PATH`, against 6 ms by
  absolute path.
- The list figures come from `scripts/completed-probe.mjs --tasks 250`, whose tasks are made up.

## Step 1: the copy cleanup (do first, it is the larger freeze)

`clearMergedCopies` (src/runs/copies.ts, added in d03f3ba) queues, for every merged task, a synchronous
`git for-each-ref` on the server's thread. It runs once per process, so the freeze follows the first list or board
load after a start, or after a status turns to merged.

- Read the copy refs of all items with one asynchronous `git for-each-ref` over `refs/sdlc-steps/`, `refs/sdlc-killed/`
  and `refs/sdlc-checkpoints/` per batch of merged tasks.
- Delete, asynchronously, only for items that have copies.
- Keep today's rules: a running item is left alone, and a failure is kept in the registry's `errors.log` and retried.
- Test: with many merged tasks and no copies, the number of git calls does not grow with the number of tasks (a `git`
  stand-in that counts); a merged task with copies still loses them.

## Step 2: the detail request

`getCompletedTaskDetailAsync` (src/runs/completed.ts) only reads the PR status asynchronously, then calls the
synchronous `completedDetail`.

- Split `completedDetail` into gathering the git facts and building the answer from them, so the command line keeps its
  synchronous path and both build the same answer.
- Gather asynchronously with `execFileAsync`: the branch ref, then `log` and the three `diff`s at the same time.
- Include the calls reached indirectly: `pickBase`, `readBranchNames` (backlog/index.ts) and `readRunDoc`
  (runs/run-docs.ts).
- Tests: both paths give the same answer for the same repository; with a slow `git` stand-in, a timer keeps ticking
  during the request.

## Step 3 (decide after steps 1 and 2): resolve git once

Look up git's absolute path once per `PATH` value and start that. It helps every remaining call on machines with a long
`PATH`. Tests put stand-ins on `PATH`, so the cache must follow the `PATH` it was read from.

## Done when

The measurements above are repeated: no single list or detail request holds the event loop for more than 100 ms on this
repository.
