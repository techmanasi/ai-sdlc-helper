# Implement restarts: reuse unchanged test results, check the agent first, keep each round's error

Base branch: `feat/stages-rail-redesign`. One PR.

## Why
A run restarted at Implement (Retry, Resume, a usage limit, a crash) is a new process, so it reinstalled the plan's
dependencies and ran "the tests to see where things stand" every time. In `fix-loop-red-gate-kind` that baseline took
6 to 18 minutes per restart, on code no one had changed, and several restarts then died within seconds on an agent
usage limit. Separately, a round's error lived only in `logs/impl-1.json`, which the next round's first attempt
overwrites, so round 6's reason was gone once round 7 started.

## What changes
1. **Test results are reused while the code is unchanged** (`src/pipeline/tests-reuse.ts`).
   - Every baseline run and every Implement gate writes `logs/tests-state.json`: a fingerprint of the worktree (HEAD,
     the diff of tracked files, the content of untracked files, the logs folder left out), the test list and the
     test configuration, plus a hash of the `tests.log` it produced.
   - Implement's baseline is skipped when the fingerprint matches and `tests.log` is the one recorded. The step pill
     reads "Running the tests to see where things stand: unchanged since HH:MM, result reused".
   - Coming back from another stage changes HEAD (new tests, a repair), so the baseline runs, as before.
   - A failed gate is itself the record: a restart after it, with no edits, reuses it.
   - `SDLC_FRESH_BASELINE=1` always runs the baseline.
2. **Dependencies are installed once per dependency list** (`src/pipeline/deps.ts`). `logs/deps.json` keeps the
   planned list and the lockfile's hash; while both match and `node_modules` is there, nothing is reinstalled and
   the pill says so.
3. **The agent is checked before a slow step** (`checkAgent` in `src/pipeline/agent.ts`). When the baseline is going
   to run, Implement first asks its agent, read-only, to reply OK (2 min limit). A usage limit or a failure stops the
   round at once with the agent's own message, before minutes of tests. `SDLC_AGENT_CHECK=off` turns it off. No
   check runs when the results are reused, since nothing slow is ahead.
4. **Each round keeps its error.**
   - A usage-limit stop now records its attempt row (with the provider's message), like any other agent failure.
   - The round record carries `error`: the reason the run stopped, as the run output printed it.
   - The run page's "Show error" falls back to the round's own error, so every earlier round keeps its reason.

## Tests
`test/tests-reuse.test.ts` (fingerprint changes with edits, untracked files and HEAD; not with the logs folder;
reuse needs the same `tests.log`), the deps skip, `checkAgent` with a fake spawn (limit, failure, ok), the round
record's `error`, and `roundError`'s fallback.
