---
id: 8900
title: "Prepared IR path: the arguments object of async functions and generators, and of arrows"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: medium
horizon: s
complexity: M
feasibility: medium
reasoning_effort: low
task_type: implementation
area: ir
language_feature: async-functions
es_edition: multi
goal: ir-full-coverage
related: [8151, 8330, 8421, 8464, 8491]
depends_on: [8421]
assignee: "ttraenkler/claude-async"
origin: "Project lead, 2026-12-24: move what the old direct codegen can do and the Prepared path cannot onto the IR"
---

# #8900 — The arguments object of async functions and generators

## Problem

The lane started from 97 test262 files that pass on the ordinary pipeline and failed on the Prepared path in the CI run at
cbb0964c. Most named one cause: a parameter binding of an async function that can throw. #8421 and #8330 have since
landed. Measured on main 93444e9a1 (2026-12-24, IR path, standalone): 85 of the 97 pass, 6 ran out of time on a loaded
machine, 6 fail:

| Files | Cause |
|---|---|
| 2 | the arguments object of an async function (`let a = arguments`), one of them named in an async arrow |
| 2 | an async function declared in a block of a script is refused as an Annex B function |
| 1 | `export default async function*` without a primitive signature |
| 1 | `super` in a parameter of a class method (another lane) |

The first is a gap of the language, not of two files: `arguments` as a value (`arguments[i]`, `yield* arguments`,
`f(arguments)`) in **any** async function or generator, and in **any** arrow, ended in a refusal or the run-time abort.

## Implementation Plan

The entry of a function already builds its arguments object (`entryArgumentsObject`, #8151). A function that suspends
binds its entry the same way before its frame starts, so its object needs no second path: it is one more entry value the
frame carries.

| Step | Where |
|---|---|
| the rule that kept async functions and generators from building the object goes | `mappedArgumentNames`, `analysis/ast-scope.ts` |
| the frame carries a mapped formal's cell, so `arguments[0]` and `x` stay one binding across a suspension | `startGeneratorBody`, `async/generator-closures.ts` |
| a frame's indexed writes, deletions and computed reads use the object, for every such function as for a generator method | `argumentsUsePlan` |
| an arrow captures the object as any other local; `arguments.length` in an arrow makes the entry build it | `needsArgumentsObject`, `collectFreeBindings` (the owner decides, since no declaration binds the name) |
| a top-level async function or generator has a home for `callee` | `buildsArgumentsWithHome`, `functions/function-declaration-values.ts` |
| an async function or generator in a block has no `var` (§B.3.2 is for plain functions); its refusal goes | `writesVar`, `shared/annexb-block-functions.ts` |
| an exported async function without a typed contract is its value, as a generator's export | `exportsAsValue` |

**Old code looked at.** `src/codegen/generator-param-writeback.ts` keeps a parameter and `arguments[i]` one across a
suspension by copying both back to the frame at each `yield`, and `codegen/closures/arrow-phases.ts` re-binds the outer
arguments vector in an arrow. Nothing is copied: the Prepared path shares a cell, so there is nothing to write back. The
cases of #6651 A12 are test rows.

**Code quality.** No second way to build or read an arguments object. `ArgumentsFrame.object` goes (the scope holds the
object), and so do the refusal of a generator's arguments object, the refusal of block functions and a duplicate of the
"plain function" test in `early-errors/duplicates.ts`.

**Acceptance.** `tests/issue-8900-arguments-of-suspending-functions.test.ts` prints as node does; no guard file is lost; a
program without these forms keeps its bytes.

## Result

Measured 2026-12-24 with the test262 runner on the IR path, standalone, on frozen copies of main 93444e9a1 and of this
change; files that timed out on the loaded machine were run again on both.

| Files | Main | This change | Lost |
|---|---|---|---|
| the lane's gap (97) | 91 | 94 | 0 |
| the lane's guard (120) | 120 | 120 | 0 |
| 306 more with `arguments` next to async functions, generators or arrows, or with block functions (all outside `for-await-of` and `dstr`, one in 15 there) | 215 | 228 | 0 |

All 805 programs of `scripts/prepared-byte-identity.mts` keep their bytes.

**What is left of the gap.** Two `unscopables-with` files get past the block function and stop at `globalThis` read in
the script's own code with `with`. One needs `super` in a class method's parameter.

**Limits, all refused by name or as the run-time abort.** A class's async or generator method (#8885
passes the object on in the other class members, and an arrow in one of those captures it now), a binding that is written and that an arrow names, `arguments` beside a direct `eval`, a body that declares
`arguments` beside a default that reads it, `yield*` of an arguments object in an **async** generator (its
iterator method is not among the built-ins that call reaches), and a read, outside its block but inside the same sloppy
function, of a block's async function or generator.

**Fresh-context review of c77c03dc78:** no wrong answer, and nothing main compiles is refused. Fixed, with a test each: a
function of a script's block that reads `arguments.length` or one index, and `var arguments` in an async function or a
generator. The checks for "neither async nor a generator" are the shared `isFunctionConstructor` now.

## Tests

- `tests/issue-8900-arguments-of-suspending-functions.test.ts` (node's answers, with the microtask of each settlement).
- `tests/issue-7833-prepared-export-function-carrier.test.ts`: exported async functions and async generators as values. The
  row on generators had failed on main since #8125, because it pinned abort bodies that no longer exist.
- Rows of #7562, #7717, #7874, #8123 and #8125 pinned these refusals. They ask for node's answer now, or pin a form that is
  still refused.
