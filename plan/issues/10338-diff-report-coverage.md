---
id: 10338
title: "Reject incomplete differential reports before comparison or baseline refresh"
status: in-review
sprint: current
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ci
goal: ci-hardening
parent: 10339
related: [1203, 1941, 2143, 5344]
assignee: "ttraenkler/codex"
---

# Reject incomplete differential reports before comparison or baseline refresh

## Problem

The two differential gates at d06378f37a accepted a report with 119 of 120 files and even an empty report. Both accepted an intact 120/120 control and rejected a real 119/120 mismatch. The ordinary gate silently skipped missing rows, the optimizer iterated only over optimized rows and `--update` trusted the incoming report before writing the baseline. This was reproduced using modified inputs. The real [queue run](https://github.com/loopdive/js2/actions/runs/52256173419/job/161598676578) measured all 120 files twice.

## Implementation Plan

- Give `scripts/diff-test.ts` and both gates one dependency-free definition of the current corpus. Compare every fresh report with that set so a newly added program must appear and a removed program may leave the baseline.
- Share validation of unique paths, known outcomes and totals between `scripts/diff-test-gate.ts` and `scripts/diff-test-optimize-gate.ts`. Validate baseline shape without requiring it to know future additions. Validate before writing even on a forced refresh.
- Treat a new malformed binary as an optimizer regression even after an ordinary mismatch. Keep the existing stale-baseline warning for genuine outcome differences.
- Exercise the real CLIs in a temporary fixture. Check success, genuine differences, matched omissions on both lanes, stale, malformed, duplicated or absent evidence, and that rejected promotion leaves the previous file unchanged. Check the real corpus against the checked-in reference without writing it.

## Result

Both gates and the refresh now read the same validated report. The runner and the gates share corpus discovery. The new reader uses only Node built-ins so the refresh job still works without installing dependencies.

All four CLI test groups passed with Node 25.9.0. Incomplete evidence exits 2, a genuine regression exits 1 and a complete control exits 0. Both updated gates also passed the two unmodified 120/120 artifacts from the [ea111ca3 queue run](https://github.com/loopdive/js2/actions/runs/52258446702). The checked-in baseline was unchanged.
