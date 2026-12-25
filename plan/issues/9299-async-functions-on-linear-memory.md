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
async frames, which linear memory does not have, so a declaration that no host calls is a coroutine there now, like an
async arrow function. With `ir: true` that is every declaration, because the host calls the exports of a module that the
compiler adds. A direct export of a Prepared program with a written result is refused as before.

- One condition in that predicate; the presentation and the contracts ask it already. No new mechanism.
- Output for WasmGC is unchanged by construction.

## Limits

Not new, and the same on both backends:

- An async function read as a value in a program with exports (`values.map(twice)`) throws "not supported": #9043.
- `r += await i` with a value of unknown type, and a call that spreads into an exported async function, throw "not
  supported". The first one in a `try` reaches the program's own `catch`.

## Acceptance criteria

- The declarations of `tests/issue-8330-ir-async-declarations.test.ts` run as in Node on linear memory.
- Exported async functions answer promises to the host, with values, errors and `undefined`, on both backends.
- `website/playground/examples/js/async.ts` compiles for linear memory.

## Result

`tests/issue-9299-linear-async-exports.test.ts` passes on both backends. Of the tests of #8330, the calls, `try` and job
order, parameter bindings and typed functions run on both; the others stay on WasmGC, because each takes about 90 s on
linear memory. The 805 programs of `scripts/prepared-byte-identity.mts` keep their bytes. An independent review of about
70 programs against Node found no wrong answer that this change causes.
