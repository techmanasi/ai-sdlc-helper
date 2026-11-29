# Rounds view: match the approved design

Base branch: `feat/stages-rail-redesign`. One PR per task, merged with
`gh pr merge <n> --rebase --admin` after CI is green and its rows are read.

The design gaps plan ([stages-rail-design-gaps.md](stages-rail-design-gaps.md)) put each
record on the run page. The approved screens (`.design/RoundsView.dc.html`, the
Step-error screens) also lay them out differently: a rail down the rounds, a card
where a round ends, and attempt rows with their own step pills and cost. A live
run (`fix-loop-red-gate-kind`) also showed a usage limit labelled "Stage check".
Each task names the record behind it; the UI shows nothing that no record verifies.

## Tasks

### 1. A usage-limit stop is Account, not Stage check
`stopKind` (`web/ui/src/stopKind.ts`) reaches "Stage check" whenever `v.tests.failed > 0`,
and during Implement the tests fail by design. When the run's latest stage round
recorded `cause: 'limit'`, the stop is Account, with that round's `error` as the
cause. Record: the latest `StageRound.cause` and `error`.

### 2. Rounds on a rail; the round end as a card
- A vertical rail runs down the round list: a hollow node per finished round, a
  filled node for the running one ("Round 3 · running"), a diamond per round end
  coloured by its kind.
- The header carries "started: <reason>" as a chip in the kind's colour, and the
  round's tokens beside its cost ("≈$0.27 · 915k tok", "so far" while running),
  following the Cost / Tokens / Off switch.
- The round end becomes a card in its kind's colours (the StopKinds palette):
  glyph tile, the cause in bold, "→ what happened next → round N", "lost ≈$ · tok"
  when the round was cut short, and Show error / Show findings on the card.
Records: `StageRound` (cause, next, startedBy, agent, model, error), attempts'
`usage.costUsd` and `tokens` inside the round.

### 3. Attempt rows with their own steps
Each attempt row shows the step pills it ran (Implementing, Tests unchanged, Unit
tests, Lint, Integration tests), each with its state and time, the failing count
on a failed tests pill, tokens on Implementing, the attempt's duration, its cost
and tokens on the right, "↩ Back to Implementing: <reason>" and Show error. The
round's own pills keep only the steps before the first attempt (install, agent
check, baseline). Records: `step` rows inside the attempt's window, the attempt's
`durationSec`, `tokens`, `usage`, `gate`, `error`.

### 4. Questions and answers per round
When answers are recorded, the run writes an `answers` row (stage, each
question with its suggestion and the answer). A round that ended on questions
gets the card "Asked N questions → you answered at HH:MM → round N" with
"Questions and answers (N)" listing each question, the suggestion and the
answer ("You took it" when they match). Runs from before the row keep today's
answered line.

## Already covered
Step-error-3 (permission rows, Allow once): design gaps task 6. Step-error-4 (the
wait panel): task 7, "Retry now" left out. Step-error-5: #227.
