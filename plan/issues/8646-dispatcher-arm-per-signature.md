---
id: 8646
title: "One dispatcher arm per closure signature, whatever the closures capture"
status: done
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: s
feasibility: medium
task_type: refactor
area: ir
goal: ir-full-coverage
sprint: current
parent: 8374
related: [8374, 8635, 7354]
---

# One dispatcher arm per closure signature, whatever the closures capture

Second of the four preparations for the program image (issue 8635).

A call through a dynamic value goes to `__call_fn_method_N`, which has one arm per kind of closure. An arm tests two types: the
one the closure was allocated with, and the one of its function reference. For a closure with captures the first is its
capture struct, so two closures of one signature that capture different things need two arms. A library compiled on its own
cannot have an arm for a capture struct of a program it does not know, and would answer "Value is not callable".

## Implementation Plan

The type of the function reference decides an arm alone: there is one per signature, and the arm calls through the reference.

- `src/runtime/wasmgc/values/closure-method-body.ts`: `buildNativeClosureMethodMatch` tests only the function type.
  `allocationTypeIdx` and the parameter for the callee's local go away.
- `src/backend/wasmgc/resources/native-invocation.ts`: `entries` keeps one arm per function type. The other parts of its key
  followed from that type: the self type is always the closure root, and an `i32` result is always a Boolean.

No new module, no second mechanism.

### Which closures an arm now takes in addition

Every closure of its function type. That was already so where the closure that gave the arm captured nothing: such a closure
is allocated as the wrapper of its signature, and all wrappers have one structure.

- Built-in functions, a Promise's resolve and reject among them, have the argument vector as a parameter. `entries` refuses
  that for a source closure, so no arm takes them. They go through the built-in caller as before.
- A source closure without a fixed parameter list (TypeScript's `x?` or a `this` parameter) counts as not dispatchable. A
  program that calls through a dynamic value is refused if it has one. Where only accessors are called, such a closure can now
  meet an arm of its type instead of the abort, as it could before next to a closure without captures. Neither the review nor
  I found a program that compiles and gets there.

### Acceptance

- One arm per signature, whatever the closures capture.
- No verdict changes in a sample of test262, and modules do not grow.
- Fewer lines, no size grant.

## Result

2026-12-22, compared with main 073e74bdea:

| Check | Before | After |
|---|---|---|
| 261 test262 files, every 80th of nine directories with functions, arrays, objects, strings and promises | 176 run to the end | the same 176, no other outcome in any file |
| Bytes of those 176 modules | 23,744,767 | 23,721,302, each one smaller |
| 11 small programs with each kind of result, `this`, defaults, rest, accessors, `new`, a class, generators, Promise | 10 as in node, the async closure aborts | the same |

## Review

By an agent with fresh context, on 17fbbef59e, which tested the wrapper type instead of the capture struct: no closure reaches
a wrong arm, in about 15 programs compared with node. Its findings:

| Finding | Answer |
|---|---|
| The wrapper test selects nothing, the function type does; delete it | Done. This is the version above. |
| The claim about a Promise's resolve was wrong | Corrected |
| Only one of three tests detects the change, and it compared counts | It counts the arms now, also for two arities. The other two say that they are guards. |
| A comment on the last arm was stale | Fixed |
| A `this` parameter might reach an arm | Not reproduced; stated above |
