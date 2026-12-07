# Plan: fix-loop-red-gate-kind

Spec: `specs-1.md`. No new dependencies. No web UI change (so no screenshots).

## Dependencies

- none

## Design points the code forces (read before editing)

1. `acceptRedTests` (`src/pipeline/test-list.ts:153`) throws when no test failed. A `missing-test` round must pass it.
2. A test file that cannot load shows as a `suiteErrors` entry, not a `failed` test (the usual case when a module does not
   exist yet, and what `test/review-gate.test.ts` `LOOP_STAGES` relies on). A suite error counts as "failing", on the
   current tree and at `origRedSha`.
3. `reviewLoop` rewrites a looped round's `outcome` to `fixed` when the next round passes, so the outcome regex alone
   loses loops. Persist a flag too.
4. `reviewLoop` uses `loops > 0` to decide to sync before Review. With a persisted count that would sync twice on a resume.
5. The run page reads only the last 40 lines of `run.out` (`src/runs/view.ts:550`), and the hint reads those lines. The
   fix-loop stop message must be short, and must not be printed a second time.
6. `recordAnswers` numbers rounds by `^## Round ` in `decisions.md`; the skip entry must not start that way.
7. AGENTS.md: the tool never deletes test results. The temporary `origRedSha` result file is moved with `setAside`
   (out of `<log>/` into `<log>/previous/`), not removed.

## Step 1: `src/pipeline/gates.ts`, judge the fix-loop tests

Add (import `setAside` is already there; add `randomUUID` from `node:crypto`):

```ts
export interface FixJudgement {
  failing: boolean;                              // something fails on the current tree
  newPassing: { file: string; name: string }[];  // new tests that pass now
  rejected: { file: string; name: string }[];    // of those, the ones not shown to fail at origRed
  unreadable?: string;                           // tests.json could not be used
}
export function judgeFixTests(ctx: Ctx, origRed: string, base: string, files: string[]): FixJudgement
```

- Read `<log>/tests.json` itself first. Missing, unparsable, or no `tests` array: `keepError(ctx, 'red gate: read the
  per-test results', …)` and return `unreadable`. (`newPassingTests` returns `[]` here, which would accept silently.)
- `failing` = a `failed` test whose file is in `files` (or has no file), or a `suiteErrors` entry whose file is in `files`
  (or is null).
- `newPassing` = `newPassingTests(ctx, base, files)` (unchanged function).
- If `newPassing` is not empty:
  - `origRed` empty: all rejected.
  - Else `copy` = unique of `ctx.git.testsChangedSince(origRed, specs)` and
    `ctx.git.lines('ls-files', '--others', '--exclude-standard', '--', ...specs)`, plus the files of `newPassing`, where
    `specs = ctx.layout.testPathspecs`.
  - `rel = ${ctx.log}/fix-red-${randomUUID()}.json`;
    `resultsAt(ctx, origRed, rel, copy, [...new Set(newPassing.map(t => t.file))])`; read it; in `finally`,
    `setAside(ctx, [rel])`.
  - A test is accepted when the results with the same file and `norm(name)` include `failed` and no `passed`, or when
    there is no such result and a `suiteErrors` entry names that file. Anything else (passed, skipped, absent, null-file
    error) is rejected.
  - Result file missing or unreadable: `keepError`, and reject all of `newPassing`.

## Step 2: `src/pipeline/test-list.ts`, `acceptRedTests`

Add a last parameter `covered: { file: string; name: string }[] = []` (accepted tests that already pass).

- Throw "contains no failures" only when there is no failure, no suite error **and** `covered` is empty.
- After the `failed` loop: for each of `covered`,
  `add(entries, t, 'red', 'Covers behaviour that Implement added (Review fix loop)')` and set `entry.base = base`.
  No base comparison for these. Later gates then keep running them.
- Existing callers and behaviour are unchanged.

## Step 3: `src/pipeline/stages.ts`, `redTestsStage`

Signature:

```ts
export async function redTestsStage(ctx: Ctx, fix?: { round: number; findings: string[]; blockers: string[] }): Promise<{ failing: boolean }>
```

`findings` and `blockers` are `describeFinding` strings (no import of `review-gate.ts` types needed). `fixing` stays
derived from `promptExtra.REVIEW_FINDINGS`. The non-fixing path returns `{ failing: true }`.

3a. Local helper `fixStop(head: string, detail: string[])`, used by every fix-loop red-gate stop:

```
RED GATE FAILED: <head>
<detail lines>
Review fix loop (round N) findings:
  finding: <describeFinding, whitespace collapsed to one line>
See <log>/tests.log
```

- stdout: at most 5 `  test: file :: name` lines and 5 `  finding:` lines, then `... and N more (see <log>/errors.log)`.
- `keepError(ctx, 'red gate', <the full, uncapped text>)`.
- `stop(ctx, text, 1, 'red-tests', 'check-failed')`, so `status.resumeFrom` and the handoff name Red tests.

3b. No test file: when `fixing`, stop if `added.length === 0` (today `existingTests` hides this case), with head
`the Red tests agent added or changed no test file`. The non-fixing condition and text stay as they are.

3c. Static checks: keep the one retry. On the final failure in the fix loop call `fixStop` with the same head text as
today (`N static check failure(s) in the new test files (…):`), at most 10 failure lines on stdout, all of them in
`errors.log`, and `See <log>/red-checks.log`.

3d. After `testsPass` / `testsPassAt` (the run itself is unchanged): when `fixing`, do not apply the
"new tests pass before implementation" stop, the repeated-name check or the `red-passing.md` stop. Instead call
`judgeFixTests(ctx, ctx.origRedSha, baseSha, gateFiles)` and, in this order:

| Condition | `fixStop` head |
|---|---|
| `unreadable` | `could not read the per-test results: <why>` |
| `!redPassed && !failing` | `the test run failed but reported no failing test` |
| `blockers.length && !failing` | `blocker finding(s) with no failing test on the current tree (a Review finding was wrong or already fixed)` |
| `rejected.length` | `N new test(s) pass on the current tree and are not shown to fail before Implement:` |
| `!failing && !newPassing.length` | `no test fails and no new test was added, so the findings are not covered` |

- The blocker stop adds a `  blocker: …` line per blocker, and the `  test:` lines of any rejected tests.
- The rejected stop adds the `  test: file :: name` lines.
- If `origRedSha` is empty, add the line `no first red-tests commit to check against`.
- Otherwise `break`, keeping `covered = newPassing` and `failing`.

The last row is today's behaviour (a round that adds nothing provable stops). It keeps Implement from being skipped
with no evidence.

3e. Lock and commit: unchanged, except `acceptRedTests(ctx, originalBase, gateFiles, priorList, changedInReview, covered)`.
Return `{ failing }`.

## Step 4: `src/pipeline/review-gate.ts`

4a. `findingsText`: replace the intro sentence with per-kind instructions, keeping the finding list:

- `[blocker]`: write a test that fails on the current tree for the stated reason and runs the real code. A blocker the
  code already satisfies needs no test and is reported as a wrong finding.
- `[missing test]`: write a **new** test (new, unique name) of the behaviour already built. It must pass on the current
  tree and fail on the code from before Implement.

4b. `fixCycle`:

- Call `redTestsStage(ctx, { round, findings: findings.map(describeFinding), blockers: <blocker ones>.map(describeFinding) })`.
- Delete the `catch` block that adds "a Review finding was wrong or already fixed" to every red-gate stop (keep the
  `finally` that clears `promptExtra`). Step 3a now records and prints the real reason. Drop the unused `Exit` import.
- Keep `origRedSha` fallback and `resultsAt(… red.json …)` in **both** branches: Red tests moved `red.json` aside, and
  later gates and a resume read it.
- If `!failing`:
  - `ctx.out('Implement skipped for Review round N: every finding is missing-test and the new tests already pass on the current tree')`.
  - Append to `${ctx.docs}/decisions.md` (create with `# Decisions for <slug>` if absent):
    `\n## Review round N: Implement skipped (<date>)\n\nAll findings were missing-test and their tests already pass on the current tree.\n`
  - Return before `sync('implement')`, `implementStage` and `testRepairStage`.

4c. Run-wide count:

- `ReviewRound` gains `fixLoop?: boolean`.
- In `reviewLoop`: `let loops = rounds.filter(r => r.fixLoop || /^fix loop \d+ of \d+$/.test(r.outcome)).length;`
  (the regex covers records written before this change).
- Set `entry.fixLoop = true` where the outcome becomes `fix loop N of M`.
- Replace `if (loops > 0) await sync('review')` with a local `cycled` flag set after `fixCycle`, so only a loop run by
  this process syncs again.
- The `REVIEW NOT RESOLVED` stop and its outcome text are unchanged.

## Step 5: `src/pipeline/run.ts`, `stages`

Next to the `fromN <= 1` `setAside` (line ~323):
`if (fromN <= 2) setAside(ctx, [`${ctx.log}/review-rounds.json`]);`
Discard and Restart need no change (the run directory is already archived).

## Step 6: `src/pipeline/hints.ts`, `stageRecoveryHint`

Add one branch **before** the `staticChecks`, `repeats` and `already` checks:

- Match: `latest` has both `/^RED GATE FAILED: (.+)$/m` and `/Review fix loop \(round (\d+)\) findings:/`.
- Return `stage: 'Red tests'`; `diagnosis` = the round, the head line (cause), the `  test:` values and the `  finding:`
  values (deduplicated, joined with `; `); `autoAction: { label: 'Resume at Red tests', command: resumeCommand(slug, 'red-tests') }`;
  `manualAction: { file: 'logs/tests.log' (or 'logs/red-checks.log' for the static-check head), instruction: 'Fix or add
  the test(s) the Review findings need, then resume at Red tests.' }`.
- No `escapeHatch`. All other branches stay as they are.

## Step 7: tests (real code only)

`test/review-gate.test.ts`, pipeline runs with the stand-in agents (`test/pipeline-fixture.ts`). Add a `missingTests`
variant of `CHANGES`; the second Red tests call writes the new test file.

| Case | Setup | Expect |
|---|---|---|
| missing-test accepted | new test of `sum` (passes now; `sum.mjs` absent at the first red commit) | calls `…, review, red-tests, review`; skip line in stdout and `decisions.md`; second `[red-tests]` commit; entry in `test-list.json`; no `fix-red-*.json` left directly in `<log>/` |
| missing-test vacuous | new test of `existing.mjs` `one()` | exit 1; stdout and `errors.log` name `file :: name` and the finding; no "already fixed" text; `status.json` resumes at `red-tests` |
| blocker with failing test | existing "changes" test | already covers it |
| blocker, all pass | existing "already passes" test, extended | stdout says blocker with no failing test; printed recovery offers `--from red-tests` |
| mixed | one failing blocker test and one passing missing-test test | Implement runs |
| findings prompt | any fix round | second red-tests prompt holds both per-kind instructions |
| count across resume | `maxLoops: 1`; Review: changes, then invalid JSON; resume `FROM=review` with changes | `REVIEW NOT RESOLVED after 1 fix loop(s)`; calls `['review']` |
| count after a passed loop | `maxLoops: 1`; changes then pass; resume `FROM=review` with changes | `REVIEW NOT RESOLVED` (guards design point 3) |
| reset | after a used loop, resume `FROM=plan` (and one case for `spec`) | old `review-rounds.json` under `logs/previous/`; a fix loop runs again |

`test/hints.test.ts`: call `stageRecoveryHint` with the three message forms (rejected tests, blocker without a failing
test, no test file). Each: `stage` is `Red tests`, command is `--from red-tests`, no `escapeHatch`, and the diagnosis
names the tests and findings. The existing Plan/Spec cases stay unchanged.

The "no first red-tests commit" and unreadable-results paths cannot be reached through a pipeline run; if covered, call
`judgeFixTests` directly with a temporary repository.

Run only: `ai-sdlc-helper run --file test/review-gate.test.ts`, `…test/hints.test.ts`,
`…test/pipeline.test.ts`, `…test/pipeline-resume.test.ts`, `…test/pipeline/ci-stages.test.ts`. The full suite runs in CI.

## Step 8: docs (checked in Review, no tests)

- `docs/PLAN.md`: short "Review fix loop" section after the opening goal paragraph that lists the stages: findings go
  back through Red tests; `blocker` needs a failing test; `missing-test` needs a test that passes now and fails before
  Implement; Implement is skipped when nothing fails; the loop limit covers the whole run and resets on Spec, Plan,
  Discard or Restart.
- `CHANGELOG.md` `[Unreleased]`: the fix-loop red gate and the run-wide loop count (the count is a behaviour change).
- `README.md`: the `review.maxLoops` paragraph (line ~97) says the limit covers the whole run; the test-list paragraph
  (line ~106) mentions the passing `missing-test` tests.

## Order

1 → 2 → 3 → 4 → 5 → 6 (tests for each come first in Red tests), then 8.

## Known limits (accepted, no change)

- At `origRedSha` a load error counts for every test in the file, as in the first red gate.
- Resume at Red tests after a fix-loop stop runs the normal (non-fix) gate; the next Review reports any finding still open.
