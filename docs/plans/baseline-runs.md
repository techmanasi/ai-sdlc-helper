# Baseline runs: one record and one log per run

Base branch: `feat/stages-rail-redesign`. One PR, merged with `gh pr merge <n> --rebase --admin`
after CI is green and its rows are read.

## Why
A run restarted at Implement runs the tests first ("baseline") so the first attempt reads a
current `tests.log`. On the live run `fix-loop-red-gate-kind` that took about 12 minutes. #240
skips it when nothing changed, but:
- it needs `tests.log` to be the file the record saw, and every gate and a red CI overwrite it,
  so a finished baseline is lost after any attempt;
- a runner that failed to start (`ERROR: …` in `tests.log`) is saved as reusable;
- the fingerprint is taken after the tests, so an edit made while they ran counts as tested;
- the run's docs folder is in the fingerprint, so Sync PR (`ci-failure.md`, `pr-comments.md`)
  makes the next restart run the tests for nothing.

## Rules
1. Every baseline and every attempt's test check writes its own record and log, with its start,
   duration and `completed`.
2. A restart at Implement skips the baseline when the newest completed record, a baseline's or an
   attempt check's, has the same fingerprint as the code now. Its log becomes `tests.log` again.
   This keeps the earlier behaviour: an attempt's check on the same code counts as well as a
   baseline, so a restart after a failed check on unchanged code reruns nothing.
3. Any change to the code since then, from an attempt, a manual edit, or a PR sync, pull or
   rebase, changes the fingerprint, so the baseline runs.
4. `completed` means the tests ran to the end and produced results: failing tests are expected
   in Implement and still count as completed. A runner error, a kill, or code that changed while
   the tests ran is `completed: false`.

## Design
- `<log>/baselines/<stamp>.json`: `{ by: 'baseline' | 'gate', fingerprint, startedAt, endedAt?, durationSec?, completed,
  reason?, counts?, logSha1? }`, written with `completed: false` before the tests start and
  rewritten when they end.
- `<log>/baselines/<stamp>.log`: a copy of the `tests.log` that run wrote, and
  `<stamp>.tests.json` a copy of `tests.json` when that run wrote one. `tests.log` is removed before
  the run; `tests.json` stays (the check picks its target files from the previous one) and is
  copied only when the run changed it.
- The fingerprint is taken before the tests and again after; when they differ the record is
  `completed: false` with the reason "the code changed while the tests ran".
- The fingerprint leaves out the whole docs folder (`ctx.docs`, which holds the logs), and still
  reads `test-list.json` and the test settings.
- Reuse: the newest record with `completed: true`, the same fingerprint, and a log whose sha1
  matches. Its log is copied to `tests.log` and its counts to `tests.json`. The pill reads
  "unchanged since HH:MM, result reused (ran 12m 04s)", or "unchanged since HH:MM, the last
  attempt's test result reused (ran 4m 10s)" for a check.
- `tests-state.json` is no longer read.
- The newest 10 records of each kind are kept, so checks never push out the baselines; older
  ones and their logs are removed.
- `SDLC_FRESH_BASELINE=1` still forces a fresh baseline.

## Done when
Targeted tests, typecheck, lint and build pass; CI green; the run page shows the reused
baseline pill (screenshot in the PR).
