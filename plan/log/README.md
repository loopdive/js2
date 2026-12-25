# plan/log

Written summaries of past work: handoffs, measurements, decisions.

**Raw evidence does not belong here.** Test output, archives and intermediate reports stay out of the repository. Commit
the summary with its figures, and put raw files where they do not enlarge every checkout, such as a CI artifact.

## Raw evidence of September and October 2026

The raw files of 23 folders were deleted by #9283 (1,385 files, 103 MB). Git keeps them. The last commit that holds them
is `214fdac77a2dacc6b10a560318d4f34e073369af`:

```bash
git show 214fdac77a2d:plan/log/<folder>/<file>              # one file
git checkout 214fdac77a2d -- plan/log/<folder>              # a folder, for reading; do not commit it
```

Paths in the summaries that no longer exist are found the same way.
