---
id: 9777
title: "Calls through function values save and restore nothing where no function needs it"
status: done
sprint: current
created: 2026-12-26
completed: 2026-12-26
priority: high
feasibility: easy
reasoning_effort: medium
task_type: performance
area: codegen
goal: performance
related: [9332, 9367, 9577]
---

# #9777 Calls through function values save and restore nothing where no function needs it

## Problem

Measured on 2026-12-26 with 45 sample calls of 19 packages of the npm corpus (main 38b896af5, WasmGC, O4).

1. A call through a function value goes through the dispatcher of its arity (`__call_fn_method_1`). The dispatcher
   publishes `this`, the argument count and the surplus arguments in three globals. Around the call it saves them, opens
   a `try_table`, and restores them on both ways out. `liftInvocationContext` (`src/backend/wasmgc/program/`) turns the
   globals into parameters of the functions that read them, so the dispatcher needs none of this (a program with
   `new.target`, or with an export that reads a field, keeps a part). But it gave
   up exactly where **no** function reads them, and that is the common case: 54 of 67 packages kept the full dispatcher.
2. `builtins:match`, which tells whether a function value is a built-in, tested type, id, realm, singleton and code of
   each entry. The singleton alone proves the others: a function object never changes them. With up to 580 entries this
   function was one of the largest of a program.

## Implementation Plan

- `invocation-context.ts`: go on where the plan has bodies of dispatchers to shorten (`local`), also without a
  function that gets a parameter. No new code path: the rewriting already covers a dispatcher whose callees need nothing.
- `builtin-function-bodies.ts`: one comparison with the singleton per entry, on a local that has the closure type.
- `guardSourceEntries` at the end of the pass now runs for these programs, too, and gives them its direct method calls.
- Code quality: one wider condition and less code in `match`; no new module, flag or helper.

Tried and dropped: a quick path for property reads that also walks the rest of the table and further prototypes. Five
calls gained 5 to 23 %, others lost up to 9 %, 0.998x on average.

## Acceptance criteria

- A module whose functions read no context, without a construct record, has dispatchers without `try_table` and without access to the globals
  (`tests/prepared-invocation-context.test.ts`).
- Forged, cloned and bare built-ins still match no entry (`tests/prepared-builtin-ordinal-dispatch.test.ts`).
- No sample call more than 2 % slower.

## Result

Both builds in one process, alternating rounds; the same build twice gives 0.99 to 1.00.

| | |
| --- | --- |
| 45 calls, geometric mean | 1.062x faster |
| best | kind-of(1) 2.04x, kind-of([]) 1.34x, eleven more calls 1.07x to 1.15x |
| worst | 0.98x (two calls) |
| all 19 programs, bytes | 9,561,767 to 9,259,428 (3.2 % smaller) |
