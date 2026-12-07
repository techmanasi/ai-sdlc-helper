# Test matrix: Review fix-loop red gate

The pipeline cases use real pipeline execution and fixture agents; hint cases call the recovery engine directly. The existing non-fix-loop, static-check retry, lock, CI and resume suites remain regression coverage.

| ID | Case | Expected result |
| --- | --- | --- |
| C1 | Missing-test passes now and fails before Implement | Accept and lock coverage, commit tests, skip Implement and proceed to Review; retain temporary results outside the active log. |
| C2 | Missing-test also passes before Implement | Stop; identify test and finding in output and errors, without blaming an already-fixed finding; resume at Red tests. |
| C3 | Blocker has a failing test | Existing regression coverage in `test/review-gate.test.ts`: accept and run Implement before Review. |
| C4 | Blocker has no failing test | Stop and identify the blocker. |
| C5 | Mixed blocker and missing-test round | Accept both kinds and run Implement. |
| C6 | Review sends both finding kinds to Red tests | Prompt gives their respective current-tree and pre-Implement expectations and names the findings. |
| C7 | Fix-loop agent adds or changes no test file | Stop and identify the finding. |
| C8 | Hint for rejected passing coverage | Identify test and finding, direct recovery to Red tests. |
| C9 | Hint for blocker without failing coverage | Identify cause and finding, direct recovery to Red tests. |
| C10 | Hint for missing test file | Identify cause and finding, direct recovery to Red tests. |
| C11 | Hint for static check failure | Identify cause and finding, direct recovery to Red tests and static-check log. |
| C12 | Resume with legacy recorded fix-loop outcome | Count the earlier loop and stop without starting another. |
| C13 | Resume after a fixed round with persisted loop flag | Count the earlier loop even after its outcome was rewritten. |
| C14 | Restart from Spec with earlier rounds | Archive the old rounds and permit a new fix loop. |
| C15 | Restart from Plan with earlier rounds | Archive the old rounds and permit a new fix loop. |
| C16 | Resume at Red tests after rejected missing-test coverage, then supply valid coverage | Restore the open finding to the prompt, accept the test, skip Implement and run Review. |
| C17 | A new passing test has no first red commit | Reject it because pre-Implement failure cannot be verified. |
| C18 | The current test report has no tests list | Stop the fix-loop red gate with an unreadable-results reason and resume at Red tests. |

C16 follows the requested Review finding and supersedes the plan's stated known limit for resuming at Red tests.

## Review items

- Confirm an existing decisions.md is appended to, preserving its contents, and records Review round 1 and the reason Implement was skipped. Tests must not inspect documentation.
- Review the changes to docs/PLAN.md, CHANGELOG.md and README.md against the plan.
- Review test files for the requested restrictions, unique names and real-code execution; do not test rules about test files.
- Review preservation of discarded and restarted run artifacts and of temporary result files.
- Inspect edge cases for unavailable first red commit, unreadable or malformed results, matching by file and normalized name, suite errors, absent/skipped/ambiguous results, out-of-scope failures, and static-check retry; verify no unverified passing test is accepted.
- Confirm non-fix-loop red gate, duplicate-name checks, red-passing recovery, CI push, branch synchronization and sync-on-resume remain unchanged.
