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
  reads, which are short in place.

Acceptance: same answers; no Octane program and not Acorn slower; the hono bundle's IR at least 15 % smaller.

## Result (2026-12-26)

RESULT
