---
id: 9220
title: "Printing a value of unknown type compiles the whole object printer"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: compiler
goal: performance
# 2026-12-25: one field of the result, in its type (index.ts) and through the pipeline that fills it (compiler.ts).
loc-budget-allow:
  - src/compiler.ts
  - src/index.ts
related: [7172, 7777, 8881, 9024, 9059]
---

# #9220: get the console library only where a value may be an object

## Problem

Since #7172, `console.log(x)` with an `x` of unknown type compiles the program twice: once to learn that it can print an
object, and again with the console library. Measured on main 41d010ca3 (2026-12-25, 4 cores, Node 22, `ir: true`):

| Program | Time | Module |
|---|---|---|
| `function g(x){return x} console.log(g(1), "a")` | 17.7 s | 70 kB |
| the same with `g({a:1})` | 18.1 s | 70 kB |
| `export function f(x){console.log(x)}` | 30.4 s | 880 kB |

The library becomes 65,613 IR operations, because every place that turns an unknown value into a text holds the arms of
all kinds.

## Implementation Plan

1. **No library for a program that has already printed everything.** Top-level code runs while compiling (#9024, #9059),
   and a console abort ends that run. So where the first compile's program ran to its end and exports nothing, no abort
   can be reached any more, and that compile is the result. `lowerPreparedProgram` says whether the program ran
   (`CompileResult.startedWhileCompiling`). For this, a console abort traps in the first compile under
   `unsupportedCode: "throw"` too: an Error could be caught.
2. **End the first compile early where it cannot be kept.** A program that exports something, starts later or prints
   what is an object to the checker needs the library as soon as one console abort is lowered.
3. **Share the rare arms of ToString**, as #8881 does for ToNumber: a site tests for a string and calls one function for
   every other kind. Both now have one rule (`sharesArms`), which programs with Symbols follow too.

Structure: `src/compiler/console-library.ts` keeps everything about the decision (`ConsoleAborts`); `AbortBodies` only
learns that a site can be provisional. No second list of runtime exports, no change in either backend.

## Acceptance criteria

- Output equals node's for every program of #7172, also where the program catches errors, prints from a job, or prints
  from an exported function.
- A program without exports whose console calls have no argument of an object type, and that prints no object, has no
  library in its module.
- Code quality: one rule for sharing conversions instead of one per conversion; the entry holds the order of the two
  compiles, and `ConsoleAborts` why one is not kept.

## Result

Same machine and programs, one at a time:

| Program | Before | After | Module |
|---|---|---|---|
| prints a number of unknown type | 17.7 s | 1.6 s | 70 kB → 7 kB |
| prints an object | 18.1 s | 13.4 s | 70 kB |
| exports a function that prints its argument | 30.4 s | 23.5 s | 880 kB → 749 kB |

The library has 42,161 operations now.

Running speed is unchanged. Best of 7 runs, before and after: 1.5 million `"a" + v + "b"` with texts 63 and 62 ms, with
numbers 84 and 82 ms, with mixed kinds 75 and 77 ms; 20 million `v * 2` with mixed kinds 329 and 335 ms.

Left: a program that does print an object still pays for the library. Types in the library's text would remove more
conversions, and compiled runtime parts that are kept between builds would remove the rest.
