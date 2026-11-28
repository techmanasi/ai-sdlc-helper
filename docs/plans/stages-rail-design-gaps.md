# Stages rail: the design gaps left after the redesign

Base branch: `feat/stages-rail-redesign`. One PR per task below, each merged with
`gh pr merge <n> --rebase --admin` after CI is green and its rows are read.

All 15 tasks of [stages-rail-redesign.md](stages-rail-redesign.md) have landed, and
the per-kind stop card came back in #227. This plan covers what the design
(StopKinds, RoundsView) still shows that the run page does not. Each task names
the record that backs it: the UI shows nothing that no record verifies.

## Tasks

### 1. Interrupted runs are not failures
`Board.tsx`, `boardStages.ts` ("Failed at <stage>") and `insights.ts` count an
interrupted run as failed. Use the run's stop kind: "Stopped by you" and a
kill from outside read as stopped, not failed. Record: `state`, `stoppedBy`.

### 2. Round header: agent, model, duration, cost
Each round's header shows `agent · model`, how long it ran and what it cost.
"started: <reason>" takes the tone of the kind that started the round.
Records: `StageRound.agent/model/started/ended/startedBy`; cost is the sum of
`attempts[].usage.costUsd` whose `at` falls inside the round. No cost is shown
when no attempt in the round recorded one.

### 3. Attempts inside their rounds
Implement's attempts move from the separate Attempts list into the round they
ran in ("Attempt 2 of 5"), under the heading "Rounds and attempts · newest
last". Record: `attempts[].at` against the round's `started`/`ended`.

### 4. Round end: cause → what happened next → round N
"Out of credits → you switched Implement to claude · sonnet and retried at
01:15 → round 2". The action comes from the next round: `startedBy`, its
`started` time, and its agent/model when they differ from this round's. A
round whose attempts recorded an error gets a "Show error" toggle. A round that
was cut short shows what it cost.

### 5. Tile marks per round, fix-loop badge, agent note
The tile's marks group per round, each ending in that round's end glyph, with
the existing `roundMarksLabel` as the label. A stage that went back for review
changes shows "fix loop N of M", with M taken from the review loop limit the run
used. Under the agent: "Locked while running" while active, and the cost of round
1 once a later round exists.

### 6. Questions and permission on the stop card
A run paused on questions gets a card with "Answer here" (moves focus to the
questions) and "Accept all suggestions" (the existing accept path). A permission
pause names its button "Allow once".

### 7. Waiting: how long so far
The wait panel adds "Waited N min so far" from `wait.since`. "Retry now" is left
out: nothing in the backend can end a usage-limit wait early and retry at once
(Stop waiting pauses the run).

### 8. Process: Raise timeout
When the failed attempt's error says "agent process timed out after Nms", the
card offers "Raise timeout". It sets `SDLC_AGENT_TIMEOUT_MS` to twice the
recorded value for this run, then retries.

### 9. Loop: Show findings
A round that ended in review changes offers "Show findings", which opens the
review document the run wrote (only when `docs` has it).

### 10. Repository: the fix for the case
For each repository case that the recovery hints recognise (merge conflict,
push refused, branch moved), the card's main button runs that case's fix
instead of a plain resume. Find the cases in `src/pipeline/hints.ts`.
Cases without a recorded fix keep "Resume from <stage>".

## Left out
- "Retry now" while waiting: no backend path (see task 7).
- "Questions and answers (N)" per round: the run records questions only for
  the current pause, not per round.
- Parallel reviewers and per-stage reviewers on doubt: out of scope in the
  redesign plan; the pipeline does not run them.
