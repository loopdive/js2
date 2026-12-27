---
id: 9895
title: "A program inside a function, or in sloppy code, loses the method shortcuts of top-level strict code"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: performance
area: codegen
goal: performance
related: [7772, 8857, 9794, 9173, 9912]
loc-budget-allow:
  # 2026-12-27: +3, a known call says so to the shared lowering of closure calls.
  - src/ir/from-ast.ts
---

# #9895: method shortcuts inside a function and in sloppy code

A bundler puts a program into a function (`(() => { … })()`) and drops `"use strict"`. Acorn's self-parse then took
110 ms instead of 22 to 24 (V8, one parse of its own text, 2026-12-27, head `19559ff71`). Four causes:

| Cause | Where |
|---|---|
| The two-step `this` of sloppy code was made one step only in modules whose records get site caches | `sloppy-receiver-prologue.ts` |
| Passing a receiver's fields to the methods it calls knew only the strict prologue | `receiver-arguments.ts` |
| One export, or one reader of the argument count without an adapter, kept the whole call context in globals | `invocation-context-plan.ts` |
| The methods of a prototype were looked for only at the top of the file | `prototype-method-targets.ts` |

## Implementation Plan

- `foldSloppyReceivers` also folds the prologue without an argument, and works in a module with receiver layouts if one
  prototype has `MIN_PROTOTYPE_SIZE` methods or more that calls name: only the instances of such a prototype get a
  layout. Without the limit Box2D was 19 % and Earley-Boyer 52 % slower.
- `receiverView` takes both prologues. A sloppy method can have another receiver than its caller passed, so its entry
  takes the bound one, and strict code, whose `this` may be no object, does not enter it (`mayEnter`).
- `planInvocationContext`: a function without an adapter leaves the reset of the argument count to its callers. The rule
  for exports goes away: no write of a passed field is left, so an export reads the start values. Before, an export that
  ran after a trap could see the `this` of the call that trapped.
- A `closure.call` of a closure made in the same body becomes a direct call, and a known call publishes no argument
  count. Both let the plan above see who reads the context.
- The search for prototype methods looks in the statements of the file and of each function. Two functions of one name
  are two owners: minified bundles have dozens of `t`. An alias (`var pp = Parser.prototype`) holds in its function and the ones inside.

Acceptance: wrapped sloppy Acorn takes about half the time, with the same tree; Octane keeps its code; no new branch for
"bundled" programs anywhere.

## Result

Parse of Acorn's own text in V8, median of the later rounds, 2026-12-27:

| Program | Before | After |
|---|--:|--:|
| wrapped and sloppy, with a walk of the tree | 110 ms | 54 ms |
| wrapped, module | 57 to 66 ms | 48 ms |
| top level, module, with the walk | 47 ms | 23 ms |
| top level, module | 22 to 24 ms | 22 to 24 ms |

`node benchmarks/speed-guard/run.mjs --base HEAD`: the same code for Acorn (both backends) and five Octane programs,
crypto 5.15 and 5.29 ms. Box2D, which is wrapped and sloppy, 121.3 and 121.2 ms.

Test: `tests/issue-9895-wrapped-programs.test.ts`. What is left of the difference is that a wrapped program's variables
are captured ones; #9912 opens the function.

A review with fresh context compared 63 programs with Node. It found that the scan for scope guards must not look inside
functions, since it compares masks by name; that part was taken out. It also found the owners of one name.
