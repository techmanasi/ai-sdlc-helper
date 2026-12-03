# Plan: the rest of release readiness

Status on 2026-12-04, findings checked against `main` at 5a06701; #267 (auto-accept) has merged since. The findings come from [ui-refresh.md](ui-refresh.md).

In this plan: R2, R3, R6, R7, R8. Moved to the future plan: R5 (`claude-code-plugin`), R9 (`codex-permissions`),
R10 (`fix-dependabot-alerts`), R12 (`release-smoke-test-ui`), R13 (`windows-support`).

## Order

| PR | Findings | Kind | Depends on |
|---|---|---|---|
| R8 | R8 | code: constant-time check of the sign-in link's token (`signin-token-constant-time`) | nothing |
| A | R2, R3 | docs only | nothing |
| B | R7, R6 | code | nothing |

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

The npm Trusted Publisher is `techmanasi` (owner, 2026-12-04), as in `package.json` and the published 0.1.1; correct
RELEASING.md to match.

**Optional, owner's call:** the old public `imaimai86/ai-sdlc-helper` (last push 2026-10-25) could point to the real
repository or be archived.

## PR B: sync progress key and doctor checks (R7, R6)

R7:
- `web/server/index.ts`: the `pr-sync-progress` read and the three `syncing(...)` calls build the key from the Project
  object, so every project shares `[object Object]/<slug>`. Use `p.name`.
- Test: two registered projects with the same slug; a sync in one shows no progress in the other.

R6, in `src/registry/doctor.ts`, tested with the injected `spawn` and `which`:
- `gh` on PATH and `gh auth status`. A recommendation also with the full suite in CI, since the run then falls back to
  the local suite; the check says so.
- Sign-in for each agent CLI the project uses: `claude auth status`, `codex login status`. opencode is already checked
  through its model list. Find the matching `agy` command first; skip agy if there is none.
- Sign-in checks are recommendations, not failures: a CLI may work with an API key while reporting no sign-in.
- A check that cannot run says so; it never reads as passed.

## Done when

- A: no install or release instruction names the old repository; the changelog covers the merged work.
- B: both fixes merged with their tests.
- R8: the fix merged with its test.
