# Plan: Codex `acceptEdits` permission opt-in (`codex-permissions`)

Inputs: `specs-1.md` and `decisions.md`. Q3 (accepted) overrides acceptance criterion 5: a run that includes Review with
`review.maxLoops > 0` also checks Red tests, Implement and Test repair, whatever `FROM` is.

## Dependencies
- none

## 1. Setting and environment variable (`src/config/settings.ts`)
1. Export `CODEX_AUTO_APPROVE_ENV = 'SDLC_ALLOW_CODEX_AUTO_APPROVE'`.
2. `SCHEMA.agent`: add `allowCodexAutoApprove: 'boolean'`. The existing validator gives `agent.allowCodexAutoApprove: must be true or false`.
3. `Config['agent']`: add `allowCodexAutoApprove: boolean`.
4. In `resolve()`:
   - Next to the `SDLC_FULL_SUITE` check, read the variable. A non-empty value other than `0` or `1` pushes
     `SDLC_ALLOW_CODEX_AUTO_APPROVE: must be 0 or 1 (got "<v>")` to `settingErrors`. Empty counts as unset.
   - In `config.agent`: `allowCodexAutoApprove: v === '1' ? true : v === '0' ? false : file.agent?.allowCodexAutoApprove === true`.
     `file.agent` already has the personal settings merged in, and comes from the project root (`agentFrom`), not the worktree's copy.
5. Update the `personalErrors` doc comment to name the new key.

Do not edit this repository's `sdlc.config.json`.

## 2. Personal settings (`src/config/personal.ts`)
1. Add `'allowCodexAutoApprove'` to `PERSONAL_KEYS`. Leave `FIELDS` as it is: it is the per-stage string fields.
2. `mergeAgent`: after building `out`, `if (typeof personal.allowCodexAutoApprove === 'boolean') out.allowCodexAutoApprove = personal.allowCodexAutoApprove;` (so `false` overrides `true`).
3. `AgentSources`: add `allowCodexAutoApprove?: Source`.
4. `agentSources`: when `typeof merged.allowCodexAutoApprove === 'boolean'`, set it to `'personal'` if the personal value is a boolean, else `'project'`.

## 3. The check (`src/config/agent-check.ts`, `src/pipeline/models.ts`)
1. `models.ts`: export `firstAgentStage` (no logic change). Move the `stageModels` doc comment, which sits above it, back onto `stageModels`.
2. `agent-check.ts`: add `autoApproveRefusal(config: Config, from?: From, docsDir?: string): string | null`.
   - Return `null` when `config.agent.allowCodexAutoApprove` is true.
   - `runs`: `spec`, `plan`, `red-tests`, `implement`, `test-repair`, `resolve-conflicts`, plus `review-summary` when
     `config.review.mode === 'multi'`, else `review`. Every other agent stage is read-only (`runAudit`) or unused.
   - `fixLoop`: `from` is neither `finalise` nor `resolve-conflicts`, and `config.review.maxLoops > 0`.
   - Affected stages: `AGENT_STAGES.filter((st, i) => runs.has(st) && (i >= firstAgentStage(from) || (fixLoop && ['red-tests','implement','test-repair'].includes(st))))`,
     then keep those with `harnessFor(config, st) === 'codex'`, and, when `docsDir` is given, `modeFor(docsDir, st) === 'acceptEdits'`
     (`modeFor` from `../permissions/index.js`).
   - Message, one line, with the `stageProblems` suffix style:
     `ERROR: stage <first>: Codex under acceptEdits runs with --approve-for-me in its workspace-write sandbox (automatic approval, no per-command allow-list). To allow it, set agent.allowCodexAutoApprove: true in sdlc.config.json (or in your personal agent settings), or set SDLC_ALLOW_CODEX_AUTO_APPROVE=1 in the environment`
     followed by ` (and N more stage[s])` when more than one stage is affected.
3. Factor the config preparation in `startProblems` (`resolve`, `applyStageAgentEnv`, `forceOf`, `applyForcedAgent`) into one
   private helper that returns `{ config, force }` or `{ errors }`.
4. `startProblems(root, env, from?, docsDir?)`: append the `autoApproveRefusal` line to the `stageProblems` result.
5. Add `autoApproveProblems(root, env, from?, docsDir?): string[]`, the opt-in check alone, for a request that chooses no agent,
   model or effort. When the helper returns errors, return only those starting with `CODEX_AUTO_APPROVE_ENV` (other
   settings problems keep today's behaviour: the run reports them).
6. `saveProblems`: no change. Saving is never blocked by the opt-in.
7. `src/index.ts`: export `autoApproveProblems` next to `startProblems`.

## 4. Pipeline enforcement (`src/pipeline/run.ts`)
In `runPipeline`, directly after `ctx = await setup(...)` and before `validateStageCatalogs` and `stages(...)`:

```ts
const refusal = autoApproveRefusal(ctx.config, from, at(ctx, ctx.docs));
if (refusal) throw new SetupError(refusal);
```

The existing `catch` and `finally` give exit code 1, the line on `err`, the `errors.log` entry and `status.resumeFrom = from`.
Import it next to `keepSetupError`. `setup` has already applied `AGENT_<STAGE>` and `--agent` (the CLI turns `SDLC_FORCE_AGENT` into `opts.agent`).

## 5. Web server (`web/server/index.ts`)
Today `refuseBadChoice` returns early unless the request chooses an agent, and it checks the server's environment, not the run's.

1. New signature: `refuseBadChoice(p, asked, from?, slug?, resumes?)`.
2. Build the environment the run would get, so that an opt-in saved in Run behaviour variables and the run's saved
   per-stage agents both count:
   - `const ctx = contextFor(p, extra);`
   - `const runEnv = { ...pipelineEnv(ctx, slug ?? ''), ...mergeChoices(slug ? readRunOptions(ctx.reg, slug).choices : {}, choicesIn(extra)) };`
   - A `readRunOptions` failure becomes `HttpError(400, message)`.
   - Import `pipelineEnv`, `mergeChoices`, `readRunOptions` and `autoApproveProblems` from `ai-sdlc-helper` (the first three are already exported).
3. `docsDir`: only when `resumes` and the run has a directory:
   `const v = runView(ctx, slug, { changes: false, tailLines: 0 }); v.dir ? path.join(v.dir, ctx.backlogDir, slug) : undefined`.
4. `problems = choosesAgent(extra) ? await startProblems(p.path, runEnv, from, docsDir) : autoApproveProblems(p.path, runEnv, from, docsDir)`; a non-empty list is `HttpError(400, problems.join('; '))`, as now.
5. Call sites:
   - Backlog create with `start: true`: no `from`, no slug (`body.slug` is not validated yet). The check stays before the item is written.
   - `start`: `from = fromOf(body.from)`, slug, `resumes = true`.
   - `restart`: `from = fromOf(body.from)`, slug, `resumes = false` (the permissions are discarded with the run).
   - `discard-stage` with `resume !== false`: `from = fromOf(body.stage)` (the stage the resume really starts at; today it passes `body.from`), slug, `resumes = true`.
6. Settings `GET`: add `'allowCodexAutoApprove'` to the `fileAgent` key filter so `sources` reports it.

The `answers`, `permissions`, `ci-fix` and `test-issues` resumes get no new pre-check; `runPipeline` refuses them. No web UI
markup or labels change, so `tools/UI-automation` and screenshots are not needed.

## 6. Tests (Red tests stage)
Every new test must fail before Implement. So each "is allowed" assertion sits in the same test as a contrasting refusal or
as a setting the current schema rejects. Use only existing exports and signatures (the red gate typechecks the test files):
do not import `autoApproveRefusal` or `autoApproveProblems`, and do not pass `startProblems` a fourth argument. Assert on
config objects with `toMatchObject`.

New `test/codex-permissions.test.ts` (project helper as in `test/agent-check.test.ts`; `startProblems` with codex stages and no model needs no codex CLI):
1. `resolve`: default is `false`; project `true` gives `true`; `"true"` and `1` give `agent.allowCodexAutoApprove: must be true or false`, in the file and in `SDLC_PERSONAL_AGENT`.
2. `resolve`: env `1` beats a file `false`, env `0` beats a file `true`, personal `false` beats a file `true`, env beats personal; `yes` gives an error naming the variable.
3. `mergeAgent` and `agentSources`: personal `false` over project `true`, source `personal`; project only gives source `project`.
4. `startProblems`: codex on `spec` and `plan` is one line naming `stage spec`, both opt-in instructions and `(and 1 more stage)`; the same project passes with env `1` and with `allowCodexAutoApprove: true`.
5. Multi review: codex on `test-audit`, `review`, `review-2`..`review-5`, `resolve-review-1`..`5`, `resolve-judge` and `review-summary` gives one line naming `review-summary` with no "more" suffix. Single mode: codex on `review` is refused.
6. `FROM`: codex on `spec` is refused from `spec` and passes from `review`. Codex on `resolve-conflicts` is refused from `spec`, `finalise` and `resolve-conflicts`.
7. Fix loop: codex on `implement` from `review` is refused; passes with `review.maxLoops: 0`, and from `finalise`.
8. Overrides: `AGENT_PLAN=codex` and `SDLC_FORCE_AGENT=codex` are refused; a codex project with `SDLC_FORCE_AGENT=claude` passes while the same project without it is refused.
9. `runPipeline` through `fixture`/`pipeline` (`test/pipeline-fixture.ts`) with a counting `spawnAgent`: codex on `plan` from `spec` exits 1, spawns no agent (Spec included), prints the refusal to `stderr` and writes it to `errors.log`.
10. `runPipeline` bypass: codex on `spec` is refused; with `<LOG>/permissions.json` listing `spec` in `bypass` (shape: `loadState` in `src/permissions/index.ts`) the Spec agent is spawned with `codex`.

`web/test/server.test.ts` (set `agent.harness: 'codex'` or stage settings in the repo's `sdlc.config.json`):
1. `start` with no `env` is a 400 naming `SDLC_ALLOW_CODEX_AUTO_APPROVE=1`, and no worktree is made; backlog create with `start: true` is a 400 and writes no item; `restart` is a 400.
2. The same `start` succeeds with the opt-in saved as a Run behaviour variable (`PUT run-behaviour`, `{ env: {...} }`), after first asserting the refusal without it.
3. Codex on `spec` only: `start` is refused from `spec` and accepted from `review`.
4. A run whose `permissions.json` lists the codex stage in `bypass` is accepted on `start`, after asserting the refusal without it.
5. Settings `GET` reports `sources.allowCodexAutoApprove` as `project`, and saving a codex harness without the opt-in still returns 200.

Existing tests that run Codex without the opt-in must add `SDLC_ALLOW_CODEX_AUTO_APPROVE: '1'` to their run environment, in the
Red tests stage because Implement may not edit tests. Keep their names unchanged:
- `test/edit-settings.test.ts`: "a run starts each stage's agent with that stage's harness, model and effort" (third argument of `commandsOf`).
- `test/edit-settings.test.ts`: "AGENT_<STAGE> picks one stage's harness for the run; a wrong one is refused".
- `test/stage-no-artifact.test.ts`: "a codex stage is told to read with its shell, and its JSONL answer is read and quoted".

Check each file with `ai-sdlc-helper run --file <file>`.

## 7. Docs (separate step, checked in Review, no tests)
- `README.md`, Settings section: `agent.allowCodexAutoApprove`, what Codex does under `acceptEdits`, the personal setting,
  `SDLC_ALLOW_CODEX_AUTO_APPROVE=0|1`, precedence, which stages count (including the Review fix loop) and the bypass exception.
- `CHANGELOG.md`, `## [Unreleased]` under "Behaviour changes to know before upgrading": existing Codex setups are now refused until they opt in.

## Order
1. Red tests (section 6).
2. Settings and personal settings (1, 2).
3. Check, then pipeline and server enforcement (3, 4, 5).
4. Docs (7).
