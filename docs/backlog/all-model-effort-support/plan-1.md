# Plan: consistent model effort support across agents

Rewritten 2026-12-06 after checking the 2026-11-27 plan against `main` (c9e8441) and each installed agent.

## What was checked
Every model and effort each agent lists, through the pipeline's own validation (claude 2.1.336, codex-cli 0.170.0,
agy 1.5.25, opencode 2.2.7; no model was run).

| Agent | Listed | Found on `main` |
|---|---|---|
| claude | 3 built-in aliases without an API key; no effort lists | not checked against a list; the built-in names say 4.6 |
| agy | 4 models, each a fixed effort | when `agy models` fails or takes over 5 s, a built-in list of older models stands in for a day and refuses current ones |
| codex | 8 models, efforts low to max, 6 also `ultra` | `ultra` is listed and refused (6 pairs); a built-in list stands in when discovery fails and can refuse models the same way |
| opencode | 80 models; names also `minimal` and `thinking`; 18 without effort | `minimal` and `thinking` refused (21 pairs); 30 models refused when nobody chose an effort (built-in `medium`); 9 NVIDIA models routed under a name the CLI does not list |
| declarative | from the manifest: `supportsEffort`, `defaultEffort`, no list | `supportsEffort: false` does not clear the effort |

## Why
1. **Two resolutions.** `stageModel` decides the effort that is checked; `harnessSelection` (src/pipeline/agent.ts)
   decides again, from the settings, what the agent is started with. A built-in default is checked but never passed to
   agy, codex or opencode; a normalised value can be passed anyway.
2. **Two lists.** Pickers offer a model's own efforts; settings, `--effort` and `stageModel` accept a fixed list.
3. **Stand-in lists decide.** A failed discovery is treated as the account's catalog.
4. **Refusal instead of adjustment.** The 2026-11-27 plan asked for an unsupported effort to be omitted; nothing did.

## Rules
1. One function decides a stage's effort; validation, status and launch use its answer. The built-in stage efforts are
   Claude's: another agent gets an effort only when somebody set one.
2. A model's own list is authoritative. An effort in it is kept. Otherwise, and for `supportsEffort: false` or an empty
   list, no effort is passed and the agent uses the model's default. The run output says so, naming the stage, the model,
   the effort left out and the efforts the model has. This holds for every source of the setting.
3. No metadata means unknown: the effort is passed as set.
4. Accepted names: claude takes low, medium, high, xhigh, max. Agents with their own model ids also take minimal,
   thinking, ultra, and any name the chosen model lists. A name that is none of these is an error.
5. A stand-in list (discovery failed) refuses no model and adjusts no effort; the run warns with the reason. An `agy`
   id that names its effort takes none in any case.
6. A model is passed to its CLI under the id the CLI lists.

The 2026-11-27 plan preferred the model's declared default over omitting. OpenCode's "default" is only the first variant
listed, so omitting is used: the CLI then picks.

## Work
- Efforts and launch (rules 1 to 5): src/pipeline/models.ts, src/pipeline/agent.ts, src/pipeline/harness/*.ts,
  src/config/settings.ts, with tests per agent including a declarative one.
- Model ids and agy discovery (rules 5 and 6 for opencode and agy): done in #276.

## Test matrix
| Case | Expected |
|---|---|
| Every effort every listed model offers, per agent (fixtures) | accepted, and in the launch arguments |
| Effort the model lacks: from project, environment, `--effort` | omitted at launch; the run says so |
| Nothing set, agent other than claude | no effort argument |
| Model without effort support; declarative `supportsEffort: false` | no effort argument |
| Unknown metadata | passed as set |
| agy and codex discovery failing | no model refused; warning with the reason |
| Misspelt effort | error naming the accepted names |

## Open
- claude: whether `--effort` is right for every alias (haiku is listed as without effort) is not verified; its built-in
  names are out of date.
- Run page: after switching a stage's agent without picking a model, the effort picker reads the previous agent's model.
- A new effort name a CLI introduces is accepted once the model lists it, but not in `sdlc.config.json` until added.
