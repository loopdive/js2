---
id: 9250
title: "A program with a timer holds code for every built-in"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: easy
task_type: performance
area: runtime
goal: ir-full-coverage
related: [8917, 8846, 9157]
---

# #9250: A program with a timer holds code for every built-in

## Problem

`setTimeout(() => console.log("c"), 20)` compiles to 98 KB on the Prepared path (main, 2026-12-25); the same program
without the timer takes 7 KB. The timer library (`src/stdlib/timers/index.ts`) defined its four globals through
`define(name, value)`. The key of `Object.defineProperty(globalThis, name, …)` is then known only to the running
program, so the realm keeps every family that such a key may reach: symbols, wrapper objects, `Math`, `Reflect` and more.

## Implementation Plan

- `src/stdlib/timers/index.ts`: assign each global by its spelled key. The attributes stay the same: an assignment
  creates a writable, enumerable, configurable property, and the library runs before the program.
- Keep `const { now } = Date` and its siblings. Calling `Date.now()` by name instead saves 1 % more, but then a program
  that replaces `Date.now` disturbs its own timers, which node's timers do not allow.
- Regenerate `src/stdlib/generated/timers-library.ts` with `scripts/build-realm-libraries.mjs`.
- Code quality: the helper `define` goes, nothing is added.

Acceptance: the timer tests of #8917 pass, one of them with `Date.now`, `Atomics.notify` and `Reflect.apply` replaced;
the program above is at most 60 KB.

## Result

Measured 2026-12-25 on a shared 4-core container, second compile in one process:

| Program | Before | After |
| --- | --- | --- |
| `setTimeout(() => console.log("c"), 20)` | 98,134 bytes, 4.7 s | 52,468 bytes, 4.1 s |

The times are single runs on a busy machine; the sizes are exact. Calling the callback by spreading its arguments instead
of `Reflect.apply` would save another 7 KB, but a replaced array iterator would then change what a timer passes.
