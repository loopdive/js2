---
id: 8917
title: "WASI: a promise resolved directly by setTimeout never settles, and the program exits with 0"
status: ready
sprint: current
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: codegen
language_feature: promise
goal: correctness
related: [2632, 8104, 8915]
origin: "Project lead, 2026-12-24: try compiled programs on Wasmtime and edge platforms and write down what works and what is missing (#8915)"
---

# #8917 — WASI: a promise resolved directly by setTimeout never settles, and the program exits with 0

## Problem

```ts
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function main() { await wait(10); console.log("a"); }
main();
```

`--target wasi` on Wasmtime 52 prints nothing and exits with 0. Node prints `a`.
With a `.catch` on `main()` the handler runs, so `wait` rejects instead of
waiting. Nothing tells the user.

| Form | Result at `93444e9a1` |
| --- | --- |
| `setTimeout(() => console.log("t"), 50)` | right |
| `new Promise((r) => { setTimeout(() => r(), ms); })`, awaited in a function | right |
| `new Promise((r) => setTimeout(r, ms))` | rejects at once, silent |
| `const v = await new Promise<number>((r) => { setTimeout(() => r(5), 5); })` at top level | `v` is 0; the module body does not wait |
| `const v = await Promise.resolve(5)` at top level | right |

The compiler also warns that `env.setTimeout` was dropped, in the cases that
work too, so the warning does not help to tell them apart.

## Implementation Plan

1. The timer callback must accept a promise resolver: a function value that is
   not a closure from the source.
2. Top-level await must suspend the module body when the promise is pending,
   as `await` in a function does.
3. An unhandled rejection at the end of `_start` must print and exit non-zero.

Acceptance: the five forms equal Node on Wasmtime; an unhandled rejection exits
non-zero; the timer path keeps one callback entry point.
