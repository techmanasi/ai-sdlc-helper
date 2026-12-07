# Test repair 1: fix-loop-red-gate-kind

All three claims in `test-issues.md` were verified. Only `test/fix-loop-red-gate-kind.test.ts` was edited; no source file changed.

`decisions.md` does not exist for this task, so the evidence below comes from the spec and the existing code and tests.

After the repair, `ai-sdlc-helper run --file test/fix-loop-red-gate-kind.test.ts` gives 14 passed, 0 failed.

## 1. Review fix-loop red gate C2 rejects a missing-test that also passes before Implement and identifies the finding

- **What was wrong:** the test read `resumeFrom` from `status.json`. That is the in-memory field name; the file uses `resume_from`.
- **Proof:** `Status.line()` writes `line.resume_from = this.resumeFrom` (`src/pipeline/status.ts:205`). Existing tests read `resume_from` (`test/pipeline.test.ts:268`, `test/resume-from-typed.test.ts:49`). The spec does not ask for a new field; section 2.6 limits what changes.
- **Change:** `.resumeFrom` became `.resume_from`. The expected value is still exactly `'red-tests'`.

## 2 and 3. run-wide Review fix-loop limit 'C14' (from 'spec') and 'C15' (from 'plan') archives prior rounds

- **What was wrong:** the test looked for `review-rounds` among the direct entries of `logs/previous/`, which are only timestamped directories.
- **Proof:** spec section 2.5 requires `setAside`, which moves files to `logs/previous/<time>-<random>/<file name>` (`src/pipeline/context.ts:126-132`). `test/pipeline-resume.test.ts:154` reads the archive the same way.
- **Change:** the test now lists the files inside each directory under `logs/previous/`. The `expect()` and its predicate are unchanged.
- **Still meaningful:** `saveRounds` writes `review-rounds.json` in place (`src/pipeline/review-gate.ts:168-171`), so ordinary round updates do not put a copy in the archive. The restart step (`src/pipeline/run.ts:324`) is what archives it.
