# Agent, model and effort: release fixes

Source: the release check of 2026-12-07 (second run), verdict NO-GO. Codes in brackets (B1, S3 …) are that report's.

Base branch: `feat/agent-model-fixes`. One PR per task into it, merged once CI is green. The base branch goes to
`main` only with the owner's OK.

## Decision

An unknown Claude model is refused, both when it is saved and when a run starts (owner, 2026-12-07).

A Claude model is known when it is one of:
- an alias: `opus`, `sonnet`, `haiku`, `fable`, `best`, `opusplan`, `default`, each optionally with `[1m]`;
- a full model name: `claude-<family>-<version>`, optionally dated or with `[1m]`, including the older
  `claude-3-5-sonnet-20241022` form;
- a `<provider>/<model>` that the provider lists (checked as today).

Not checked, because the names are the deployment's own: `ANTHROPIC_BASE_URL` set, or Claude Code pointed at
Bedrock, Vertex or Foundry (`CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`, `CLAUDE_CODE_USE_FOUNDRY`).

A full name is checked for its shape only: a well-formed name of a model that does not exist is still caught only by
the agent check before the stage.

## Tasks

1. **Model rules** (B2 pipeline side, S1, S2, S5, S8, the decision)
   - An agent other than claude with no model set records and prints no model, not a Claude default.
   - An effort that will not reach the agent (opencode on its default model, a provider without effort) is warned
     about and not recorded.
   - Claude's built-in list: no version numbers in names, `fable` added, `haiku` takes effort.
   - `SDLC_AGENT` with an unknown value is refused.
   - Unknown Claude models are refused at run start.
2. **Screens show what runs** (B2 UI side): New item, run page and stage defaults editor offer no Claude model or
   effort as the default of another agent.
3. **Save and start checks** (S3, S6)
   - Saving project or personal settings refuses what a run start would refuse (claude with `ultra`, codex with
     `opus`, unknown Claude model). Only problems the save introduces block it. Provider keys are not required to save.
   - Start, restart and add-and-start requests with invalid values get HTTP 400; a pipeline that refuses its settings
     writes `errors.log`.
4. **Missing or signed-out CLI** (B3, part of S9): the run says which CLI, and the command that installs or signs in;
   the recovery hint matches; `doctor` has an agy sign-in line; a project card does not say ready when its agent is
   not signed in.
5. **Start choices are kept** (B1): agent, model and effort given when a run starts (New item, flags, API) are saved
   with the run and used by retry, resume and restart until changed.
6. **Model lists** (B4, S7): pickers say when a list failed and that a built-in list is shown; listing does not block
   the server.
7. **Triage** (S4): uses the project's Claude model and effort. Triage depends on Claude Code sessions, so for a
   project on another agent it still runs claude, and says so in its output and on screen.
8. **Small items** (rest of S9): stale-save message as text, `pipeline` help lists opencode and ultra, New item points
   to Projects › Config.
9. **Declared agents** (S10): JSON manifests in the user's config folder `harnesses/` are loaded and selectable.
   JavaScript plugins are not loaded, so no code is run from that folder by the tool itself.

## Done when

Each finding has a test that fails before its change; targeted tests pass locally and the full suite in CI; UI PRs
carry screenshots and `tools/UI-automation/sdlc-ui.js` stays in step. Afterwards the release-check cases for B1-B4 and
S1-S10 are run again.

## Not in this plan

Triage on other agents; the 15 dependency alerts on `main`; the release check's unverified areas.
