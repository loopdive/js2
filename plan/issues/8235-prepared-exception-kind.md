---
id: 8235
title: "Read thrown object kinds from standalone Prepared modules"
status: done
completed: 2026-12-21
created: 2026-12-21
updated: 2026-12-21
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7354, 7453, 7459]
loc-budget-allow:
  # Forward the existing harness option into the standalone WasmGC backend snapshot.
  - src/compiler.ts
assignee: "ttraenkler/codex"
---

# Read the kind of an uncaught Prepared exception

The runtime-negative oracle needs evidence from the thrown value. Publishing the tag alone still left all 20 targeted ES5 and ES2015 payloads opaque.

Implement the inspection part of #7354 X2 under the existing exceptionKindExport opt-in. The module reads name and constructor.name with the actual receiver and reports only strings. A separate UTF-16 buffer avoids changing stdout. The tag and both functions belong to the same module. Reserve before freeze, account for the helper functions and global in the native census, and verify export indices. Programs without the required realm and literals remain unreadable. Keep the verdict rules unchanged.

## Evidence

- Base 375e81ce7da04 and Test262 b363f29d3c43. All 40 runtime negatives on the standalone IR lane went from 0 to 24 passes, including 16 ES5 and four ES2015 gains. Fifteen compile errors and one missing throw remain.
- The focused suites for #8235 and #7453 passed 20 tests. Controls cover wrong message text, a thrown constructor, a string, a throwing getter, real instances, and byte equality with the option omitted versus disabled.
- All 26 trap and negative verdict controls passed. No change to the expected error types, harness sources or scoring.
