# release-smoke-test-ui

Type: improvement
Priority: P2 (normal)
Source: User, 2026-12-04: "Skip R12, R10, R8, R5, R13 - move to future plan" (release readiness, docs/plans/release-readiness-rest.md)

## Problem

The smoke test in `.github/workflows/release.yml` runs `--version`, `help`, `detect` and `skill`, never `ui`, so a package without a working web UI could be published.

## Expected behaviour

The smoke test starts `ui` from the installed tarball, fetches the page with the sign-in link, and stops the server it started.
