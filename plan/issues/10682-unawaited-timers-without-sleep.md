---
id: 10682
title: "Timers: one that nothing waits for no longer costs a millisecond each time it goes on"
status: done
sprint: current
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: stdlib
goal: performance
depends_on: [8917, 9576]
related: [9485, 9533]
---

# #10682: a program that reads its input through Node's own streams sleeps between the chunks

## Problem

guest271314's native messaging host for Node (`nm_nodejs.js`), compiled for a WASI command on linear memory, returned
64 MiB in 0.32 s on 6d9e5c8acb and needs about 2.1 s on c3ff185da4 (Wasmtime, 2026-12-31). In between Node's original
`fs` streams became its standard input. A profile shows 72 % of the time in the wait for the next timer, and `strace`
one sleep of 0.8 to 0.9 ms for each chunk of 64 KiB.

`readiness.js` asks for the descriptors in an immediate that is unawaited (`unref`). Such a timer pauses while nothing
keeps the program running. `Timeout.resume` in `src/stdlib/timers` gave it at least one more millisecond, also where its
time had long come. Beside the cost this is not Node's order: an awaited immediate that starts later overtook it, and
the program could end without it.

## Implementation Plan

- `src/stdlib/timers/index.ts`: `resume` waits for what is left, at least `AT_ONCE`, the shortest wait there is and the
  delay of `setImmediate`. No new mechanism, and the only other lower bound is gone.
- `src/stdlib/generated/timers-library.ts`: generated anew with `scripts/build-realm-libraries.mjs`.

Acceptance: the new test in `tests/issue-8917-prepared-timers.test.ts` prints what Node prints on both backends and
fails without the change; the host above sleeps no more between chunks.

## Result

- The same host, 64 MiB on linear memory: 2.2 to 2.3 s before, 1.03 to 1.07 s after, output equal (one machine, runs in
  turn). `strace` counts no sleep, where the 16 MiB run had 257.
- The new test fails on both backends with the old library: the unawaited immediate never ran.
- What is left above the 0.46 s of 6d9e5c8acb is work of Node's own streams, not waiting.
