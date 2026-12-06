# all-model-effort-support

Type: bug
Priority: P1 (high)
Source: planned 2026-11-27 (plan only, #202; #201 fixed agy alone), not listed in the backlog until 2026-12-06, after
resuming a run failed on effort and model names.

## Problem
Each agent's models take different efforts, and the pipeline decides the effort in more than one place against more than
one list. A setting nobody chose can stop a run, a picker can offer a value a later check refuses, and the value that was
checked is not always the value the agent is started with.

## Done when
Every agent (claude, agy, codex, opencode, a declarative plugin) is checked as set out in plan-1.md. Items under "Open"
there are either closed or moved to their own backlog entry.
