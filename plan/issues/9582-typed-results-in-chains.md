---
id: 9582
title: "Methods that return each other's results give them in one typed form"
status: done
sprint: current
created: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
depends_on: [9045, 9150]
---

# #9582: methods that return each other's results give them in one typed form

A direct call (#9045) passes its arguments in their own types, but not every result. §15.10: strict code gives up its frame
for a call that it returns. A result that changed its form would need the frame, so every function that returns a call,
and every function that such a call runs, gave a dynamic value. In a scheduler with seven classes that is each step of the
main loop: `return this.manager.suspend()` allocates or tests a value whose type is known.

## Implementation Plan

1. New `src/ir/classes/sealed-results.ts`. Functions that return each other's results form a chain. A chain has one form:
   the common type of all its results where they agree up to null and undefined, else the dynamic one.
2. A chain is open where one of its functions also returns a call that is not direct. That call gives a dynamic value and
   can come back to the chain without a frame, so an open chain stays dynamic.
3. Code that is no body for direct calls needs no chain: it keeps its own frame for the call, and nothing returns to it
   without one.
4. An int32 result stays dynamic: the site's value of it is an f64, so handing it on converts it.
5. `commonStorage` moves there from `sealed-calls.ts`, where the targets of one call already used it; `DYNAMIC` moves to the
   other storages in `sealed-shapes.ts`.

Acceptance: recursion of 200,000 returned calls works for each kind of result; the answers agree with the engine; the
scheduler gets faster on both backends; one description of the common form.

## Result (2026-12-25)

Milliseconds, best of 9, interleaved, on a machine with other work, the scheduler with seven classes:

| | before | now | V8 |
| --- | --: | --: | --: |
| WasmGC | 21.8 | 19.6 | 20.5 |
| linear memory | 38.1 | 35.0 | |

## Not part of this

- A call of a function declaration by its name is no direct call of #9045: an instance goes there as a dynamic value and each
  access tests it.
- A returned call through a value whose function comes back to a method (`return this.steps[n](…)`) keeps a frame per round, with
  and without this change.
- A function declaration whose result is a number, in a chain with a method that gives a dynamic value, converts that value and
  so keeps its frame, also without this change.
- A returned call of a built-in (`return Math.floor(x)`) opens the chain, which then stays dynamic as before.

The independent review compared 230 programs, 135 of them random, with the engine, 71 of them also with 200,000 returned calls. It found no
fault in this change. "Does this code return a call" is now one walk over the returns (`tailCallsOf`), where a second one went up from each call.
