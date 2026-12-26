---
id: 8917
title: "WASI: a promise resolved directly by setTimeout never settles, and the program exits with 0"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-24
updated: 2026-12-25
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
import-cycles-allow:
  - largestSccSize: 694 # 2026-12-24 (#8917): `src/codegen/promise/event-loop.ts`, split from `async-scheduler.ts`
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

## Ordinary pipeline (2026-12-24)

Decision of the project lead, 2026-12-24: the npm package's default pipeline gets
this fix too, although it is otherwise frozen.

### Implementation Plan

- `src/codegen/promise/event-loop.ts` owns the loop that async-scheduler.ts held in three
  variants: one timer per turn, by deadline, and the microtasks after each. An
  `await` whose promise is pending runs turns until it settles, at top level too.
- `src/timers-prelude.ts`: a callback that is not a closure of the source (a
  promise resolver, `console.log`) or further arguments go through a small
  function of the prelude, so the timer keeps one callback entry point.
- `src/codegen/unhandled-rejection.ts` reports a rejection after each drain of
  the microtasks, as node does, with the error's text and exit code 1.
- `registerWasiImports` looks at every file of the program, not only the entry.

Acceptance: the five forms above equal node on Wasmtime; one loop builder; a
program without timers and promises keeps its bytes.

### Result

- `tests/issue-8917-ordinary-wasi-timers.test.ts` runs 15 programs on Wasmtime:
  output and exit code are node's. An `await` that nothing can settle exits with
  13, as in node.
- 82 async test262 files, ordinary pipeline: same verdict on each, before and
  after (63 pass).
- Open: `setTimeout` as a value and `globalThis.setTimeout` are not served; the
  warning that `env.setTimeout` was dropped still appears; a busy loop that
  outlasts a 0 ms timer can change the order against node, which reads its clock
  once per turn.

## Prepared path (2026-12-24)

Measured on main `be2e654e7`: `setTimeout` did not exist there (ReferenceError).
This part adds the timers to the Prepared path; the section above is the ordinary
pipeline.

### Implementation Plan

- `src/stdlib/timers/index.ts`: `setTimeout`, `setInterval`, `clearTimeout` and
  `clearInterval` in TypeScript over `Atomics.waitAsync` (#8846), whose waiters
  already run after the queued jobs and in the order of their deadlines.
- `src/compiler/timer-library.ts` supplies it as a realm library (#8373) to a
  program one of whose sources names one of the four. No backend code.

Acceptance: node's order for jobs, timers, intervals, `clear*`, `ref`, `unref`
and `refresh`; a promise resolved by `setTimeout` itself, in a function, at the
top level and in an imported module; WasmGC and linear memory; a program that
names no timer is byte-identical.

### Result

- `tests/issue-8917-prepared-timers.test.ts`: all of the above print as in node.
- Cost on standalone: `setTimeout(() => console.log("x"), 1)` is 350 kB before
  `wasm-opt`; the same `console.log` in a `Promise` reaction is 86 kB.
- Open: time stands still between timers, so `Date.now()` does not move and a
  program does not really wait (#8920 connects a clock). An exception thrown in
  a callback, like every unhandled rejection, ends silently. A timer has no
  numeric id, and `setImmediate` is absent. An async `main` on linear memory is
  refused (`coerce.to_externref`), with or without timers. An `unref`ed timer
  that shares its deadline with the last awaited one does not run, and a program
  that replaces `Promise.prototype.then` gets no timers. The TypeError for a
  callback that is no function has node's text only up to what was received, and
  no `code`.
- Conditions: the library is JavaScript, so a program compiled without `allowJs`
  gets no timers. A Script that declares a global the library reads (`Number`,
  `Date`, `Object`) and names a timer is refused, as with every realm library.
- An `unref`ed timer waits only while another keeps the program running, so it does
  not delay the end of a program with a clock (#8920).

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with `9590d8885d` (2026-12-24).
