---
id: 8953
title: "IR: a parameter of a fixed-width number type costs nothing, and the stores its first version missed"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
language_feature: type-annotations
es_edition: multi
goal: performance
related: [8930, 8891]
assignee: "ttraenkler/claude-number-types"
origin: "Follow-up of #8930: the benchmark after the port, and a second review"
---

# #8953 — `rotr(x: u32, n: u32)` was nine times slower than with `number`

## Problem

#8930 converts a parameter by a write at the start of the function: `x = x >>> 0`. A written parameter takes the fast form
from a hot function, so the types made a SHA-256 program slower (6.9 against 0.8 ms, 2026-12-24, standalone, best of 40
on a cloud VM). A value of unknown type, such as an element read from a typed array, was refused as an argument.

A second review with fresh context also found stores that were not converted: through a union of classes, in a default
inside a pattern, and an accessor behind a constant key that ran twice. A default that reads a parameter of an outer
function was refused without need.

## Implementation Plan

All in `src/checker/fixed-width-types.ts`, with one more kind of edit (a name) in `source-edits.ts`:

- The parameter gets another name, and the body starts with `var x = x_given >>> 0`. No parameter is written.
- A call of a module's function converts its arguments as well, so a value of any type may pass.
- A function that is used as a value or called with a spread loses its annotations, which the IR refuses there.
- A property of a union is converted where its members agree and refused where they differ. A fixed-width property of an
  interface or an object type is refused, because stores through it are not seen.
- One rule for the key of a compound store: a literal that names no accessor, or a number.

Acceptance: typed SHA-256 as fast as with `number`, exported helpers too; each finding of the review has a test.

## Result

Best of 60 runs on a noisy cloud VM, 2026-12-24, wasm-opt O3, the same program in each row (published AssemblyScript
sources with their types kept):

| program | V8, no types | AssemblyScript | js2 without types | js2 with types, linear | js2 with types, standalone |
| --- | --- | --- | --- | --- | --- |
| SHA-256 tree | 1.07 ms | 0.65 ms, 2,898 B | 19.4 ms, 65,360 B | 0.67 ms, 5,674 B | 0.72 ms, 2,267 B |
| B-tree | 2.70 ms | 2.75 ms, 3,578 B | 34.2 ms, 86,576 B | 8.50 ms, 9,327 B | 8.04 ms, 4,777 B |

The column without types is the standalone build. A program that mixes a typed module with ordinary JavaScript (Map,
closures, strings, JSON), each calling the other, answers what Node does on both backends.

Still open: parameters travel as doubles, which is what is left on the B-tree.

From the review, not changed: overloads and a `this` parameter, which the IR refuses with plain `number` too.
