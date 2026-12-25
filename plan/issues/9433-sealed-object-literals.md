---
id: 9433
title: "Objects of plain literals are structs where the program only names their properties"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
complexity: M
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [8944, 8948, 9115, 9128, 9151]
assignee: "ttraenkler/claude-octane"
loc-budget-allow:
  - src/ir/from-ast.ts
---

# Object literals as structs

## Problem

Octane's splay makes 5,040 objects per run from two literals, `{ left, right }` and `{ array, string }`. Each is an ordinary object with
a table of eight places and a record of 56 bytes for each property: 248 bytes for `{ left, right }`, in four objects of the collector.
The facts of the program (#8944) already say of a constructor's instances which fields they have, and #8948 makes structs of them.
Nothing does so for a literal.

### Measured

Octane's splay at `51b6bceb2f`, wasm-opt O4, node 22.24. 58 % of the time is garbage collection, 10 % the insertion of properties. The
module's text was changed by hand; wall time per run, mean of 4 processes with 60 windows of 5 runs, shared box:

| Payload | ms |
| --- | --: |
| as compiled | 5.75 |
| compact record (#7983), 112 bytes | 3.16 |
| struct with the long object header and two fields, 64 bytes | 2.58 |
| the same, and the array as ten int32 without a header | 1.91 |
| V8 | 0.88 |

## Implementation Plan

1. `sealed-layouts.ts` gives the object of a literal a layout by the rules for instances, where the literal names each property once and
   gives it a value: no computed key, index, accessor, method, spread or `__proto__`.
2. `sealed-constructors.ts`, `sealed-facts.ts`: such a literal is a maker beside the constructors. Everything that finds a slot, a common
   class or a kept value through a maker serves both. A literal is refused where one of its uses is general (`general-uses.ts`), where
   its text makes several objects of the analysis, or where `Object.prototype` has an accessor.
3. `sealed-instances.ts`: `allocateSealedInstance` takes the contents that the object starts with. The prototype slot holds
   `Object.prototype`, which the global of the maker keeps.

- **Correct because** the analysis followed literals like instances before; only their storage changes. Values are evaluated in the order of
  the text, before the object is made, which nothing can see.
- **Scope:** programs with a constructor of their own that `new` runs. Others are not analysed today, and that costs as much as checking types.
- **Quality criterion:** one path for reads, writes, families, homes and allocation; no second lowering for literals.
- Issue 9128 (literals as structs in the linear lane) is another backend path and shares no file.

## Result (2026-12-25)

Measured below in the second commit.
