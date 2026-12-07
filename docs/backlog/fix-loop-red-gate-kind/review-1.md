# Review round 1: fix-loop-red-gate-kind

Verdict: **changes**

The implementation covers most of the spec in code. It adds per-kind prompt text, a fix-loop gate (`judgeFixTests`) that checks a new passing test against `origRedSha`, the blocker requirement, named fix-loop stops, the Implement skip, a fix-loop recovery hint, a loop count that lasts across resumes, and `setAside` of `review-rounds.json` on a restart from Spec or Plan. `test/fix-loop-red-gate-kind.test.ts` passes (`ai-sdlc-helper run --file`, exit 0), and its tests run the real pipeline and the real hint code, not documentation.

## Blocker
- **The recovery action does not re-enter the fix loop.** Every fix-loop red-gate stop now points to `--from red-tests`. That resume path is `run.ts:340`, which calls `redTestsStage(ctx)` with no findings and no `REVIEW_FINDINGS`. As a result:
  - the agent never sees the round's findings;
  - a valid missing-test test is judged by the first-round gate, which can stop with the red-passing / Plan message the spec rules out;
  - Implement always runs afterwards.

  A test should resume a C2-style stop with a corrected test and expect the fix-loop gate, the Implement skip and Review next.

## Missing tests
- The `decisions.md` entry written when Implement is skipped (AC1) is never asserted.
- Nothing tests the error paths for unreadable `tests.json` or `origRedSha` results, or for a missing `origRedSha` (error case 6).

## Checked and fine
- The hint ordering is correct, the hint never offers Plan, Spec or Implement, and the static-check log points to `red-checks.log`.
- The `fixLoop` flag and the outcome regex count prior loops, and `cycled` keeps the first-round sync behaviour.
- The temporary `fix-red-*.json` file is set aside, not deleted.
- `acceptRedTests` takes covered passing tests when nothing fails.
- The `docs/PLAN.md` and `CHANGELOG.md` entries are present.
