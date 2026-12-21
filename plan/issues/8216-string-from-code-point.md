---
id: 8216
title: "Implement String.fromCodePoint in the Prepared realm"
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
related: [7350, 7557, 7931, 8215]
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
assignee: "ttraenkler/codex"
---

# String.fromCodePoint in the standalone realm

All eleven ES2015 cases fail on the String.raw parent 76fb291b30a9b.

## Implementation Plan

- Register the static in the variadic dispatch introduced by #8215. Keep
  conversion and UTF-16 encoding in a single IR algorithm. Reuse the argument
  vector loop, ToNumber, realm RangeError and the string buffer operations.
- Preserve lone surrogate code units, encode supplementary values as a
  surrogate pair and stop before converting the next argument on a throw.
- The catalog allowance covers the shared static list, name, method id and appended selector.
  Keep selector numbering stable and the shared dispatch independent of
  individual algorithms.

## Validation

Compare boundaries, mixed calls and conversion order with Node. The matched
58-file replay gains eleven verified passes without losses. All 11 ES2015
fromCodePoint cases pass. Four focused suites pass 46 tests.
