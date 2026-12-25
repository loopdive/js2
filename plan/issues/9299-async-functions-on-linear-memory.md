---
id: 9299
title: "async function declarations on linear memory"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: easy
reasoning_effort: medium
task_type: feature
area: ir
language_feature: async
goal: ir-full-coverage
related: [8330, 8333, 9168, 9043]
---

# #9299 — async function declarations on linear memory

## Problem

With `ir: true, target: "linear"`, a program with an `async function` declaration did not compile: "complete synchronous
numeric or Boolean function declarations are required". One with a written result, `async function f():
Promise<number>`, failed with a list of missing setup. Async arrow functions, function expressions and `Promise` work
there. The playground's example `js/async.ts` was refused for this reason.

## Implementation Plan

`keepsTypedAsyncContract` (`src/ir/dynamic/source-dynamic-contracts.ts`) sent every async declaration on linear memory to
the typed contract, because linear memory had no coroutine when #8330 landed. It has one since. The typed contract needs
the async frames of WasmGC, so now only WasmGC has it, and a declaration on linear memory is a coroutine like an async
arrow function.

- One condition in that predicate; the presentation and the contracts ask it already. No new mechanism.
- Output for WasmGC is unchanged by construction.

## Limits

An async function read as a value in a program of several modules (`values.map(twice)`) is #9043, on both backends.

## Acceptance criteria

- The declarations of `tests/issue-8330-ir-async-declarations.test.ts` run as in Node on linear memory.
- Exported async functions answer promises to the host, with values, errors and `undefined`, on both backends.
- `website/playground/examples/js/async.ts` compiles for linear memory.

## Result

`tests/issue-9299-linear-async-exports.test.ts` and three of the declaration tests of #8330 pass on both backends; the
805 programs of `scripts/prepared-byte-identity.mts` keep their bytes.
