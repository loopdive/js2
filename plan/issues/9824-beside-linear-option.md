---
id: 9824
title: "One call compiles a program for WasmGC and for linear memory"
status: done
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: medium
horizon: s
feasibility: easy
task_type: feature
area: cli
goal: test262-conformance
sprint: current
related: [9668, 9821]
# 2026-12-26: the public option and result field are declared with all others in index.ts; the direct path refuses it in
# the one place that checks its options (compiler.ts, one line).
loc-budget-allow:
  - src/index.ts
  - src/compiler.ts
---

# The dual target mode outside CI

The full test262 run compiles each program once and lowers it for both targets (#9668). The project lead asked for that as
a mode of the compiler (2026-12-26): the default on CI, where it already is, and available elsewhere, but not by default.

## Implementation Plan

- `CompileOptions.besideLinear` and `CompileResult.linear`; on the command line `--beside-linear`, which writes
  `<name>.linear.wasm` and `<name>.linear.imports.js`.
- `src/ir-option/compile.ts` passes the option on to the Prepared compile, takes `linearResult` from it, and presents both
  results with the same function. Where nothing can be shared it compiles again with target `linear`, so the answer is
  always the one of two compiles.
- A program that exports functions to JavaScript is not shared: its bridge carries texts through memory on the one
  target and in packs on the other, so the sources differ.
- `Test262CompileOptions` inherits the option instead of declaring its own.

Acceptance: `result` and `result.linear` equal two separate compiles; another target and the direct path are refused by
name.

## Result (2026-12-26, 4-core cloud container, Node 22.24, not optimized, compiler from source)

| Program | WasmGC | Linear memory | Both in one call |
| --- | ---: | ---: | ---: |
| Script with a Map, prints a text | 0.8 to 1.0 s | 0.9 to 1.0 s | 1.1 s |
| The same with an exported function | 12.8 to 13.7 s | 13.5 to 14.1 s | 25.6 to 27.3 s |

## Limits

- Programs with exported functions gain no time. One bridge for both targets would change that.
- Only with target `standalone`. A WASI command for both targets is not offered.
