# Cost of codex-permissions

Written by the pipeline at 2026-12-08 02:34 from `logs/attempts.jsonl`; updated with each stage's commit.
`≈` marks dollars estimated from the model's list price (the agent reported tokens only); `free` is a model that cost
nothing; `no price` is a round with tokens whose model has no known price.

**Total: no price · 214.6k tokens · 3m 31s run time · 2m 56s agent time · 4 runs**

2 rounds with tokens and no price are not in the dollar figures.

## By stage, all runs

| Stage | Passes | Time | Agent time | Rounds | Models | Input | Output | Cache read | Cache write | Tokens | Cost |
| --- | --: | --: | --: | --: | --- | --: | --: | --: | --: | --: | --: |
| Spec | 3 | 3m 24s | 2m 56s | 2 | gemini-4-hydrogen-medium | 195.0k | 19.5k | 0 | 0 | 214.6k | no price |
| **Total** |  | **3m 31s** | **2m 56s** | **2** |  | 195.0k | 19.5k | 0 | 0 | **214.6k** | **no price** |

## By run

| Run | Started | From | Result | Time | Rounds | Tokens | Cost |
| --: | --- | --- | --- | --: | --: | --: | --: |
| 0 | 2026-12-07 22:26 | start | stopped | 0s | 0 | 0 | — |
| 1 | 2026-12-08 02:26 | spec | failed | 6s | 0 | 0 | — |
| 2 | 2026-12-08 02:27 | spec | paused | 1m 40s | 1 | 106.2k | no price |
| 3 | 2026-12-08 02:32 | spec | running | 1m 45s | 1 | 108.4k | no price |

### Run 1: 2026-12-08 02:26, from spec, failed

| Stage | Time | Agent time | Rounds | Models | Tokens | Cost |
| --- | --: | --: | --: | --- | --: | --: |
| Spec | 3s | 0s | 0 | — | 0 | — |

### Run 2: 2026-12-08 02:27, from spec, paused

| Stage | Time | Agent time | Rounds | Models | Tokens | Cost |
| --- | --: | --: | --: | --- | --: | --: |
| Spec | 1m 38s | 1m 25s | 1 | gemini-4-hydrogen-medium | 106.2k | no price |

### Run 3: 2026-12-08 02:32, from spec, running

| Stage | Time | Agent time | Rounds | Models | Tokens | Cost |
| --- | --: | --: | --: | --- | --: | --: |
| Spec | 1m 43s | 1m 31s | 1 | gemini-4-hydrogen-medium | 108.4k | no price |
