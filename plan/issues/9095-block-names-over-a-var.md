---
id: 9095
title: "A block's const with the name of its function's var no longer refuses the function"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
feasibility: easy
reasoning_effort: low
task_type: feature
area: ir
language_feature: scoping
goal: npm-library-support
related: [7354, 8952]
---

# #9095 — `var n` and, in a block, `const n`

## Problem

`(e) => { var n; if (e) { n = 1; } else { const n = 2; e = n; } }` refuses the program: "redeclaration of 'n'"
(measured with styled-components, whose minified code is full of it, on main `5283190f1`). `isRepeatedVarBinding`
counts each declaration of the name in the function. It was written before a block hid outer names (#8952).

## Implementation Plan

- `src/ir/functions/function-local-var.ts`: for a `var` among the body's own statements the count leaves out other
  bindings that hide it in their scope: next to a catch's plain parameter, as before, also a nested `let`, `const` and
  class. The parameter `separateCatch` becomes `overlappingOnly`, since it no longer speaks of catches alone.
- Nothing else: the block's scope drops the outer name (`hideShadowed`), and a declaration in a scope that does not
  (a `switch`) still finds the name there and refuses (`refuseRedeclaration`).

Quality: one flag with one meaning; no new scan.

Acceptance: `tests/issue-9095-block-names-over-a-var.test.ts` agrees with Node.

## Result

As planned. Not taken: the same names in a `switch`, which refuse as before.
