---
id: 10332
title: "Explain partial Node.js support and show results in an HTML report"
status: done
assignee: ttraenkler/codex-node-compatibility-report
created: 2026-12-28
updated: 2026-12-28
completed: 2026-12-28
priority: medium
horizon: s
feasibility: high
task_type: docs
area: website
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10302, 10294]
---

# Node.js compatibility report

## Implementation Plan

Explain the limits of the port on the homepage. Link to a static HTML
report with the same short notice as the homepage, as requested in
#10351. Replace the CSV with tables of all 52 files,
each linked to its source at the revision used for the test run.

The Linux figure counts the 15 applicable path tests. Keep all 16 source
links and show the Windows-only skip separately. The runner must see a
clean finish and Node's explicit platform skip before excluding a file
from either rate. A Win32 API also runs on Linux, so a filename alone
cannot determine eligibility.

## Verification

`tests/issue-10302-node-compatibility.test.ts` checks the report link,
both totals against the rows and the Windows-only skip. Verify that the
report works at desktop and phone widths and each row matches the
original run.
