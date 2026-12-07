# Decisions for codex-permissions

## Round 1 (2026-12-08)

### Q1: Setting name and where it can be set
The refusal message must tell the user **exactly which setting to add** to opt in to Codex's broader `acceptEdits` rights (`--approve-for-me` in `workspace-write` sandbox). Should this be a boolean in `sdlc.config.json` only, or also an environment variable (for one-off `--agent codex` / `AGENT_<STAGE>=codex` runs without editing `sdlc.config.json`)?
**Suggested:** `agent.allowCodexAutoApprove: true` in `sdlc.config.json`, also overridable via `SDLC_ALLOW_CODEX_AUTO_APPROVE=1` in the environment (and `agent.allowCodexAutoApprove` allowed in personal agent settings).
**Answer:** accept. Name it exactly as suggested. The default is off everywhere. Do not add the opt-in to this repository's own sdlc.config.json: that is the owner's decision.

### Q2: Which stages and entrypoints trigger the check
Read-only audit stages (`test-audit`, and multi-reviewer `review-*` / `resolve-review-*` / `resolve-judge` when `review.mode` is `multi`) run Codex with `-s read-only`, not `--approve-for-me`. Also, resuming with `FROM=<stage>` skips earlier stages. Should the check inspect only the stages from `FROM` onward that would actually run `runAgent` with `acceptEdits` (excluding read-only audit stages and any stage already in `bypassPermissions`), and should both `runPipeline` and `startProblems` (used by the web UI) enforce it?
**Suggested:** Yes — check only stages from `FROM` onward that would run with `acceptEdits` (including `review` when `review.mode` is `single`), and enforce it in both `runPipeline` (before any stage starts) and `startProblems` (so the web UI refuses before launching).
**Answer:** Yes, as suggested, and also count stages that can run later in the same run if they would use Codex with acceptEdits (Test repair, lint fix, CI fix and Resolve conflicts), so a run is never refused halfway.
