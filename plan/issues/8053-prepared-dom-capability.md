---
id: 8053
title: "Prepared path: the explicit DOM capability (port #4576)"
status: ready
created: 2026-12-16
updated: 2026-12-16
priority: medium
horizon: l
feasibility: hard
reasoning_effort: max
task_type: feature
area: compiler, ir, capabilities, dom
sprint: current
goal: ir-full-coverage
parent: 8046
depends_on: [8050]
related: [4576, 1254, 3904, 6708]
---

# The DOM benchmarks on the Prepared path

## Problem (measured)

The DOM capability of #4576 (`src/ir/dom-capability.ts`, `src/runtime/dom-capability-adapter.ts`) lives in the
ordinary pipeline's IR selection. The Prepared whole-program path has none. Measured 2026-12-16 on main `90928f3`:

- The playground `dom.ts` + `helpers.ts` (with #8050 applied) refuses on target `gc` and `standalone` with
  `ir/from-ast: unsupported type in Phase 1 (el)`. `el` returns an `HTMLElement`.
- The `benchmarks/suites/dom.ts` benchmarks refuse with
  `module binding document has no exact typed storage: unsupported`.

#8046 pauses the DOM series (`dom/*` in `benchmarks/run.ts`, the DOM playground and size entries) until this lands.
They then continue on the Prepared path with the DOM capability as explicit host imports (project-lead decision,
2026-12-16).

## Scope

- The DOM is a platform capability, not a semantic import (#6708): the module receives explicit DOM imports, as
  #4576 defined them. That holds for the `IR_STANDALONE_DOM_BUILTINS_IMPORTS` and the Calendar interaction set,
  extended by what the benchmarks use (`removeChild`, attribute reads and writes, …).
- The capability is built as backend-independent code that both pipelines ask (CLAUDE.md, "IR migration"). It is
  not a copy of the ordinary pipeline's selection arms.

## Implementation Plan

To be written by the owning lane before code. It must state:

- how a DOM type (`Document`, `HTMLElement`, `CSSStyleDeclaration`, …) is typed on the Prepared path: a certified
  host reference, not the dynamic carrier;
- how `document` and other DOM globals become values: built-in globals as values, which CLAUDE.md lists among the
  big mechanisms;
- how the physical plan declares the DOM imports and the adapter manifest presents them;
- the measured set of DOM operations the benchmarks and the playground use.

Acceptance:

- `dom.ts`, `style.ts` and the Calendar example compile on the Prepared path with only DOM capability imports.
- `benchmarks/suites/dom.ts` returns the JS reference values.
- The ordinary pipeline's #4576 tests keep passing.
