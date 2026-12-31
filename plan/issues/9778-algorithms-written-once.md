---
id: 9778
title: "Prepared path: the built-in caller, an async function's start and an iterator's close are written many times"
status: done
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
related: [9600, 9768, 9122, 8333, 7557]
---

# #9778 — Algorithms a program still writes more than once

## Problem

Compile time follows the size of the IR. Of the 276,310 instructions of a 44 KB hono bundle (branch of #9768,
2026-12-26), counted by the operation they stand for:

| Operation | Instructions | Written |
| --- | --- | --- |
| calls of built-in methods whose name the program spells less than eight times | about 75,000 | per call |
| the realm's built-in caller | 9,716 | 7 times: every module's initializer makes and installs its own |
| the start of an async function | 7,521 | 23 times |
| the close of an iterator | 7,040 | 176 times, 28 of 40 instructions for a default iterator, twice |

## Implementation Plan

- `program-source-units.ts`: the first initializer alone installs the built-in caller. `startupPrologues` already keeps one
  for it.
- `dynamic-async-functions.ts`: `startCoroutine` calls a shared function, for source functions and for the built-ins that
  start a coroutine.
- `dynamic-shared-iteration.ts`: a fifth function, `close_default`.
- `shared-names.ts` (was `names-used-often.ts`): a method's calls share from the second on. The limit of eight stays for
  reads, which are short in place, and for the methods that look one entry up (`has`, `set`, `at` ...).

Acceptance: same answers; no Octane program and not Acorn slower; the hono bundle's IR at least 15 % smaller.

## Result (2026-12-26)

Two compiles side by side, Node 24, instructions before the middle end:

| Program | Branch of #9768 | Now |
| --- | --- | --- |
| hono bundle, 44 KB | 276,310 | 231,446 (16 % fewer) |
| Acorn | 119,077 | 116,145 (2 % fewer) |

Speed: every Octane program and Acorn within 3 % of before (`benchmarks/speed-guard`), but for Splay, which read from 6 % faster
to 17 % slower. Its own functions are the same in both builds, and timed each in a process of its own (6 runs) the new build
is as fast or faster. A first version shared every
method from the second call on; loops over `has`, `set`, `add`, `delete`, `at` and `hasOwnProperty` of an unknown value
then took 1.3 to 2.4 times as long, so those keep the limit of eight. `slice`, `substring`, `pop`, `shift`,
`endsWith` and `trim` took the same time either way.

One text differs: where a program defines `return` on an iterator prototype that a default iterator inherits, which js2 does
not support, the shared close's Error no longer names the line of the loop, as with the other shared functions of an
iteration.
