---
id: 8421
title: "Prepared IR path: a throw of an async function's parameter binding rejects its promise (§15.8.4, §15.9.3)"
status: done
assignee: ttraenkler/claude-async
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
language_feature: async-functions
goal: ir-full-coverage
sprint: current
depends_on: [8401]
related: [7926, 7928, 8333, 8364]
# 2026-12-22 (#8421): the two entries of from-ast.ts hand their parameter binding to `bindFrameEntry`.
loc-budget-allow:
  - src/ir/from-ast.ts
---

# #8421 — parameters of an async function that can throw

## Problem

An async function, arrow or method with a default or a pattern parameter is refused by name since #8333: its entry binds
the parameters before the coroutine starts, so a throw would leave the call, where §15.8.4 and §15.9.3 reject the promise. A
default that cannot throw (`async (a = 1) => a`) is refused with the rest.

## Implementation Plan

Parameters cannot contain an `await` (§15.8.1), so binding them always runs to its end before the first suspension.
Whether it runs in the coroutine or before it cannot be observed; only where its throw goes can. So the entry keeps
binding them as every function's does, and nothing moves into the frame.

- `bindFrameEntry` (`async/generator-closures.ts`) runs the binding in a `try` where `asyncEntryCanThrow`, whose catch
  returns a promise rejected with the error. It replaces `refuseThrowingAsyncEntry` and the class refusal.
- `IR_DYN_ASYNC_REJECTED(error)` (`dynamic-async-functions.ts`) is that promise, made with the resolving functions
  AsyncFunctionStart uses.
- A generator's entry, sync or async, does not take the `try`: its throw leaves the call (§15.5.2, §15.6.2).

**Code-quality acceptance.** One wrapper for closures and class methods, no second binding path, the refusal and its tests
gone.

**Acceptance.** `tests/issue-8421.test.ts` prints as node with the microtask of each settlement. A program without such a
parameter keeps its bytes.

## Result

Measured 2026-12-22 with `prepared-census.mts --harness real` on frozen trees, base #8401's final code: of all 124
non-negative files that hold an async function with a default or a pattern parameter (found by source text), 56 pass where
none did, 0 lost. The guard of 330 related passing files keeps 330, measured together with #8368 on top. 14 fixed programs
without such a parameter keep their bytes.

**What the 68 others stop at.** 48 are `eval-code/direct` files. The other 20:

| files | cause |
|---|---|
| 10 | an async function declared with `function` (#8330), **the next cause** |
| 4 | direct `eval` in a default |
| 2 | a `.length` read on a function literal |
| 2 | `super` in a method |
| 2 | a class static block or static initializer |

**Limits.** A function is no longer refused for its parameters alone. These stop by name or as a run-time abort, never with a
wrong answer: a parameter that a closure of a default writes, or shares while the body reassigns it, `arguments[i]` with a
computed index, and a body `var` with an initializer that has a parameter's name.

## Merge with main (2026-12-24)

Four files conflicted, each where main had grown beside this change; nothing of it had to be redone. Main now has async
private methods (#8385), which take the same entry, with a test row; the row that expected their refusal is gone. The start
of a frame is `lowerFrameFunction` in `from-ast.ts` now, which keeps `lowerFunctionAstToIr` inside its size.

test262 on the Prepared path, 138 files with async functions, 2026-12-24, against main 0abe1c1b6d: 97 → 112 pass, none
lost. The 124 files above were not run again.

Merged with 8521's branch as well: a pattern's name that a closure shares lives in a cell made inside the `try`, which the
frame carries, so such a parameter may be written by the body and by the closure (test row).
