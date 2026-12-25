---
id: 9283
title: "Delete the raw test logs of September and October 2026 from plan/log"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: chore
area: repo
language_feature: none
goal: maintainability
related: [9284, 9285, 9286]
origin: "Project lead, 2026-12-25: cleanup steps chosen on a decision card"
---

# #9283: Raw test logs leave plan/log

`plan/log` was 67 of the 153 MB of a compressed fresh download (main 41d010ca3). Most of it is raw test output of the
Linear and IR work of September and October 2026.

## Implementation Plan

1. Delete the raw files of the 23 folders of those two months that hold any. Keep every `.md`.
2. Keep what is still used or proposed: `6893-linear-cabi-20261007/baseline-probes.json` (a test names it) and the patches
   of the open proposals (#6920, #6931) and reviews.
3. `plan/log/README.md` names the last commit with the raw files and says that raw evidence is not committed.
4. Links from remaining documents to deleted files point to that commit.

## Acceptance

- No code, test, script or workflow names a deleted file.
- No Markdown link points to a deleted file.

## Result

1,385 files and 103 MB deleted.
