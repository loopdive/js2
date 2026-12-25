---
id: 9540
title: "The async context reaches the jobs of promises, for Node's `AsyncLocalStorage`"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: promises
goal: npm-library-support
parent: 9038
related: [9327, 9533]
---

# #9540: the async context

## Problem

Node keeps the stores of `AsyncLocalStorage` in one value of the engine, V8's continuation-preserved embedder data. V8 gives each
reaction of a promise the value its `then` or `await` ran with. js2 did not, so `getStore()` after an `await` would have been
`undefined`. Js2's part of Node threw instead.

## Implementation Plan

- An entry for the code around a program, as `__js2wasm_track_rejections` is one: `__js2wasm_async_context(value)` sets the value
  and answers the one before.
- `src/ir/program/dynamic-async-context.ts`: the realm's record with the current value (a third row beside those of the agent
  and the watcher), `withContext` (a vector that ends in the current value) and `inContextOf` (a body between two exchanges).
- `dynamic-promise-jobs.ts`: a reaction and a thenable job take the value when they are made and run in it. `then` and `await`
  are the only makers of reactions. Timers and `queueMicrotask` follow, since they wait through promises.
- `scripts/node-lib/runtime/bindings/async_context_frame.js` calls the entry. What ends an operation of the system runs with the
  stores of its request, and what a handle hears with those the handle was made with (`completer` in `bindings/timers.js`).
- `library-text.ts`: a program that names `AsyncLocalStorage` holds its module, which hides behind a getter.

Acceptance: the order and the values of `AsyncLocalStorage` in Node for `then`, `catch`, `finally`, `await`, thenables and `for await`;
a program that does not name the entry keeps its bytes. Quality: the concern lies in one module, the job code only calls it.

## Result

`tests/issue-9540-async-context.test.ts` runs the same programs here and in Node with an `AsyncLocalStorage`. A program with
an async generator, `for await`, `Promise.all`, a thenable and a timer has the same bytes as on `552b9ba5a3`, for `standalone` and `wasi`.

What is not there: a listener of `uncaughtException` runs in no context, in Node in that of the job that threw. A timer that was unreferenced while nothing else kept the program running, and then runs after all, runs in
the context of the timer that brought it back. The callbacks of a `FinalizationRegistry` run in none.
