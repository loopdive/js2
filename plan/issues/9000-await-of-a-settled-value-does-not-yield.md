---
id: 9000
title: "await of a settled value goes on at once instead of in a later microtask"
status: ready
sprint: current
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: m
feasibility: hard
reasoning_effort: high
task_type: bugfix
area: codegen
language_feature: async-await
goal: core-semantics
related: [6780, 2957, 2895, 6863, 8937]
origin: "Small programs compared with Node, 2026-12-24"
---

# #9000 — await of a settled value goes on at once instead of in a later microtask

## Problem

`await` must always give way to the code after the call. On the ordinary path an `await` whose operand is already settled does
not, so statements run in the wrong order. Nothing warns.

```js
const log = [];
async function f() { log.push("b"); await null; log.push("d"); }
f(); log.push("c");
Promise.resolve().then(() => 0).then(() => console.log(log.join(",")));
// node: b,c,d    ours: b,d,c
```

```js
async function f(name) { for (let i = 0; i < 3; i++) { console.log(name + i); await null; } }
f("a"); f("b");
// node: a0 b0 a1 b1 a2 b2    ours: a0 a1 a2 b0 b1 b2
```

`await Promise.resolve(1)` in a TypeScript function behaves the same. Measured on main `5d460360d`, 2026-12-24, `standalone` and `wasi`, against
Node 22. The Prepared path is right on both programs. An `await` of a pending promise (a timer) suspends as it should.

The same holds for arrow functions and class methods.

#6780 fixed this for the JS-host lane, which is gone, and left standalone and WASI unchanged on purpose. It is closed, so nothing
tracks what is left.

## Cause

`asyncFnNeedsDrive` (`src/codegen/async-frame.ts`) declines a body in which every `await` is known to settle
(`anyRealSuspension`). The body then takes the synchronous pass-through, where `await` is the identity.

Dropping that test alone is not enough. #6780 tried it: top-level declarations became right, but an async arrow that awaits such
a helper went from 9 to 2 and a method from 8 to `NaN`. Closures (`planAsyncClosureActivation`) and methods (#2957) never run on
the frame here, and read the result of the promise at once.

## Implementation Plan

1. Let closures and methods run on the native frame, so that no caller reads a promise before it settles.
2. Then remove the `anyRealSuspension` test and `awaitedLocalIsProvablySettled` with it, if nothing else uses them.
3. A shape the frame cannot take must not run through silently: refuse it by name, as #3587 does.
4. Measure run time and module size before and after on the async benchmarks.

The ordinary path is due to be replaced by the IR path, which is right already. If that comes first, close this issue instead.

## Acceptance criteria

1. Both programs, and their arrow and method forms, print what Node prints on `standalone` and `wasi`, with a root test that fails on main.
2. No test262 file that passes today is lost.
3. Quality: the decision stays in `decideAsyncActivation`, with less code for settled shapes than before.
