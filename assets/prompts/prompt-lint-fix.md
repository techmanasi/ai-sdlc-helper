This task's branch was just rebased onto its base, and the linter now fails on it. Fix the lint errors, and change nothing else.
{{LINT_NOTE}}
Do not change any file that already has uncommitted changes, any test file ({{TEST_FILES}}), the linter's configuration, package.json or sdlc.config.json: a fix that needs one of those is not yours to make, so say which and stop.
Do not commit, push or switch branches: the pipeline checks your change and commits it.
