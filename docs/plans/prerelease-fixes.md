# Pre-release fixes (2026-12-08)

Release test loop: independent review, fix, review again, until no blocker is left. Fixes go into
`feat/prerelease-fixes`, one PR each; that branch goes to `main` only with the owner's OK.

Release-ready means: no known way to lose or overwrite a user's work, push to the wrong place, expose the machine, or
fail to install and start; no recovery advice that would damage work. Anything smaller is listed as a known limit.

Owner's rule (2026-12-08): a run's folder belongs to the pipeline. Nobody else is meant to touch it, and losing
changes made there by hand is acceptable. So L3, L4, L6 and L7 below are not defects and were not kept.

## Round 1
- L1 Discard deletes an ordinary folder that sits where the worktree would be.
- L2 Start reuses another repository's checkout at the worktree path.
- L3 Discard stage deletes files the user added after the stage stopped, with no copy.
- L4 Resolve conflicts drops edits to `brief.md`.
- L5 Branch sync can force-push away a merge resolution on the remote task branch.
- L6 Undo resets whatever branch the worktree has checked out.
- L7 Resume aborts the user's own half-resolved merge.
- L8 Finalise ticks the item done when the requested pull request was not opened.
