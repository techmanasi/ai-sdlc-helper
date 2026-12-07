# Cost of codex-permissions

Written by the pipeline at 2026-12-08 02:40 from `logs/attempts.jsonl`; updated with each stage's commit.
`≈` marks dollars estimated from the model's list price (the agent reported tokens only); `free` is a model that cost
nothing; `no price` is a round with tokens whose model has no known price.

**Total: $1.97 · 253.3k tokens · 8m 37s run time · 7m 35s agent time · 5 runs**

2 rounds with tokens and no price are not in the dollar figures.

## By stage, all runs

| Stage | Passes | Time | Agent time | Rounds | Models | Input | Output | Cache read | Cache write | Tokens | Cost |
| --- | --: | --: | --: | --: | --- | --: | --: | --: | --: | --: | --: |
| Spec | 3 | 3m 35s | 2m 56s | 2 | gemini-4-hydrogen-medium | 195.0k | 19.5k | 0 | 0 | 214.6k | no price |
| Plan | 2 | 4m 53s | 4m 39s | 2 | sonnet | 52 | 38.7k | 2.62M | 329.7k | 38.8k | $1.97 |
| **Total** |  | **8m 37s** | **7m 35s** | **4** |  | 195.1k | 58.3k | 2.62M | 329.7k | **253.3k** | **$1.97** |

## By run

| Run | Started | From | Result | Time | Rounds | Tokens | Cost |
| --: | --- | --- | --- | --: | --: | --: | --: |
| 0 | 2026-12-07 22:26 | start | stopped | 0s | 0 | 0 | — |
| 1 | 2026-12-08 02:26 | spec | failed | 6s | 0 | 0 | — |
| 2 | 2026-12-08 02:27 | spec | paused | 1m 40s | 1 | 106.2k | no price |
| 3 | 2026-12-08 02:32 | spec | paused | 3m 35s | 2 | 120.8k | $0.78 |
| 4 | 2026-12-08 02:36 | plan | running | 3m 16s | 1 | 26.4k | $1.19 |

### Run 1: 2026-12-08 02:26, from spec, failed

| Stage | Time | Agent time | Rounds | Models | Tokens | Cost |
| --- | --: | --: | --: | --- | --: | --: |
| Spec | 3s | 0s | 0 | — | 0 | — |

### Run 2: 2026-12-08 02:27, from spec, paused

| Stage | Time | Agent time | Rounds | Models | Tokens | Cost |
| --- | --: | --: | --: | --- | --: | --: |
| Spec | 1m 38s | 1m 25s | 1 | gemini-4-hydrogen-medium | 106.2k | no price |

### Run 3: 2026-12-08 02:32, from spec, paused

| Stage | Time | Agent time | Rounds | Models | Tokens | Cost |
| --- | --: | --: | --: | --- | --: | --: |
| Spec | 1m 54s | 1m 31s | 1 | gemini-4-hydrogen-medium | 108.4k | no price |
| Plan | 1m 39s | 1m 33s | 1 | sonnet | 12.4k | $0.78 |

### Run 4: 2026-12-08 02:36, from plan, running

| Stage | Time | Agent time | Rounds | Models | Tokens | Cost |
| --- | --: | --: | --: | --- | --: | --: |
| Plan | 3m 14s | 3m 06s | 1 | sonnet | 26.4k | $1.19 |
