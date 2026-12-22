---
id: 8421
title: "Prepared IR path: a throw of an async function's parameter binding rejects its promise (§27.7.5.1)"
status: in-progress
assignee: ttraenkler/claude-async
created: 2026-12-22
updated: 2026-12-22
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
the parameters before the coroutine starts, so a throw would leave the call, where §27.7.5.1 rejects the promise. A
default that cannot throw (`async (a = 1) => a`) is refused with the rest.

## Implementation Plan

Parameters cannot contain an `await` (§15.8.1), so binding them always runs to its end before the first suspension.
Whether it runs in the coroutine or before it cannot be observed; only where its throw goes can. So the entry keeps
binding them as every function's does, and nothing moves into the frame.

- `bindFrameEntry` (`async/generator-closures.ts`) runs the binding in a `try` where `asyncEntryCanThrow`, whose catch
  returns a promise rejected with the error. It replaces `refuseThrowingAsyncEntry` and the class refusal.
- `IR_DYN_ASYNC_REJECTED(error)` (`dynamic-async-functions.ts`) is that promise, made with the resolving functions
  AsyncFunctionStart uses.
- A generator's entry, sync or async, does not take the `try`: its throw leaves the call (§27.5.3.1, §27.6.3.1).

**Code-quality acceptance.** One wrapper for closures and class methods, no second binding path, the refusal and its tests
gone.

**Acceptance.** `tests/issue-8421.test.ts` prints as node with the microtask of each settlement. A program without such a
parameter keeps its bytes.

## Result

(filled in with the PR)
