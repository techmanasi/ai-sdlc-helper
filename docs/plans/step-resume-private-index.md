# Step resume: why a private git index

Part of [step-resume.md](step-resume.md). Written 2026-12-03. Every claim below was checked, either in the code (with the
file and line) or by a script in a throwaway repo (the "check N" numbers, 18 checks, all passing).

## What it achieves

Each finished step keeps a copy of the worktree's files. A resumed run can then put the worktree back to the last
finished step, and keep what a killed agent left, without changing anything the pipeline or the user relies on today.

How: a temporary index file (`GIT_INDEX_FILE`) is filled from the worktree (`git add -A`), turned into a tree
(`git write-tree`) and a commit (`git commit-tree -p HEAD`), and that commit is kept under `refs/sdlc-steps/<slug>`. A
restore reads the commit into another temporary index and checks its files out. `snapshotWorktree`
(`src/runs/index.ts`) already does the first half for run starts.

## Advantages

- **The real index, HEAD and git status stay as they are.** A snapshot changes none of them (checks 1, 2, 4), nor does a
  restore (checks 11, 12). Stage code that reads git sees the same state as without snapshots.
- **No stage commit changes.** Red tests and Test repair commit with no file list (`src/pipeline/stages.ts`, the
  `[red-tests]` and `[test-repair]` commits), so they take everything staged (check 15). With step files staged in the
  real index, files from other steps would land in those commits. The private index never stages anything there.
- **No hash changes.** `worktreeFingerprint` (`src/pipeline/tests-reuse.ts:39`) hashes `git diff HEAD` plus the
  untracked file list; staging a new file changes those inputs with no file changed (check 14). `sourceHash`
  (`src/pipeline/git.ts:91`) hashes `git diff` plus `git status`, which staging also changes. Both stay untouched.
- **Branch sync keeps working as it is.** It rewrites the real index (`stash push -u`, `reset --hard`, `stash apply`
  without `--index`, `reset`: `src/pipeline/branch-sync.ts:133-226`). A step copy in the real index would not survive
  it; one under a ref does.
- **Any number of steps.** One index holds one state; each step's commit is its own object, so any earlier step can be
  restored.
- **The right files, nothing else.** A snapshot holds tracked and new files, not ignored ones (`node_modules/`) and not
  the run's logs (check 3): every run writes `logs/.gitignore` with `*` when it starts (`src/pipeline/run.ts:246`).
- **A full restore.** Edited files come back, deleted files come back, files the killed agent added are removed (checks
  6-8), while ignored files and logs are left alone (checks 9, 10). A snapshot taken after a restore has the step's tree
  again (check 13).
- **A killed agent's work is not lost.** Its files go under `refs/sdlc-killed/<slug>/<step>` before the restore (check
  5), so they can be read or put back by hand.
- **Safe from gc.** A snapshot under a ref survives `git gc --prune=now`; one without a ref is pruned (checks 17, 18).
- **The user's own staging is kept.** A file the user staged stays staged through snapshot and restore (checks 4, 12).

## Challenges

- **Time per step.** A fresh index from `read-tree HEAD` has no file stat data, so `git add -A` reads every file. On this
  repo (748 tracked files) that took 0.34 s; starting from a copy of the real index file took 0.12 s and gave the same
  tree. Measured once on one machine; a much larger repo takes longer. Plan: start from a copy of the real index.
- **Objects and refs grow.** Each step writes the blobs of changed files and a tree. Handled in `src/pipeline/copies.ts`:
  a stage keeps its last 3 copies, an item's copies go once it is merged or discarded, and `delete-copies` deletes them
  on demand. The data itself stays until `git gc` prunes it (README, Troubleshooting).
- **Restore removes new files.** A file created during a stop that is not in the step's snapshot is removed. It is kept
  under `refs/sdlc-killed/` first, and the run's output must say so.
- **A restore can be cut off.** A kill in the middle of a restore leaves some files restored. Running the same restore
  again finishes it, since it reads the same commit.
- **Nested repositories.** A git repository inside the worktree is stored as a link to its commit (git warns "adding
  embedded git repository"), not its files, so its uncommitted edits are not kept.
- **A second way to stage.** The temporary index must never be the real one: a wrong `GIT_INDEX_FILE` would overwrite
  the real index. The snapshot code reads the path from `git rev-parse --git-path` and deletes the file after use, as
  `snapshotWorktree` does.

## The other option: the real index

Possible, but it needs four changes to code that works today: a file list on the Red tests and Test repair commits,
`worktreeFingerprint` and `sourceHash` hashing a staged tree instead of `git diff`, and a re-stage after every branch
sync. It would also hold only the last step, and an agent running `git add` would mix its unfinished work into it. The
private index adds code instead of changing any.
