---
id: 8050
title: "Prepared: `export function` in a non-entry source is internal linkage, not a host boundary"
status: ready
created: 2026-12-16
updated: 2026-12-16
priority: high
horizon: s
feasibility: easy
reasoning_effort: high
task_type: bug
area: compiler
sprint: current
goal: ir-full-coverage
parent: 8046
related: [7829, 7833]
---

# Only the entry's exports leave the program

## Problem (measured)

The presentation's declaration capture (`src/compiler/ir-program-presentation.ts`) refuses every `export function`
without a primitive signature in **any** source:
`non-numeric-boundary: complete synchronous numeric or Boolean function declarations are required`.

Only the entry's exports become Wasm exports. In another source, `export` only lets a sibling module import the
function, so the refusal blocks ordinary multi-module programs. #7833 fixed the entry's case only:
`exportsAsValue` requires `declaration.getSourceFile() === program.entrySource`.

Measured 2026-12-16 on main `90928f3`:

- The playground benchmark `website/playground/examples/benchmarks/dom.ts`, with `helpers.ts`, refuses with three
  such gaps in `helpers.ts` (`el`, `addBenchCard`, …) on target `gc` and on `standalone`.
- A JS driver module that writes `export function run(...)` behind a typed TS entry is refused. The same function
  exported through an `export { run }` list compiles, because the list path has no such gate. So the gate is
  inconsistent, not a semantic limit.

## Implementation Plan

Module: `src/compiler/ir-program-presentation.ts`, the function branch of the declaration capture.

- Ask `exportsAsValue` only for an export of the entry. Another source's `export function` follows the rule of an
  unexported declaration (`ordinary`: synchronous, not a generator, slot `none`).
- The primitive branch is unchanged: a non-entry numeric export keeps its declaration row and `exported` flag, as
  today.

The change, as tried locally on 2026-12-16:

```ts
// (#8050) Only the entry's exports leave the program; another source's export is internal linkage, so its
// declaration follows the unexported rule.
const entryExport = exported && source === input.entrySource;
if (!presented && (entryExport ? exportsAsValue(input.checker, node, input) : ordinary))
```

With it, `dom.ts` gets past the gate (and stops at #8053). A JS driver with `export function` compiles like the
export-list form.

Acceptance:

- A test with a two-module program: a JS or TS helper module that does `export function f(x) { return x; }`
  (non-primitive), imported and called by a typed entry. It compiles on standalone and runs.
- The entry's own `export function` behaves as before (#7829, #7833 tests pass).
- gc sample byte-diff IDENTICAL; `check:prepared-bytes` unchanged except where a previously refused program now
  compiles.
- No test262 IR-path regression.
