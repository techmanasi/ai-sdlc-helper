# Specification: fix-loop-red-gate-kind

## 1. Overview

The Review fix loop sends Review findings (`blocker` and `missing-test`) back through Red tests before Implement and the next Review round. Currently, Red tests applies the same red gate to every finding regardless of kind, misdiagnoses fix-loop red-gate stops as Spec/Plan or runner errors, and resets the fix-loop counter on every pipeline start.

This specification defines:
1. Per-test red-gate validation in the Review fix loop based on finding kind (`blocker` vs `missing-test`).
2. Skipping Implement when a fix-loop Red tests round has no failing tests on the current tree.
3. Accurate error messages, recovery hints, and recovery actions for fix-loop red-gate stops.
4. Run-wide fix-loop counting across resumes, reset on Discard or Restart from Spec/Plan.

No new external dependencies are required.

---

## 2. Behaviour

### 2.1 Findings Prompt (`findingsText`)

When `fixCycle` invokes Red tests for a Review round, the `REVIEW_FINDINGS` prompt text must instruct the Red tests agent per finding kind:
- For a **`blocker`** finding: write a test that **fails on the current tree** for the stated reason and exercises the real code. A `blocker` finding that the code already satisfies needs no test and is still reported as a wrong finding.
- For a **`missing-test`** finding: write a test of the already-built behaviour that **passes on the current tree** (and proves the behaviour was added by Implement, i.e., fails against the pre-implementation tests commit `origRedSha`).

### 2.2 Fix-Loop Red Gate (`redTestsStage` on the `fixing` path)

When `redTestsStage` runs in a Review fix loop (`fixing === true`, i.e., `REVIEW_FINDINGS` is present in `promptExtra`):

1. **Test execution on the current tree:**
   - Static checks (lint / typecheck) on `allTaskTests` continue to run and allow the existing single retry if static checks fail.
   - `testsPass(ctx, { targetFiles: gateFiles, onlyTargets: true, noAllowFailures: true })` runs the target test files on the current working tree and writes `<log>/tests.json` and `<log>/tests.log`.
   - Unlike the non-fixing path, the gate does **not** reject a round simply because all tests in `gateFiles` pass on the current tree.

2. **Per-test classification and acceptance:**
   - The gate evaluates each new test in `gateFiles` (tests added or modified relative to `baseSha`, which is `HEAD` in the fix loop) without requiring a 1-to-1 mapping from test to finding:
     - **Failing on the current tree:** any test in `gateFiles` whose status in `<log>/tests.json` is `failed` is **accepted** (it covers a `blocker` that Implement must make pass).
     - **Passing on the current tree:** each new passing test (identified by `newPassingTests(ctx, baseSha, gateFiles)`) is checked against `origRedSha` (the first `[red-tests]` commit on the branch, before any Implement commit) by running the test files from the working tree laid over `origRedSha` (via `resultsAt` into a temporary log file, which is cleaned up afterwards).
       - If the test's status at `origRedSha` is `failed`, it is **accepted** (it passes on the current tree and fails at `origRedSha`, proving it tests behaviour that Implement added).
       - If the test's status at `origRedSha` is `passed` (or does not fail, or `origRedSha` is unavailable so the check cannot establish failure before Implement), the test is **rejected** as vacuous: it proves nothing about the implemented changes.
   - Repeated test names are not checked in the fix loop (unchanged).

3. **Blocker requirement:**
   - The fix cycle provides whether the Review round includes any `blocker` findings (and the list of findings).
   - If the round has at least one `blocker` finding, **at least one** test in `gateFiles` must fail on the current tree.
   - If the round has at least one `blocker` finding and **no** test fails on the current tree, the red gate **stops** the run, stating that the round has `blocker` finding(s) with no failing test, and naming the findings.

4. **Rejected passing tests stop:**
   - If one or more new passing tests are rejected (they pass both on the current tree and at `origRedSha`), the red gate **stops** the run.
   - The stop message and `<log>/errors.log` entry must name the rejected test(s) (`file :: name`) and the round's Review findings.

5. **Commit and lock:**
   - If all new tests are accepted and the blocker requirement (if any) is satisfied, `redTestsStage` proceeds to commit and lock the tests (`lock-red-tests`, `acceptRedTests`, `recordLock`, and CI/PR push if configured) as it does today.

### 2.3 Skipping Implement When Nothing Is Red

When `redTestsStage` succeeds in a fix loop:
- `fixCycle` checks whether any test in `gateFiles` failed on the current tree (i.e., whether there is any failing test for Implement to make green).
- **If at least one test failed on the current tree** (e.g., a `blocker` round or a mixed `blocker` + `missing-test` round):
  - `fixCycle` updates `<log>/red.json` at `origRedSha` (if needed) and runs `implementStage` (and `testRepairStage` if needed), as today.
- **If no test failed on the current tree** (every finding was `missing-test` and every new test passed on the current tree and failed at `origRedSha`):
  - **Implement is skipped** (neither `implementStage` nor `testRepairStage` runs).
  - Run output (`ctx.out`) records that Implement was skipped because all fix-loop findings were `missing-test` and the new tests already pass on the current tree.
  - `<docs>/decisions.md` records a short entry noting that Implement was skipped for that Review round because all findings were `missing-test` and their tests already pass on the current tree.
  - `reviewLoop` proceeds directly to the next Review round (syncing the branch first if `syncEachRound` is enabled).

### 2.4 Error Reporting and Recovery Hints

1. **`fixCycle` catch block (`src/pipeline/review-gate.ts`):**
   - Must not unconditionally wrap every `RED GATE FAILED` error with `"a Review finding was wrong or already fixed: its test passes before Implement"`.
   - When the stop is due to a blocker having no failing test, or a `missing-test` test also passing at `origRedSha`, the recorded error and output must accurately reflect the actual failure reason (without claiming a `missing-test` finding was "already fixed").

2. **Fix-loop Red-gate Recovery Hint (`src/pipeline/hints.ts`):**
   - `stageRecoveryHint` must match red-gate stops that occur inside a Review fix loop (distinguishable from non-fix-loop `red-passing.md` stops):
     - Case A: Rejected test(s) that pass both on the current tree and at `origRedSha`.
     - Case B: Round has `blocker` finding(s) but no test fails on the current tree.
     - Case C: Generic fix-loop red-gate stop (e.g., no test file added/changed).
   - For all fix-loop red-gate stops:
     - `stage`: `'Red tests'`
     - `diagnosis`: names the specific cause, the rejected test(s) (if any), and the Review findings.
     - `autoAction`: `{ label: 'Resume at Red tests', command: resumeCommand(ctx.slug, 'red-tests') }`
     - `manualAction`: points to `logs/tests.log` (or the relevant log) with instructions to fix or add the required test(s) and resume at Red tests.
     - **Never** offers `Plan`, `Spec`, or `Resume at Implement` as `autoAction` or `escapeHatch`.
   - Hints for non-fix-loop stops (including `red-passing.md` pointing to Plan/Spec) remain unchanged.

### 2.5 Run-Wide Fix Loop Limit

1. **Counting across resumes (`reviewLoop` in `src/pipeline/review-gate.ts`):**
   - Instead of starting `let loops = 0` on every invocation of `reviewLoop`, `reviewLoop` computes the number of fix loops already executed in this run from `<log>/review-rounds.json` (counting recorded rounds whose `outcome` indicates a fix loop was started, e.g. matching `/^fix loop \d+ of \d+$/`).
   - On a first start with no prior `review-rounds.json`, the count starts at `0` (identical to today).
   - On a resumed run (e.g. `--from review`, `--from implement`, `--from red-tests`, `--from test-repair`), the count continues from the persisted rounds in `review-rounds.json`.
   - When a Review round returns `verdict: 'changes'` and `loops >= maxLoops`, `reviewLoop` stops with `REVIEW NOT RESOLVED after ${maxLoops} fix loop(s)...` and updates the round's `outcome` to `stopped: ${maxLoops} fix loop(s) used, findings still open`.

2. **Resetting on Restart or Discard:**
   - **Discard / Restart (`ai-sdlc-helper discard` / `ai-sdlc-helper restart`):** `discard` already archives the run directory (including `logs/review-rounds.json`) under `<reg>/discarded/<slug>/` and removes the worktree, so a subsequent run starts with no `review-rounds.json`.
   - **Restart from Spec or Plan (`--from spec` or `--from plan` in `stages`):** When `fromN <= 2` (starting from `spec` or `plan`), `stages` must move `<log>/review-rounds.json` aside using `setAside` (archiving it in `<log>/`, never deleting it) before stages run, so the fix-loop count starts from `0` again.

### 2.6 Unchanged Behaviour

- **First Red tests stage (not in a fix loop):** red gate, `testsPassAt` on resume, `newPassingTests` against `firstRedSha^`, `red-passing.md` stop pointing to Plan/Spec, test lock and commit, and opening the PR in CI mode all behave identically to today.
- **Implement, Test repair, Review rounds, Finalise, and CI:** unchanged, except Implement is skipped when a fix-loop Red tests round has no failing tests on the current tree.
- **First start without resume:** uses the exact same loop count progression as today.
- **Other hints:** all hints outside fix-loop red-gate stops remain unchanged.

---

## 3. Inputs and Outputs

| Component | Inputs | Outputs |
|---|---|---|
| `findingsText(round, findings)` | `round: number`, `findings: Finding[]` | Prompt string instructing per-kind test expectations (`blocker` -> fails now; `missing-test` -> passes now). |
| `redTestsStage(ctx)` (fixing path) | `ctx.promptExtra.REVIEW_FINDINGS`, finding kinds / summary, `ctx.origRedSha`, working tree test files (`gateFiles`) | Commits & locks tests on success; records whether any new/gate test failed on current tree; stops with `Exit(..., 'red-tests', 'check-failed')` on gate failure. |
| `fixCycle(ctx, round, findings, sync)` | `ctx`, `round`, `findings`, `sync` | Runs `redTestsStage`; skips `implementStage` (logging to stdout & `<docs>/decisions.md`) if no test failed on current tree, otherwise runs `implementStage` (and `testRepairStage` if needed). |
| `stageRecoveryHint(ctx)` | `ctx.stage`, `ctx.runOut`, `ctx.slug`, etc. | `RecoveryHint` with `stage: 'Red tests'`, `autoAction` -> `--from red-tests`, no Plan/Spec/Implement actions for fix-loop red-gate stops. |
| `reviewLoop(ctx, syncStage)` | `ctx.config.review.maxLoops`, `<log>/review-rounds.json` | Appends rounds to `<log>/review-rounds.json`; stops with `REVIEW NOT RESOLVED` once total fix loops across the run reach `maxLoops`. |
| `stages(ctx, onPastRedTests)` | `ctx.fromN`, `<log>/review-rounds.json` | Calls `setAside` on `<log>/review-rounds.json` when `fromN <= 2` (Spec or Plan). |

---

## 4. Error Cases

1. **No test files added or changed in fix loop:** stops with `RED GATE FAILED: the Red tests agent added or changed no test file...`; recovery points to `Red tests`.
2. **Static check failure in new test files:** retries once (existing behaviour); if still failing, stops with static check error; recovery points to `Red tests`.
3. **New passing test also passes at `origRedSha` (or `origRedSha` is missing):** stops with a fix-loop `RED GATE FAILED` message naming the rejected test(s) (`file :: name`) and the round's findings; `stageRecoveryHint` points to `Red tests`.
4. **Round has `blocker` finding(s) but all gate tests pass on the current tree:** stops with a fix-loop `RED GATE FAILED` message stating that the `blocker` finding(s) have no failing test and naming the findings; `stageRecoveryHint` points to `Red tests`.
5. **Fix loop count reaches `review.maxLoops` (including loops from earlier resumes):** stops with `REVIEW NOT RESOLVED after <maxLoops> fix loop(s): <N> finding(s) still open...`; updates `review-rounds.json` outcome.
6. **Unable to read `<log>/tests.json` or temporary `origRedSha` results:** handles via `keepError` / stop without silently accepting unverified passing tests as valid `missing-test` coverage.

---

## 5. Acceptance Criteria

1. **A `missing-test` round:**
   - The new test passes on the current tree and fails at `origRedSha`.
   - The red gate accepts it, Implement is skipped, run output and `<docs>/decisions.md` record that Implement was skipped, the test is committed and locked, and Review runs next.
2. **A `missing-test` test that also passes at `origRedSha`:**
   - The red gate rejects it and stops the run.
   - The stop output names the rejected test and the finding.
   - `stageRecoveryHint` returns `stage: 'Red tests'`, `autoAction` for `Resume at Red tests` (`--from red-tests`), and does **not** offer Plan, Spec, or Implement.
3. **A `blocker` round with a failing test:**
   - The new test fails on the current tree.
   - The red gate accepts it, and Implement runs.
4. **A `blocker` round whose tests all pass on the current tree:**
   - The red gate stops the run stating that the `blocker` has no failing test.
   - `stageRecoveryHint` points to `Red tests`, not Plan, Spec, or Implement.
5. **A mixed round (`blocker` + `missing-test`):**
   - One failing `blocker` test and one passing `missing-test` test that fails at `origRedSha` are both accepted.
   - Implement runs.
6. **Run-wide loop count:**
   - With `review.maxLoops` = 1, after 1 fix loop runs and the run is stopped and resumed, the next Review round with findings stops with `REVIEW NOT RESOLVED` instead of starting a second fix loop.
   - After a Restart from Spec (`--from spec`) or Plan (`--from plan`), `<log>/review-rounds.json` is archived (`setAside`) and the fix-loop count starts from 0 again.
7. **Non-fix-loop Red tests unchanged:**
   - A first Red tests stage whose new test passes before Implement still stops with the `red-passing.md` message and points to Plan/Spec.
   - Existing tests in `test/pipeline.test.ts`, `test/hints.test.ts`, `test/review-gate.test.ts`, and `test/pipeline-resume.test.ts` continue to pass.
8. **Documentation:**
   - `docs/PLAN.md` has a short section next to the stage list describing how Review findings return through Red tests, how the gate treats each finding kind, and that the loop limit covers the whole run.
   - `CHANGELOG.md` `[Unreleased]` documents the fix-loop red gate and run-wide loop count.
