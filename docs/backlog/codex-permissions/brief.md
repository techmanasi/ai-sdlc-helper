---
pr: https://github.com/techmanasi/ai-sdlc-helper/pull/304
---

# codex-permissions

Type: improvement
Priority: P2 (normal)
Source: User, 2026-12-04: "Skip R9, not R8 - move to future plan" (release readiness, docs/plans/release-readiness-rest.md)

## Problem

Under `acceptEdits`, Claude gets a list of allowed commands. Codex has no per-command list and runs with
`--approve-for-me` (`src/pipeline/harness/codex.ts`): requests are approved by an automatic review inside its
`workspace-write` sandbox. A stage on Codex may be allowed to do what the same stage on Claude would not. This comes
from reading the code; what Codex actually permits has not been tested.

## Options

1. Say so: the README states the difference, and `doctor` and the run output note it for each stage on Codex.
2. Opt in: a Codex stage runs only after a setting accepts the broader rights. Existing setups stop until it is set.
3. Narrow: run Codex in the sandbox without automatic approval. Its behaviour under `codex exec` is unverified.

## Decision, 2026-12-10

The user: Codex auto-approval is always allowed, in all stages, so that runs need no one. The opt-in of #304 is removed;
the README states the difference between the agents (option 1).

## Expected behaviour

An option is chosen and built. Try option 3 in a scratch project before ruling it out.
