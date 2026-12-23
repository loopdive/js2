# #8781: the experiment's code

State of an experiment, not code to merge. What it showed is in `plan/issues/8781-second-realm-for-the-test262-host.md`.

| File | What it is |
|---|---|
| `experiment.patch` | The changes in existing files. Applies to 95e4fae392 merged with 4496f76807 (PR 8679). |
| `second-realm.ts.txt` | The new pass that copies the realm's kernel in a finished module. |
| `realm.mts.txt` | The script that compiled and ran the test262 files. Its path `T` names a worktree that is gone. |
