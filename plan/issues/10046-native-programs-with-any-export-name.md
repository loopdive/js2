---
id: 10046
title: "Native programs of the test262 run may export any name"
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
related: [9357, 9904]
---

# Native programs of the test262 run may export any name

Found 2026-12-27 on main f723a4f381: of 131 test262 files that pass on WasmGC and linear memory, three have no native
program. They export a function as `☿`, and `runObserved` makes an entry `@js2_☿` for each exported function, which
LLVM's text does not allow without quotes:

- `test262/test/language/module-code/export-expname-from-binding-string.js`
- `test262/test/language/module-code/export-expname-from-star.js`
- `test262/test/language/module-code/export-expname-from-string.js`

## Implementation Plan

- The C `main` calls six exports. `src/native/observed-program-c.ts` gets one table of the five that a module may lack,
  with their C types. The C declarations and the choice of entries come from it. `__module_init` stays required: without
  it the build fails as before.
- `runObserved` asks for entries of those exports only, so another name of the program never reaches LLVM's text.
- `js2 --native` is not affected: it has the one entry `_start`.

Acceptance:

- The three files pass as native programs, and the other 128 still do.
- A test (`tests/issue-9904-native-beside-linear.test.ts`) runs a module that exports a function under a name with a sign beyond ASCII, a space and a quote.
- The declarations in C and the entries come from one table.

## Result (2026-12-27)

All 131 files pass on WasmGC, on linear memory and as native programs (container, clang 18, eval engine `interpreter`).
