---
id: 10302
title: "Show Node.js compatibility results on the homepage"
status: done
assignee: ttraenkler/codex-node-compatibility-site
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
related: [8549, 9227]
---

# Node.js compatibility on the homepage

## Implementation Plan

Link to a dated snapshot from the compatibility section and footer. Count
js2 unit tests and upstream Node.js test files separately. Keep the
Windows-only skip in the denominator and offer the per-file results.

## Verification

The 28 December run in PR #10084 passed 683 unit tests across 36 suites.
The standalone runner passed 15 of 16 Node.js v24.24.0 path files. It
classified the Windows-only skip as a failure. The CSV lists each suite
from Vitest and each upstream file from the JSONL results.

`tests/issue-10302-node-compatibility.test.ts` checks the numbers against
the download. Check the link, layout and download in Chrome at widths of
320, 390 and 1440 pixels.
