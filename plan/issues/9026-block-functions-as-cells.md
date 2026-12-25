---
id: 9026
title: "Prepared path: block functions of a script in loops, and generators and async functions in blocks"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
sprint: current
goal: ir-full-coverage
parent: 7372
related: [7354, 8952, 8958]
---

# Block functions of a script are cells of their block

A script was refused for `for (let x of xs) { function f() { … } g(() => f()); }` ("is in a loop body") and for
`{ function* g() {} }` ("is a generator or async function").

## Measured

- Base: the daily run of all of test262 on the IR path, main `cbb0964c`, 2026-12-24: 23 files with one of the two
  refusals, 12 of them `built-ins/TypedArray/prototype/*/resizable-buffer.js`.
- There were two mechanisms for the block binding of a function. In function code it is a cell that the entry of the
  block makes (#7354 L0c). In a script it was a module global, one per declaration, reused at each entry of the block.
  This is wrong for a closure that outlives an iteration, so such programs were refused.
- Generators and async functions have no Annex B var binding (§B.3.2.2 names plain functions only). `writesVar` did not
  say so.

## Implementation Plan

1. `from-ast.ts`: `hoistBlockFunctions` binds the block functions of a script too. The hook
   `annexBBlockFunctionHomes` becomes `scriptBlockFunctionVar`, the var binding that evaluating the declaration writes;
   `isLexicalEvalBlockFunction` goes.
2. `annexb-block-function-values.ts` keeps the var bindings alone; `annexb-block-function-lowering.ts` keeps one
   evaluation for functions and scripts. The binding kind `block-function` of the startup plan goes, and its checks.
3. `shared/annexb-block-functions.ts`: `writesVar` knows generators, async functions, and a function of the name in an
   outer block. `annexBApplies` asks it, and its own copy of the rule goes.

Quality: one mechanism in place of two. Acceptance: no test262 file that passes stops passing.

## Result

- 19 of the 23 files pass. The other four read `globalThis` in a script, which is refused for another reason.
- 911 test262 files (Annex B global code and a sample of the rest, block scope, `switch`, `try`, `if`, and every file with a function
  in a top-level block): none that passed on the base fails.
- Tests: `tests/issue-9026-block-functions.test.ts`.

## Review

A review with fresh context ran 270 programs on both trees. Corrected: a top-level block was not taken for an outer
block, so `{ function* f() {} { function f() {} } }` made a var `f`; its test had the same fault; five early-error tests
of #7372 were cut by accident; comments of the old mechanism. Also corrected, wrong before: `for (var f of xs)` did not
count as a declaration of `f`.

For two plain functions, `{ function f() {} { function f() {} } }`, the inner one writes no var binding (§B.3.2.2: the
outer one would make `var f` an early error). V8 writes it.
