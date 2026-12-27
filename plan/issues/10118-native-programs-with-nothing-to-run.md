---
id: 10118
title: "Native programs of the test262 run may have nothing to run"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: easy
task_type: bug
area: ir
goal: test262-conformance
sprint: current
parent: 9904
related: [9904, 10046]
---

# Native programs of the test262 run may have nothing to run

CI's first full native run (52102768293, main 8fb0c814cf, 2026-12-27) passes 48,166 of the 48,168 tests of the
editions. The two others are the two modes of `test262/test/language/comments/hashbang/not-empty.js`: the file has only
comments and the harness is not added to it. Its module exports no `__module_init`, which the C `main` named without
asking, so the program did not link.

## Implementation Plan

- `src/native/observed-program-c.ts`: `__module_init` becomes a row of the table of exports that `main` calls if the
  module has them. This removes its own declaration and the special case in `calledByMain`; `step` already skips a
  function that is missing.

Acceptance:

- The file passes as a native program, as on WasmGC and linear memory.
- `tests/issue-9904-native-beside-linear.test.ts` runs a program that is only a comment.

## Result

Both hold. No emitted WebAssembly changes: only the C text of the test262 run does.
