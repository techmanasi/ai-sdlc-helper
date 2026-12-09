# Codex auto-approval test matrix

Each ID is a separately named Vitest case. The Review fix loop follows the plan's accepted decision, including earlier stages when loops are enabled.

| ID | Case | Test file |
| --- | --- | --- |
| C1 | Default is false | test/codex-permissions.test.ts |
| C2 | Project boolean true is accepted | test/codex-permissions.test.ts |
| C3–C6 | Reject string and number values in project and personal settings | test/codex-permissions.test.ts |
| C7–C8 | Environment 1 and 0 override project settings | test/codex-permissions.test.ts |
| C9 | Personal false overrides project true | test/codex-permissions.test.ts |
| C10–C11 | Environment overrides personal settings in both directions | test/codex-permissions.test.ts |
| C12 | Empty environment variable is unset | test/codex-permissions.test.ts |
| C13 | Invalid environment value is rejected | test/codex-permissions.test.ts |
| C14–C15 | Personal and project source attribution | test/codex-permissions.test.ts |
| C16 | Grouped refusal and complete opt-in guidance | test/codex-permissions.test.ts |
| C17–C19 | Environment, project, and personal opt-in permit a stage | test/codex-permissions.test.ts |
| C20–C26 | Each eligible single-review stage is refused | test/codex-permissions.test.ts |
| C27 | Multi-review audits are excluded; summary is included | test/codex-permissions.test.ts |
| C28 | Earlier Spec is skipped when starting at Review with no fix loop | test/codex-permissions.test.ts |
| C29–C31 | Resolve conflicts is checked from Spec, Finalise and Resolve conflicts | test/codex-permissions.test.ts |
| C32–C34 | Review fix loop checks Red tests, Implement and Test repair; disabled loop and Finalise skip them | test/codex-permissions.test.ts |
| C35–C37 | Per-stage and forced agent overrides select the checked harness | test/codex-permissions.test.ts |
| C38 | Saving Codex settings is independent of run approval | test/codex-permissions.test.ts |
| C39 | Pipeline refuses before spawning and records the error | test/codex-permissions.test.ts |
| C40 | Pipeline permits an already bypassed stage | test/codex-permissions.test.ts |
| C41 | Web start refuses before worktree creation | web/test/server.test.ts |
| C42 | Backlog creation with start refuses before writing the item | web/test/server.test.ts |
| C43 | Restart refuses | web/test/server.test.ts |
| C44 | Settings expose project source | web/test/server.test.ts |
| C45 | Saving Codex settings remains possible | web/test/server.test.ts |
| C46 | Saved run behaviour opt-in permits start | web/test/server.test.ts |
| C47 | Web start respects the requested stage | web/test/server.test.ts |
| C48 | Resuming a run honours its saved stage bypass | web/test/server.test.ts |

Review items: check README and changelog updates, and verify the repository's own configuration does not acquire the opt-in. Review test construction and naming rules manually; tests must not inspect test or documentation text.
