---
id: 9184
title: "A report of the places that stay slow on the IR path, and why"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
goal: performance
related: [8838, 8839]
---

# #9184 — A report of the places that stay slow on the IR path, and why

## Problem

A program is slow where the compiler could not prove a type and decides at run time: it looks a property up by name, puts a
number in a box or calls a function it does not know. To find these places one had to read the IR of the whole program
(#8838), which has no order and gives no reason.

## Implementation Plan

1. `src/ir/text/slow-spots.ts`, next to the annotated source: reads the final IR, so what an optimization removed is not
   listed. A row has the line, the function, the work, the reason and an estimate how often it runs: ten times as often for
   each loop around it, also in the callers.
2. The reason follows the value back to a parameter, a variable or another such place. For a box it follows the value
   forward to what takes it.
3. `source-units.ts`: the questions "which function of the source is this" and "whose line is this", moved out of
   `annotate-program.ts`, which now shares them.
4. `pnpm run annotate:ir --slow <file>` prints it.

Acceptance criteria:

- A lookup in a function called from two loops comes before one outside every loop.
- Helpers the compiler adds have no line in the source and are not listed.
- A compile neither runs this nor changes: no emitted byte differs.
- Quality: whose line a line is, and which function of the source a function is, is asked in one place.

## Result (2026-12-25)

All of it is in. `acorn.js` (6,000 lines) takes 33 seconds, almost all of it the compile itself. Example:

```
     runs  what is decided at run time
      100  s.js:2 in dot: looks up a property by name (2 times), because the type of the parameter `a` is not proven
       10  s.js:6 in sum: puts a number in a box, because `total` holds any value
```

Limits:

- The estimate knows no real loop counts and no arms of an `if`: it is made to be followed in the source.
  `prepared-call-frequency.ts` weighs for inlining and stops at 4096, so it cannot rank a whole program.
- A function that is only called through a value, the body of a callback and the steps of a generator or an async function
  count as run once.
- The tool takes one file.

Review with fresh context: it found that the shared helpers (`o[k]`, `+`, `<`, `===`) were not recognized and that a store
could blame the stored value. Both are fixed, with a test per kind of work. `isLoop` moved to `node-questions.ts`.

**2026-12-25 ([#9476](9476-performance-report.md)):** `annotate:ir --slow` is now `js2wasm explain <file>`, and every compile
writes the same findings as `<name>.performance.json`.
