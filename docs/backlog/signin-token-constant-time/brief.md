# signin-token-constant-time

Type: bug
Priority: P2 (normal)
Source: User, 2026-12-04: "Skip R12, R10, R8, R5, R13 - move to future plan" (release readiness, docs/plans/release-readiness-rest.md)

## Problem

The cookie and header checks use `same()` (`web/server/http.ts`), but the sign-in URL check in `web/server/index.ts` compares with `t !== token`.

## Expected behaviour

The sign-in URL check uses the same constant-time comparison. A wrong or missing token is still refused (tested at the server).
