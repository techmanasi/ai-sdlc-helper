# Specification: Codex `acceptEdits` Permission Opt-In (`codex-permissions`)

## Overview

Under `acceptEdits`, the Claude harness receives an explicit list of allowed commands (`--allowedTools`), whereas the Codex harness (`codex` in `src/pipeline/harness/codex.ts`) has no per-command allow-list and instead runs with `--approve-for-me` inside its `workspace-write` sandbox. Because automatic approval can permit actions that Claude's per-command list would not, running any pipeline stage on Codex under `acceptEdits` requires an explicit opt-in.

This feature adds an opt-in setting (`agent.allowCodexAutoApprove` in `sdlc.config.json` and personal agent settings, and `SDLC_ALLOW_CODEX_AUTO_APPROVE` in the environment), defaulted to `false` everywhere, and enforces it before any stage starts in both `runPipeline` and `startProblems`.

---

## Configuration & Inputs

### 1. Project & Personal Settings
- **`sdlc.config.json` (`agent.allowCodexAutoApprove`)**:
  - Type: `boolean` (validated by `SCHEMA.agent` in `src/config/settings.ts`).
  - Default: `false` (off).
  - Non-boolean values fail schema validation with the standard boolean validation error (`agent.allowCodexAutoApprove: must be true or false`).
- **Personal Agent Settings (`overrides.agent.allowCodexAutoApprove`)**:
  - `allowCodexAutoApprove` is added to `PERSONAL_KEYS` in `src/config/personal.ts` so users can opt in (or opt out) per machine without modifying `sdlc.config.json`.
  - When merging personal agent settings onto project settings in `mergeAgent`, an explicit boolean (`true` or `false`) in personal settings overrides the project value (including `false` overriding `true`).
  - `AgentSources` tracks the source (`'personal'` or `'project'`) when `allowCodexAutoApprove` is set.
  - Note: Do **not** add `agent.allowCodexAutoApprove` to this repository's own `sdlc.config.json`.

### 2. Environment Variable
- **`SDLC_ALLOW_CODEX_AUTO_APPROVE`**:
  - `SDLC_ALLOW_CODEX_AUTO_APPROVE=1` enables the opt-in for the run/check, overriding `sdlc.config.json` and personal agent settings.
  - `SDLC_ALLOW_CODEX_AUTO_APPROVE=0` disables the opt-in for the run/check, overriding `sdlc.config.json` and personal agent settings.
  - Any other non-empty value fails config/start validation with a clear error (e.g. `SDLC_ALLOW_CODEX_AUTO_APPROVE: must be 0 or 1 (got ...)`).
  - Precedence order (highest to lowest): `SDLC_ALLOW_CODEX_AUTO_APPROVE` > personal agent `allowCodexAutoApprove` > `sdlc.config.json` `agent.allowCodexAutoApprove` > `false` (default).

---

## Behaviour

### 1. Stage Eligibility Rules
When checking whether a run requires the Codex auto-approve opt-in, inspect every agent stage from `FROM` onward (using the same stage ordering as `firstAgentStage(from)`) that **can run with `runAgent` in `acceptEdits` mode on the `codex` harness**:

1. **Stages included**:
   - All `runAgent` stages from `FROM` onward:
     - `spec`
     - `plan`
     - `red-tests`
     - `implement` (also covers CI-failure retries of Implement)
     - `test-repair`
     - `review` **when `review.mode` is `'single'`**
     - `review-summary` **when `review.mode` is `'multi'`**
     - `resolve-conflicts` (covers both Resolve conflicts and `lint-fix`, which runs on the `resolve-conflicts` stage; also included when `FROM=finalise` since `firstAgentStage('finalise')` starts at `resolve-conflicts`)
2. **Stages excluded**:
   - **Read-only audit stages** that run via `runAudit` with `-s read-only` (not `--approve-for-me`):
     - `test-audit`
     - `review` (when `review.mode` is `'multi'`, `review` is not used as a `runAgent` stage; `review`..`review-5` are read-only reviewers)
     - `review-2`, `review-3`, `review-4`, `review-5`
     - `resolve-review-1`, `resolve-review-2`, `resolve-review-3`, `resolve-review-4`, `resolve-review-5`, `resolve-judge`
   - **Stages already in `bypassPermissions`**:
     - When a run's `docsDir` is available (e.g. in `runPipeline`), check `modeFor(docsDir, stage)`. If a stage is already in `bypassPermissions` (via `permissions.json`), exclude it from the check.
   - **Stages using a non-Codex harness**:
     - Any stage whose resolved harness (accounting for `sdlc.config.json`, personal settings, `SDLC_AGENT`, `AGENT_<STAGE>`, and `--agent` / `SDLC_FORCE_AGENT`) is not `'codex'` is excluded.

### 2. Enforcement Points
1. **`startProblems(root, env, from)` (`src/config/agent-check.ts`)**:
   - Used by the web UI / server (`refuseBadChoice` and any pre-launch validation) before launching a run.
   - If any eligible stage from `from` onward resolves to `'codex'` and `allowCodexAutoApprove` is `false`, include the refusal message in the returned problems list.
   - Also ensure web server launch/start endpoints that validate via `startProblems` (including when `codex` is configured in `sdlc.config.json` or personal settings without per-request env overrides) refuse before creating/launching a run.
2. **`runPipeline(opts)` (`src/pipeline/run.ts`)**:
   - Checked during setup / before any stage runs (after resolving config, overrides, and `ctx.docs`, and before `stages(ctx, ...)`).
   - If any eligible stage from `from` onward resolves to `'codex'`, is not in `bypassPermissions` (per `modeFor(at(ctx, ctx.docs), stage)`), and `allowCodexAutoApprove` is `false`, fail the run before any stage starts (exit code `1` via `SetupError`, recorded in `errors.log` and printed to `err`).
3. **`saveProblems` (`src/config/agent-check.ts`)**:
   - Saving agent settings in the UI (`editSettings` / personal settings) must **not** be blocked by `allowCodexAutoApprove` being `false`, so users can configure Codex stages and toggle `allowCodexAutoApprove` independently; the refusal happens at run start (`startProblems` and `runPipeline`).

### 3. Refusal Message
When refused, the error message must clearly state:
- Which stage(s) are affected (grouped in the same style as `stageProblems`: naming the first affected stage and `(and N more stage(s))` when multiple stages are affected).
- That Codex under `acceptEdits` runs with `--approve-for-me` in its `workspace-write` sandbox (automatic approval without a per-command allow-list).
- The exact opt-in instructions: set `agent.allowCodexAutoApprove: true` in `sdlc.config.json` (or personal agent settings), or set `SDLC_ALLOW_CODEX_AUTO_APPROVE=1` in the environment.

---

## Error Cases

1. **Invalid `agent.allowCodexAutoApprove` in `sdlc.config.json` or personal settings**:
   - Non-boolean value (e.g. `"true"`, `1`) is rejected by schema validation (`agent.allowCodexAutoApprove: must be true or false`).
2. **Invalid `SDLC_ALLOW_CODEX_AUTO_APPROVE` in environment**:
   - Value other than `'0'`, `'1'`, or empty/unset is rejected with an explicit error naming `SDLC_ALLOW_CODEX_AUTO_APPROVE`.
3. **Codex configured on an eligible `acceptEdits` stage without opt-in**:
   - `runPipeline` exits with code `1` before starting any stage and prints the refusal message.
   - `startProblems` returns the refusal message; the web UI refuses to start the run with HTTP `400` and the refusal message.
4. **Mid-run safety**:
   - Because `test-repair`, `review` (single mode) / `review-summary` (multi mode), and `resolve-conflicts` (covering Resolve conflicts and lint fix) are checked upfront from `FROM` onward, a run is never refused halfway through for a later stage.

---

## Acceptance Criteria

1. `agent.allowCodexAutoApprove` is accepted in `sdlc.config.json` and personal agent settings (`overrides.agent`), defaults to `false`, and is not added to this repo's `sdlc.config.json`.
2. `SDLC_ALLOW_CODEX_AUTO_APPROVE=1` and `SDLC_ALLOW_CODEX_AUTO_APPROVE=0` override project and personal settings; invalid values fail validation.
3. A pipeline run or `startProblems` check with any `runAgent` stage from `FROM` onward on `codex` in `acceptEdits` mode is refused before any stage runs when `allowCodexAutoApprove` is `false`, and the refusal message names `agent.allowCodexAutoApprove: true` and `SDLC_ALLOW_CODEX_AUTO_APPROVE=1`.
4. Read-only audit stages (`test-audit`, `review-2`..`review-5`, `resolve-review-1`..`resolve-review-5`, `resolve-judge`, and `review` when `review.mode` is `'multi'`) on `codex` are **not** refused when `allowCodexAutoApprove` is `false`.
5. Stages skipped because `FROM` is later in the pipeline (e.g. `FROM=review` when `spec`/`implement` use `codex` and `review` uses `claude`) are **not** refused.
6. Stages already in `bypassPermissions` (in `permissions.json`) are **not** refused by `runPipeline` when `allowCodexAutoApprove` is `false`.
7. Later-stage `runAgent` stages (`test-repair`, `review` in single mode, `review-summary` in multi mode, `resolve-conflicts` / lint fix) on `codex` are caught upfront when `FROM` is at or before them.
8. When `agent.allowCodexAutoApprove: true` (in `sdlc.config.json` or personal settings) or `SDLC_ALLOW_CODEX_AUTO_APPROVE=1` is set, Codex `acceptEdits` stages are allowed to run as before.
