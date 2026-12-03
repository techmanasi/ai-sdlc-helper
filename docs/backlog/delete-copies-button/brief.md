# delete-copies-button

Type: feature
Priority: P2 (normal)
Source: User, 2026-12-03: "A UI button for deleting copies. - Add to future plan"

## Problem

A run keeps copies of its files in the project's git, held by refs (README, "Disk cleanup"). They go when the item is
discarded or its pull request is merged, and each stage keeps only its last 3 step copies. To delete them at any other
time you have to run `ai-sdlc-helper delete-copies <slug>|--all [--yes]` in a terminal; the web UI has no button for it.

## Expected behaviour

- A button that deletes one item's copies. Perhaps also one that deletes the copies of all items in the project
  (`--all`).
- The first click deletes nothing. It shows what would go, with the number of copies for each item, as the CLI does
  without `--yes`.
- Deleting needs an explicit confirmation that says it cannot be undone from the UI, and what is lost: the copies kept
  for resuming or restoring a step, the files a restore replaced, and the saved states behind the Undo of the last start.
- A running item is refused, as in the CLI. For all items, running ones are left alone and named.
- The confirmation or result says that disk space is not freed at once: only the refs are deleted, and the data stays in
  `.git` until `git gc` prunes it (by default only data unreferenced for two weeks, see README "Disk cleanup"). The
  button does not run `git gc`.
- A failed delete is shown in the UI and kept in `errors.log`.

## Notes

- The logic exists: `deleteCopiesCommand` and `dropCopies` in `src/runs/copies.ts`, over `src/pipeline/copies.ts`. The
  server needs a route that calls it; do not write a second implementation.
- If the shared confirm dialog of `ui-confirm-dialogs` exists by then, use it.

## Tests

- Without confirmation nothing is deleted and the counts are returned.
- With confirmation the item's refs are gone and other items' refs stay.
- A running item is refused; for all items it is skipped and named.
- A git failure is reported and logged.
- The button and confirmation logic is tested through a plain `web/ui/src` module (no DOM).

## UI change checklist

- Update `tools/UI-automation/sdlc-ui.js` (`SELECTORS` and functions) in the same PR.
- Put screenshots of the changed screens in the PR description.

## Docs

- README "Disk cleanup" and `docs/web-ui.md`: the button.
