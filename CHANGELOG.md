# Changelog

All notable changes to `ai-sdlc-helper` are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). While the version is below 1.0.0, a minor version may
change commands or settings in ways that are not backward compatible.

The release workflow publishes the section whose heading matches the tag (`## [0.1.0]` for `v0.1.0`) as the GitHub
release notes. Keep new work under `## [Unreleased]`, and rename that heading to the version before tagging.

## [Unreleased]

### Behaviour changes to know before upgrading
- **A discarded task starts fresh.** The next Start or Restart makes a new branch from the base and takes nothing
  from earlier attempts, committed or not. Older branches are left as they are. A branch you put back with the command
  Discard saved is still continued.
- **Review fix-loop red gate and run-wide loop limit:** Review `missing-test` findings now accept new passing tests that fail before Implement (skipping Implement when nothing fails), while `blocker` findings require a failing test on the current tree; `review.maxLoops` now counts across the whole run (persisted across resumes and reset on Spec, Plan, Discard or Restart).
- **A usage limit now stops the run.** The message names the reset time and the agent is not run again. To wait it
  out as before, set `SDLC_LIMIT_RETRY` to the seconds between tries (default 0, off); `SDLC_LIMIT_MAX_WAIT` caps the
  wait (#78, #79).
- Finalise marks a pull request it knows about ready for review, including a draft opened for CI when *Create PR* is
  off (#197).
- A run does not bring other people's commits on its GitHub branch into the task: the branch sync moves the run to a
  new `<branch>_<n>`. `SDLC_MOVE_BRANCH=0` turns the move off (#132, #158).
- New tests that already pass before implementation are refused at Red tests (#151).
- An unknown Claude model name or `SDLC_AGENT` is refused, when settings are saved and when a run starts (#288, #290).
- The agent, model and effort chosen for a run are kept with it and used by retry, resume and restart (#292).
- Agent, model and effort: screens and run records no longer name Claude models for other agents, a missing or
  signed-out CLI says how to fix it, failed model lists say so, and JSON-declared agents can be used (#288 to #292, #298).

### Security
- The web UI compares the sign-in link's token in constant time, as it already did for the cookie and header.

### Added
- **Full test suite in CI** (`tests.fullSuite: "ci"`): a draft PR opens at Red tests and Implement waits for green CI
  (#85).
- **Resolve conflicts** stage after Finalise, with independent reviewers when the agent is unsure (#86, #99).
- **Branch sync** with GitHub before every stage, and a push check after Plan (#132, #158).
- **OpenCode** as an agent for the pipeline's stages (#104).
- `discard-stage`, to retry a stage from a clean tree, and **Undo last start** (#74, #98).
- Copies of a run's files kept at each step, and `delete-copies` to remove them.
- Web UI: edit a backlog item; the files changed per stage as a tree; Markdown files rendered; one searchable model
  list with a refresh button; a stop card for each kind of stop; rounds and Implement attempts with their errors, cost
  and questions; search on the Completed page; run behaviour and appearance settings; a default editor per project.
- Web UI: set the Review loop limit; add a note to a resumed stage or to Review; mark a draft PR ready; accept a
  suggested answer and add to it; retry at once during a usage-limit wait.
- **Auto-accept** as a project default, and each run's own choice saved with the run (#267).
- A code indexer setup dialog in the web UI.
- `doctor` reports whether `gh` is installed, and whether `gh`, `claude` and `codex` are signed in
  (recommendations).
- Run page: the test lock, the steps of each stage, time, tokens and cost per stage, and the pipeline's guarantees as
  live facts; recovery shown as three cards; an output panel that follows the log (#161, #164).
- Board as rows with a stage strip, filters (All, Running, Needs you, Failed) and a Cost column; a whole-run totals
  strip on the run page (#164, #180).
- Dollars and tokens for every agent and model, and each task's cost, tokens and time kept in git (#175, #176).
- Desktop and sound notifications when a run needs you, a sign-in screen and a loading state (#163).
- Review reports its findings and they go back through Red tests (#165).
- `tools/UI-automation/sdlc-ui.js`, a browser script that reads and drives the web UI (#178).
- **Handoff.** When a stop names the stage a run resumes at, its reason is written to `logs/handoff.json` and given to
  that stage's agent at the next start (`{{HANDOFF}}` in the Spec, Plan, Red tests and Implement prompts), so a resume
  no longer repeats the same work and the same stop.

### Changed
- Every agent stage first checks that its agent can run.
- Implement runs the task's red tests by name, and reuses test results while the code is unchanged.
- The web UI updates from events instead of polling, and the board and Completed page load much faster (#117 to #145).
- The pipeline commits the pull request link and reports on the run's branch and no longer writes into the main
  checkout (#153, #156).
- Errors are kept in full in `errors.log` (#130, #150).

- Run page: an always-visible stage pane under the stage rail, joined to the selected tile, showing the steps of the
  running (or stopped) stage, its rounds, agent, model and effort. Tiles show a round pill and a pull request badge; a
  stage that has not started lists the steps it will run.
- Static files are compressed and cached, there is no Google Fonts request, and the theme is set before the first
  paint (#162).
- An open test lock is recognisable at a glance (#174).
- New tests that already pass before implementation get one Red tests retry, told which tests pass, before the run
  stops and goes back to Plan.
- Every new test, and every row of a parameterised test, must have a unique name in its file; the red gate stops names
  that repeat after one Red tests retry.

### Fixed
- Discard stage refuses a stage record that names a path outside the run's folder; a start refused after Discard no
  longer sends the retry to the discarded branch; Discard moves aside the undo pointer so Undo does not offer the old
  run; Stop leaves a process alone when a finished run's pid was reused; a merge on origin is never taken for "the same
  commits" when pushing; the permission hint says to resume afterwards; `add --pr` on an origin that cannot take a pull
  request still registers the project and skips only that step.
- The web server no longer fails on a stray browser cookie, a broken project list, a closed event stream or a malformed
  request, and the web app shows readable errors instead of raw JSON or silence.
- A test file pattern with an unclosed or nested brace no longer hangs the command; `fetch` checks every redirect against
  the allowed hosts; `add --pr` refuses early on a non-GitHub remote; a `package.json` with a byte-order mark is read;
  `--version` works from a path with spaces; the Node minimum is stated as 18.18.
- Start, Discard and Undo refuse a folder that is not the run's own (for example another project's checkout at the same path).
- Branch sync stops instead of force-pushing over a merge on origin.
- Finalise leaves a backlog item open when the requested pull request could not be opened.
- Pipeline agents can run the full test suite with bare `ai-sdlc-helper run`, and permission pauses now show how to grant access and resume the current stage.
- The progress of a PR sync was shared between projects with a run of the same name.
- A run whose process was killed is closed as interrupted, and its orphaned pipeline is stopped (#155).
- A harness no longer keeps a model or effort that belongs to another one (#199, #200, #201).
- The env quick buttons add a row for you to fill in (#179).
- A failing test was labelled flaky when a same-named test in its file passed on the re-run; retry results are now
  matched per occurrence.
- Discarding a stage kept the run's stop and moved the run to the stage before, so a stage that had passed showed
  as stopped with the discarded stage's reason. Now the run stays at the discarded stage, in a new `ready` state, and
  resumes there. The stages before it stay done, and the last one that ran can be discarded next, one stage at a
  time back to Spec.
- A run that failed before its first stage (a bad model or effort, say) said it stopped at Spec and offered
  `--from spec`, so resuming redid stages that had already passed. It now marks its own output as it starts, keeps
  where it resumes in `resume_from`, and the recovery hint says `Setup (before <stage>)` with the stage's own error
  and `--from <stage>`.

## [0.1.1] - 2026-11-01

### Fixed

- **UI performance & mobile hotspot load times.** Eliminated synchronous `gh pr view` network calls from the board polling loop, added a 60-second in-memory TTL cache for PR status lookups, and made Google Fonts non-blocking so the web UI renders instantly offline and on cellular connections.

## [0.1.0] - 2026-11-01

The first release: the SDLC pipeline rewritten in TypeScript as a CLI and web app that works on any Node or TypeScript project, with guaranteed forward progress and zero dead-ends.

### Added

- **Node.js & TypeScript Zero Dead-End Recovery System.** Guaranteed forward progress across all 7 pipeline stages
  (Spec, Plan, Red tests, Implement, Test repair, Review, Finalise). Every pause, refusal, or failure produces a
  structured diagnosis and 3 actionable resolution paths: Autonomous (1-click / flag fix), Human-in-the-Loop (guided
  pointers to questions.md, test-issues.md, etc.), and Escape Hatch (stage rewinds, bypasses, or git checkpoint recovery).
- **Web UI Stage Recovery Action Card.** Displays high-visibility diagnostics on paused, failed, or refused runs with
  one-click resolution buttons, file inspection links, and bailout controls.
- **The web app: `ai-sdlc-helper ui`.** A local server (127.0.0.1, token-protected) and a browser app to run the whole
  pipeline without the terminal: a live board, runs with their questions, refused actions, output and files, start,
  resume, restart, stop and discard, per-run environment (model and effort per stage), new backlog items, projects and
  doctor, a command palette, light and dark themes. It lives in `web/` and uses the engine only through its public entry.
- **`runView`, `boardView`, `answerQuestions`, `addBacklogItem`** in the library, for monitors of the pipeline.
- **`ai-sdlc-helper triage`** turns a report into backlog items: a Claude agent follows the shipped triage prompt
  (interactive, so it can ask; or headless with `--print`), writes each `brief.md` and index line, and the tool lists
  the new items and commits exactly those files on the current branch when asked (`--commit`). It never pushes.
- **New dependencies are installed by the pipeline.** The Plan stage may read a library's published docs (WebFetch,
  WebSearch, context7, or the new `ai-sdlc-helper fetch <https-url>`, a GET-only read from package-doc hosts) and
  lists exact versions under `## Dependencies` in the plan; Implement installs them first, without install scripts.
- **Usage limits are waited out.** An agent that hits the account's usage limit runs again after the reset
  (`SDLC_LIMIT_RETRY`, `SDLC_LIMIT_MAX_WAIT`); `status.json` has a `note` meanwhile.
- **Read-only commands for every stage agent** (`cat`, `grep`, `git show`, `npm view` and the like), so harmless reads
  are not refused.

### Fixed

- The run logs (`<backlog>/<slug>/logs/`) are never committed and never show in `git status`: the folder ignores
  itself. A project without its own ignore entry had them in the Red tests and feature commits.
- A refused `npm run <script>` (and pnpm, yarn, bun `run`/`exec`) asks for a rule naming that script, not one that
  allows every script.
- `status` and `changes --all` list only this project's runs; the run registry is shared by every checkout of the
  repository.
- When graft (or graphify) is installed but the project has no index yet, the warning says to build the index, not
  to install the tool.
- The run controls work on the checkout they are run in. A project that is one worktree of a bigger repository
  used the main working tree's settings (its `git.base`, backlog and links were ignored, so runs started from the wrong
  branch); saved permission rules went there too. A command run inside a pipeline's own worktree still maps back to the
  checkout that started it (recorded as `root` in the run record).
- The shipped `triage` and `sdlc` skills no longer refer to production-retail's scripts (`scripts/sdlc.sh`,
  `sdlc-mod.sh`, `Engineering/bugs.md`) or its API conventions, and triage no longer pushes a branch itself.
- A Test repair claim that cites the plan is accepted.
- A refused command line such as `cd x; sed …` asks for the rule of the part that was not allowed (`sed`), not an
  allowed one, and is not asked again once allowed.
- The files per stage credit a stage with an earlier stage's file that it changed and committed.
- **Settings and detection** (#1). The `ai-sdlc-helper` command reads `sdlc.config.json` from your project, then
  detects what it can, then falls back to defaults. It finds Jest, Vitest, Mocha, node:test and any runner that writes
  JUnit XML (`generic-junit`), with their test files and test command.
  - `detect`, `show`, `layout` and `node` show what was found and the resolved settings.
  - `suggest` and `init-tests` set up a test framework for a project that has none, picked to fit the lowest Node
    version the project allows.
  - When the project asks for its own Node version (`.nvmrc`, `.node-version`, `.tool-versions`, `volta.node`,
    `engines.node`), its commands run through fnm, Volta, nvm or npx.
  - `code-search` picks the code indexer the agents search with (graft, graphify, your own, or none), and `skill`
    prints a skill's text for your project.
- **Project registry** (#2). `add`, `list`, `remove` and `doctor` keep a list of your projects in
  `~/.config/ai-sdlc-helper/` (`%APPDATA%` on Windows) and check that a project has what the pipeline needs.
- **Guide to watching several worktrees** (#3), with how to install `watch` on each operating system.
- **Test runs and test checks** (#4). `run` runs a suite, or a single test file with `--file`, and writes one result
  format for every runner; `parse-report` reads JUnit XML; `testcheck` holds the checks the pipeline uses between
  stages (test diffs, test locking, resume and retry). An opt-in guard for flaky suites reruns failed files once and
  limits workers.
- **Changes, permissions, models and backlog** (#5). `changes` lists what a run changed; `permissions` and `permit`
  decide the actions a stage agent was refused; `model` manages your providers and models in
  `~/.config/ai-sdlc-helper/models.json` (an existing `sdlc/models.json` is still read); `backlog` lists the backlog
  by status.
- **Run controls** (#6). Each backlog item's pipeline runs in its own git worktree and branch, with `start`, `stop`,
  `restart`, `discard`, `status`, `watch` (`--follow`) and `changes`, and a cap on how many run at once.
- **The pipeline** (#7). `pipeline [slug]` runs Spec, Plan, Red tests, Implement, Test repair, Review and Ship with
  Claude Code agents, pausing for your answers to Spec and Plan questions and resuming with `--from <stage>`.
  - A resumed run never trusts the previous run's test log.
  - Agents get a command that runs one test file, so they do not run the whole suite for each change.
  - The gates retry a failing suite once and report tests that look flaky.
- A library entry point (`import { detect, resolve } from 'ai-sdlc-helper'`) for settings, detection, test framework
  set-up and code search.

[Unreleased]: https://github.com/techmanasi/ai-sdlc-helper/compare/v0.1.1...HEAD
[0.1.1]: https://github.com/techmanasi/ai-sdlc-helper/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/techmanasi/ai-sdlc-helper/releases/tag/v0.1.0
