The slug is the one given above.
Use a subagent so the main context stays small.
1. Read `{{BACKLOG_DIR}}/<slug>/specs-1.md` and `plan-1.md`.
2. Write `{{BACKLOG_DIR}}/<slug>/test-cases-1.md` and matching {{TEST_FRAMEWORK}} in {{TEST_FILES}} (mirror the source layout). Change nothing else.
   Tests verify the real code: every test must import or run the code under test (a function, a script, an endpoint, a plugin handler). NEVER write a test that reads, greps or asserts on the text of documentation (README.md, CLAUDE.md, AGENTS.md, any *.md, Docs/, API docs, comments). Documentation is checked in the Review stage, not by a test. A test that still passes when the feature code is missing is a defect.
   Give each spec case an ID (C1, C2, …) in `test-cases-1.md` and write the fewest tests that cover every case. Each case is its own named test (or parameterised row) with its ID in the name; do not merge separate cases into one long test. Do slow setup once per file, with non-blocking calls where the language has both.
3. Run `{{TEST_CMD}}`. It MUST fail. If it passes, the tests are not testing new behaviour: fix them.
4. Commit docs and tests: `[red-tests] test(<slug>): add failing tests`. Print the commit SHA.
