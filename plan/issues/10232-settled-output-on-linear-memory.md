---
id: 10232
title: "Linear memory: a program that only prints holds its finished text, not the code that finishes one"
status: done
completed: 2026-12-28
sprint: current
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: backend
goal: performance
related: [9024, 10228]
---

# #10232 — A program that only prints

## Problem

After #10228, `console.log(hello())` takes 5,337 bytes on linear memory with `-O3`: about 2,190 are the collector, 1,140
join and copy texts, 500 allocate, and another 500 are the two exports that hand out the text. The text itself lies
finished in the data. The code stays because `__stdout_prepare` could have to join a text, and joining needs memory.

## Implementation Plan

- New module `src/backend/linear/settled-output.ts`. If no other export can reach code that writes memory or a global or
  throws, the compiler calls `__stdout_prepare` once behind the start, notes memory and globals, and calls it again. When
  nothing has changed, it will answer the same forever, so its code becomes that number.
- `evaluated-startup.ts` begins the module there. What nothing reaches any more goes as before. A text whose parts repeat
  can take more room in one piece: if the data grow by more than the code takes, or by more than a start may add, the
  module begins right behind the start as before.
- An export that needs no memory, not even some that it gives back itself, gets no region around its call
  (`AllocatingCode.makesNothing`, `host-regions.ts`). `__stdout_char` is one: a region writes globals.
- Only `__stdout_prepare` is asked, not the functions of the program: their work belongs where they are called, and a
  benchmark without parameters would measure nothing.
- Correctness: `tests/issue-10232-settled-output.test.ts`, the tests of the collector, regions, startup and output.
- Code quality: the state of the memory and the globals has one type for both modules.

## Result

`-O3`, linear memory, 2026-12-28, before (#10228) and after: `console.log(hello())` 5,337 and 281 bytes; a function of a
number 19,783 and 19,728; one that logs a number 71,394 and 71,088; the playground's calendar 353,714 and 353,376.

The review found two faults, both repaired and tested: an export that frees its own memory lost its region, so what a stack
overflow left was never freed; and a repeating text could make the module four times larger.

## Left open

- A program with an export that changes something keeps the collector even where none of its calls keeps an object,
  because that question is asked before the start has run.
