# Plan: the rest of release readiness

Status on 2026-12-04, findings checked against `main` at 5a06701; #267 (auto-accept) has merged since. The findings come from [ui-refresh.md](ui-refresh.md).

In this plan: R2, R3, R6, R7, R9. Moved to the future plan: R5 (`claude-code-plugin`), R8
(`signin-token-constant-time`), R10 (`fix-dependabot-alerts`), R12 (`release-smoke-test-ui`), R13 (`windows-support`).

## Order

| PR | Findings | Kind | Depends on |
|---|---|---|---|
| A | R2, R3 | docs only | the npm answer below |
| B | R7, R6 | code | nothing |
| C | R9 | docs and a little code | the decision below |

Each is its own branch and PR into `main`. Tests run in GitHub Actions.

## PR A: README, release guide and changelog (R2, R3)

- `README.md`: install lines name `techmanasi/ai-sdlc-helper`; drop "the npm release comes next" and "Once it is
  published to npm" (0.1.1 is published); say Settings are editable; add `gh` to Requirements (needed for pull requests
  and `tests.fullSuite: "ci"`); check the title and the stage list against the UI.
- `docs/RELEASING.md` and `docs/PLAN.md`: name the real repository. The first-publish steps in RELEASING.md are done;
  say so. In PLAN.md leave `imaimai86/production-retail-and-wholesale`, which is the source of the port.
- `CHANGELOG.md` `[Unreleased]`: fill it from the merged PRs since 2026-11-20, including #267. It must say that a usage limit now stops
  the run unless `SDLC_LIMIT_RETRY` is set.
- Check: `npm run lint`; every command in the changed README sections exists in `ai-sdlc-helper help`.

**To confirm before writing (only the npm package owner can see it):** which repository is the npm Trusted Publisher
set to? `package.json` and the published 0.1.1 name `techmanasi`; RELEASING.md says `imaimai86`. If npm still names
`imaimai86`, the next release cannot publish until it is changed.

**Optional, owner's call:** the old public `imaimai86/ai-sdlc-helper` (last push 2026-10-25) could point to the real
repository or be archived.

## PR B: sync progress key and doctor checks (R7, R6)

R7:
- `web/server/index.ts`: the `pr-sync-progress` read and the three `syncing(...)` calls build the key from the Project
  object, so every project shares `[object Object]/<slug>`. Use `p.name`.
- Test: two registered projects with the same slug; a sync in one shows no progress in the other.

R6, in `src/registry/doctor.ts`, tested with the injected `spawn` and `which`:
- `gh` on PATH and `gh auth status`. Required when the full suite runs in CI, otherwise a recommendation.
- Sign-in for each agent CLI the project uses: `claude auth status`, `codex login status`. opencode is already checked
  through its model list. Find the matching `agy` command first; skip agy if there is none.
- Sign-in checks are recommendations, not failures: a CLI may work with an API key while reporting no sign-in.
- A check that cannot run says so; it never reads as passed.

## PR C: Codex permissions (R9)

Under `acceptEdits`, Claude gets a list of allowed commands. Codex has no per-command list and runs with
`--approve-for-me` (`src/pipeline/harness/codex.ts`): requests are approved by an automatic review inside its
`workspace-write` sandbox.

| Option | What it means | Trade-off |
|---|---|---|
| 1. Say so (recommended) | README states the difference; `doctor` and the run output note it for each stage on Codex | No change in rights |
| 2. Opt in | A Codex stage runs only after a setting accepts the broader rights | Stops existing setups until set |
| 3. Narrow | Run Codex in the sandbox without automatic approval | Behaviour under `codex exec` is unverified; stages may fail |

Recommendation: option 1 now, and try option 3 in a scratch project before deciding on more.

## Done when

- A: no install or release instruction names the old repository; the changelog covers the merged work.
- B: both fixes merged with their tests.
- C: the chosen option merged.
