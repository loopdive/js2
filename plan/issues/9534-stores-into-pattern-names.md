---
id: 9534
title: "`let [a, b] = [1, 2]; [a, b] = [b, a]` in a function throws"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir
language_feature: destructuring
goal: ir-full-coverage
related: [7687, 8049, 9267]
---

# #9534: what is stored into a name that a pattern declares

## Problem

A local that is later stored a value of another type, or one of unknown type, is held as the dynamic value (#7687).
That question was asked for a plain name only. A name in a pattern got the type of its first value, and a store of
another one was refused when it was reached (main 552b9ba5a3, 2026-12-25):

- `let [a, b] = [1, 2]; [a, b] = [b, a]`: assignment to "a" (f64) got dynamic
- `let { x } = { x: "s" }; x = 1`: mutable binding 'x' (string) has no slot representation

Node's own library does the first (`internal/util/comparisons`).

## Implementation Plan

- `source-dynamic-locals.ts`: a local is a declaration or a name in the pattern of one (`LocalDeclaration`). One
  question answers both; `createdWith` says what a name in a pattern starts as, from the plan that lowers it
  (`literalLeafSource`).
- `source-dynamic-provenance.ts`: a read of such a name rests on what it holds. Until now it counted as the dynamic
  value, which would widen the names of number loops.
- `isHoistedVar` and `isEntryLexical` take a name in a pattern too.
- `localLeafBinder` in `from-ast.ts` asks the question plain names ask, `widensLocalToDynamic`.
- `literalLeafSource` keeps the sources of a declaration's names. It planned the whole pattern again for each name.

Acceptance: such programs print what Node prints; a loop over numbers from a pattern emits as many bytes as one over
plain names. Quality: no second question, no second hook.

## Result

`tests/issue-9534-stores-into-pattern-names.test.ts` runs 17 forms and compares the two number loops. In 280 random
functions with patterns (`let`, `var`, defaults, nesting, closures) 277 answer as in Node. The other three stop by name at
arithmetic with `null` or `undefined` (`d = null + d`), which plain names do too. On main 40 of the first 60 stop.

Four number loops, best of 4 runs, WasmGC in Node 22, main and this change: 663 and 628 ms, 259 and 258 ms, 317 and
314 ms; the fourth throws on main. Their size changes by at most 5 bytes.

Not covered: a store by a pattern counts as one of an unknown type, so `[a, b] = [b, a + b]` in a loop holds dynamic
values and is slower than a typed one would be.
