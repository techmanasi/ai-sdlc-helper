# Review round 1: codex-permissions

**Verdict: pass.** No blockers and no missing tests.

## What was checked
- Diff `b32027b..HEAD` (src/config/agent-check.ts, settings.ts, personal.ts, src/pipeline/run.ts, models.ts, src/index.ts, web/server/index.ts) against specs-1.md.
- `test/codex-permissions.test.ts` (C1–C40) and the new `web/test/server.test.ts` block (C41–C48) both pass when run one file at a time. Every test runs real code (`resolve`, `mergeAgent`/`agentSources`, `startProblems`, `saveProblems`, the pipeline fixture, the HTTP server). None of them read documentation.

## Acceptance criteria
1. Schema `allowCodexAutoApprove: 'boolean'`, default false, added to `PERSONAL_KEYS`, explicit personal boolean wins in `mergeAgent`, source tracked: done. Not added to the repo's `sdlc.config.json`. Tests: C1–C6, C14, C15, C44.
2. Env `0`/`1` override project and personal settings. Any other non-empty value is rejected with `SDLC_ALLOW_CODEX_AUTO_APPROVE: must be 0 or 1`. Tests: C7–C13.
3. `autoApproveRefusal` is wired into `startProblems` and `runPipeline` (as a `SetupError` before `validateStageCatalogs` and any stage). The message gives the stage, `(and N more stage(s))`, `--approve-for-me`, `workspace-write` and both opt-ins. Tests: C16, C20–C26, C39, C41–C43.
4. Read-only stages are excluded, and `review-summary` is included in multi mode. Test: C27.
5. Stages before FROM are skipped. Tests: C28, C47.
6. A stage already in `bypassPermissions` is skipped, both in the pipeline and on a web resume. Tests: C40, C48.
7. Later stages are caught upfront. Tests: C20–C26, C29–C31.
8. All three opt-ins allow the run. Tests: C17–C19, C46.

## Notes (not blocking)
- **Fix-loop extension.** From `review` with `review.maxLoops > 0`, the check also covers `red-tests`, `implement` and `test-repair`, because the Review fix loop runs them again. This goes beyond the spec's "from FROM onward" and the AC5 example (spec/implement on codex, FROM=review). It is the safer reading and the plan's accepted decision (C32–C34). Tests C28 and C47 pin `maxLoops: 0` to show the plain AC5 case.
- **`answers` resume is not checked up front.** The web `answers` action resumes a run through `start()` without `refuseBadChoice`. A Codex run that has not opted in is still stopped by `runPipeline` before any stage, but the UI gets a 200 and the run then fails, instead of a 400. This was already true for agent choices before this change.
- **`restart` ignores saved bypass.** Restart passes `resumes=false`, so the web check ignores any saved `permissions.json` bypass. If restart keeps that file, the web check may refuse a restart the pipeline itself would allow. That errs on the safe side.
- **Missing env value and other config errors.** `autoApproveProblems` passes through only errors about `SDLC_ALLOW_CODEX_AUTO_APPROVE`. Other config errors are left for the run itself to report, which it does.
- **A test was deleted outside this diff range.** The red-tests commit (b32027b) removed the `edit-settings.test.ts` case "saves an effort only another agent's models take, and refuses a misspelt one". That case is unrelated to this feature. The person who owns this PR should confirm the deletion was intended.
- **No docs.** README and changelog are unchanged; test-cases-1.md lists them as items to review.
