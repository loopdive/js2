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

A call through a dynamic value goes to `__call_fn_method_N`, which has one arm per kind of closure. An arm tests the type the
closure was allocated with. For a closure with captures that is its capture struct, so two closures of one signature that
capture different things need two arms. A library compiled on its own cannot have an arm for a capture struct of a program
it does not know, and would answer "Value is not callable".

## Implementation Plan

- `src/runtime/wasmgc/values/closure-method-body.ts`: an arm tests the wrapper type of the signature, the supertype of all
  its capture structs. `allocationTypeIdx` becomes `wrapperTypeIdx`.
- `src/backend/wasmgc/resources/native-invocation.ts`: `entries` gives the signature's wrapper. The filter that drops equal
  arms stays and drops more.

No new module, no second mechanism. An arm still calls through the closure's own function reference, so it does not need to
know what the closure captures.

### Which closures an arm now takes in addition

An arm takes every closure of its wrapper. That was already so where the closure that gave the arm captured nothing, because
such a closure is allocated as the wrapper itself. In detail:

- Built-in functions: their signature has the argument vector as a parameter. A source closure never has one there
  (`entries` refuses it), so no arm takes them.
- A Promise's resolve and reject functions share the wrapper of a source function with one parameter and no result. The arm
  runs them, as it did next to a function without captures.
- A source closure without a fixed parameter list shares a wrapper only if all its parameters are dynamic values. It then gets
  `undefined` for a missing argument, as in a direct call.

### Acceptance

- The dispatcher has as many type tests for closures with captures as for closures without.
- No verdict changes in a sample of test262, and modules do not grow.
- Fewer lines or as many, no size grant.

## Result

2026-12-22, compared with main 073e74bdea:

| Check | Before | After |
|---|---|---|
| 356 test262 files, every 60th of nine directories with functions, arrays, objects, strings and promises | 243 run to the end | the same 243, no other outcome in any file |
| Bytes of those 243 modules | 34,878,234 | 34,877,456, two modules differ |
| Bytes of a program with two closures that capture and one that does not | 65,018 | 64,758 |
| 11 small programs with each kind of result, `this`, defaults, rest, accessors, `new`, a class, generators, Promise | 10 as in node, the async closure aborts | the same |
