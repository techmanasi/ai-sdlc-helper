# Resume at the step that stopped

## Problem
A resumed stage starts again from its first step. In the fix-loop-red-gate-kind run, Implement round 14 spent 16m 55s in
the agent and about 20 minutes in tests and lint. The second attempt was then killed two seconds in. "Retry Implement"
throws all of that away: it runs `impl-1` again and redoes every check. Every stage behaves the same way.

## What we already have
- `worktreeFingerprint` (`src/pipeline/tests-reuse.ts`): HEAD, the tracked diff, the untracked file contents, the test
  list and the test settings, hashed. Implement writes a fingerprinted record for its starting test run (`by: 'baseline'`)
  and for each attempt's test check (`by: 'gate'`). A restart reuses a record whose fingerprint matches.
- Step keys: every stage marks its steps with `status.beginStep(key)`, for example `agent`, `guard`, `tests`, `lint`,
  `integration`, `gate`, `review` and `commit`. `attempts.jsonl` keeps the round and step rows.
- Implement keeps its attempt count only across a CI pause (`saveAttempts` and `takeAttempts`).

## Behaviour
1. **Checkpoint after each step.** When a step ends, the stage appends a row to `logs/checkpoints.jsonl`. The row
   records the stage, the stage round, the attempt, the step key, the time, a **tree hash** (`worktreeFingerprint`) and a
   **docs hash** (the run's docs folder without `logs/`, so Spec and Plan, which write only docs, are covered too). It also
   records what the next step needs: the attempt's test record id, the reviewers that finished, the pushed sha, and so on.
   It also keeps the step's **files**: the whole worktree (tracked and untracked, not ignored) is staged into a private
   index and written as a commit under `refs/sdlc-steps/<slug>/<stage>/` (the stage's last 3 are kept; all go once the item is
   merged or discarded, or with `delete-copies`), without touching the real index, HEAD or any file
   (`snapshotWorktree` in `src/runs/index.ts` does this today for run starts). The row records that commit. Why not
   the real index, and what this costs: [step-resume-private-index.md](step-resume-private-index.md). A ref, not only
   an index, so `git gc` never prunes the blobs. The run's `logs/` folder ignores itself (`logs/.gitignore` is `*`), so
   it is never in a snapshot and never restored.
2. **Stop snapshot.** A stopped run is mostly killed in the middle of a step, and agents edit the worktree directly, so
   the files then match no finished step. When the pipeline handles SIGTERM, after the agent has exited (`runAgent`
   returns only on the child's `close`), it writes a `stopped` row: both hashes and the step that was running.
   - **No `stopped` row** (killed with SIGKILL or crashed; a lost supervisor goes through the same abort and `finally`, so it does write one): compare with the last
     finished step as below; on a mismatch the stage restarts. Decided 2026-12-03: there is no reliable stop time after a
     crash (`closeIfGone` writes the time it noticed), so changed files are never sorted by time.
3. **Resume reads the last checkpoint.** A run resumed at the stage it stopped in finds the latest round's last checkpoint.
   It recomputes both hashes and compares them with the `stopped` row when there is one, else with the last finished step:
   - **They match** (nothing changed since that step): restore the step's outputs (test log, reviewer files) and start at
     the next step. That is the step that failed or was killed, and the attempt count carries on (attempt 2 of N, not 1).
   - **They differ** (someone edited the branch or the docs): the stage restarts from its first step, as today, and the
     round says what changed since that step (the code, the docs or both). Decided 2026-11-30.
4. **A killed agent step continues that agent's session** when the agent CLI can continue one: the checkpoint written at
   the agent's start keeps its session id, and the resume hands it back, for example with Claude's `--resume <id>`, and
   asks it to finish the task. Its half-done edits stay in place for it. Otherwise, or when the session cannot be
   continued, the worktree goes **back to the last finished step's files** first, and that agent alone reruns clean
   with the same prompt (the killed agent's prompt, with the same handoff and test failures). Decided 2026-12-03: a
   fresh agent does not start on half-done edits it did not make. The killed agent's files are kept as a commit under
   `refs/sdlc-killed/<slug>/<step>` and the round names it, so nothing is lost. Not `git stash`: a stash goes back to
   HEAD, and a red Implement attempt is not committed (`commitAttempt` runs only when the local gate is green), so a
   stash would drop the earlier attempts too. The rest of the stage does not rerun.
5. **Restart stays available.** The stop card's main action becomes "Resume at <step>". "Restart <stage>" is the old
   behaviour, offered next to it. `SDLC_RESTART_STAGE=1` asks for the
   stage from its first step; `SDLC_FRESH_BASELINE=1` still forces fresh tests.
6. **Visible.** Skipped steps show as pills marked "kept from round N". The first step that runs is marked "resumed
   here". A hash mismatch is said in the round: what changed (the code, the docs or both).

## Steps per stage (what a resume skips to)
| Stage | Steps, in order | Resume after the last checkpoint |
|---|---|---|
| Spec, Plan | agent-check, agent, answers, check, commit | the step after; `answers` waits for the questions again only if they are unanswered |
| Red tests | agent, gate (static checks, red run), names, hash/lock, commit | the gate reruns from the kept agent output; the lock reuses the hash |
| Implement | agent-check, install, baseline, then per attempt: agent, guard, tests, lint, integration, gate | attempt *i+1*'s agent, with attempt *i*'s gate log restored from its `gate` record |
| Test repair | agent, audit, check, commit | the step after |
| Review | reviewer panel (one row per reviewer), verdict, fix loop (agent, guard, gate) | only the reviewers that did not finish run; then the verdict or the fix loop at its attempt |
| Finalise | push-check, push, PR, CI wait | CI wait on the pushed sha when the head is unchanged |
| Resolve conflicts | merge, agent, tests, integration, commit | the step after |

`install` always reruns (it is quick and the cache makes it cheap). `agent-check` reruns only before an agent step.

## Tasks (one PR each, into `feat/step-resume`)
1. **Checkpoint module**: `src/pipeline/checkpoints.ts` with `openStage`, `writeCheckpoint`, `closeStage`, `docsHash`,
   and `resumePoint(ctx, stage)` returning `{ steps, last, match, changed }`. Unit tests. No stage changes yet. (Merged
   as #254.) Its follow-up, before task 2 (done): the step files commit on each checkpoint (`snapshotWorktree` exported from
   `src/runs/index.ts`, starting from a copy of the real index), the `stopped` row, `restoreStep(ctx, row)` that puts the worktree
   back to a row's files and keeps the current ones under `refs/sdlc-killed/`, and `resumePoint` comparing with the
   `stopped` row when there is one.
2. **Implement, with agent session continuation**: checkpoints at every step; a resume starts at the right attempt and
   step; the attempt count is kept; the gate log is restored. Harnesses gain an optional `resumeArgs(session)` and a way
   to read the session id from their output. A killed agent continues its session where that is supported. Pipeline
   tests: kill during attempt 2's agent, resume, and expect `impl-2` (continued) with no `impl-1` and no baseline; edit a
   file before resuming and expect the stage to restart.
3. **Spec and Plan**.
4. **Red tests and Test repair**.
5. **Review**: kept reviewer outputs, partial panels, and the fix loop at its attempt.
6. **Finalise and Resolve conflicts**.
7. **UI**: "Resume at <step>" as the stop card's main action, plus "Restart <stage>"; "kept" and "resumed here" pills; the
   mismatch line; `sdlc-ui.js` selectors; screenshots.

## Decisions (2026-11-30)
- Hash mismatch: restart the stage.
- Continue a killed agent's session: part of task 2.

## Decisions (2026-12-03)
- No stop snapshot (a hard kill or a crash): restart the stage on a mismatch. Never sort changed files by time.
- A killed agent whose session cannot be continued: put the worktree back to the last finished step's files, and rerun
  it clean. Each step's files are staged into a private index and kept as a commit under a ref.
