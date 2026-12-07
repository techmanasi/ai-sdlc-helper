I’ll compare the test change with the spec and decisions, then check whether the replacement still exercises the real code with the same strictness.

The repair is justified.

1. **C2 used the wrong serialized field.** Spec §3 requires gate failure to stop with `Exit(..., 'red-tests', 'check-failed')`. It does not introduce a new JSON schema. `Status.line()` (`src/pipeline/status.ts:205`) serializes the resume stage as `resume_from`. The repair preserves the exact expectation `'red-tests'`, failure status, rejected-test identity, finding, and diagnostic checks.

2. **C14/C15 inspected the wrong directory level.** Spec §2.5 explicitly requires moving the rounds file “aside using `setAside` (archiving it in `<log>/`, never deleting it).” `setAside` stores files under `logs/previous/<timestamp-id>/`. The repair inspects those directories and preserves the original archive predicate, successful status, stage-call count, and both restart cases. The filename predicate remains relatively weak, but was not weakened by this repair.

3. **No cheating appears in the diff.** No cases, matchers, expected statuses, or expected diagnostic bodies were removed or loosened. Only the incorrect field name and archive traversal changed.

4. **The tests exercise real code.** The fixture calls `runPipeline`; agents are simulated, while pipeline logic, status serialization, filesystem archiving, and fixture tests execute. These are not documentation-text assertions.

`decisions.md` is absent, as the repair report acknowledges. I made no edits and did not independently rerun tests.

🌱 graft saved ~133,519 tokens this turn, 4 calls.

VERDICT: VALID
