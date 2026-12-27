---
id: 9537
title: "Three ES2020 programs: import() of a tagged template, a loop on Date.now(), a deleted RegExp method"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: medium
feasibility: easy
goal: ir-full-coverage
area: ir
language_feature: "dynamic import, Date, RegExp"
task_type: bugfix
---

# #9537: Three ES2020 programs that share no cause

## Problem

Of the 230 ES2020 test262 files that were open on 2026-12-24 (without the cross-realm ones), 30 fail on main 552b9ba5a.
27 of them wait for open pull requests. The other three:

| File | What happens |
|---|---|
| `dynamic-import/assignment-expression/tagged-function-call.js` | ``import(tag`./x_FIXTURE.js`)`` rejects: nobody supplied the module |
| `dynamic-import/await-import-evaluation.js` | `while (Date.now() - start <= 100);` never ends |
| `String/prototype/matchAll/regexp-prototype-has-no-matchAll.js` | the lookup of the deleted `@@matchAll` stops the program |

## Implementation Plan

- `scripts/test262-fixture-graph.mjs`: a computed specifier may also name a file that a template without a substitution
  spells. The function that blanks comments and templates takes the quotes whose texts it keeps; no second scanner.
- The clock. A program without a host has none, so `Date.now()` answered 0 for ever (#8154), and a loop that waits for a
  later time hung, in the compiler already, which runs the start. Now each question lets 1/1024 of a millisecond pass. The
  clock still starts at the epoch, needs no import and gives the same answers in each run. A program with a host's clock
  (`ir: true`, WASI) reads that one as before.
  - `Math.random` has the same shape: a number from a state global. `native-math-random.ts` becomes
    `native-stateful-numbers.ts`, with one row for each of the two; the reservation, the inventory and the fill are shared.
- `native-builtin-functions.ts`: a realm that holds `RegExp.prototype` in part could not tell a Symbol key it left out from
  one the program deleted. What it stored it did not leave out, so a miss of such a key is certain.
  The own-property lookup had a loop for just that, which the lookup along the prototypes lacked: the mask both read
  now says it, and the loop goes.
- Rejected: `hostServices` for the test262 lane. A standalone verdict describes a program without imports (#2961).

## Acceptance criteria

- The three files pass; none of the test262 files that read a clock, or a Symbol key of a RegExp, is lost.
- `Math.random` keeps its bytes.
- Code quality: one module and one path for the numbers with a state, no second scanner.

## Limits

Timers do not move this clock: `Date.now()` in a `setTimeout` callback answers what it would without the timer. The
agent's time (`AGENT_NOW`) is a record of its own.

## Result

On main 552b9ba5a, 2026-12-25, IR path, standalone:

- The three files pass. Of 763 test262 files that read the clock or a Symbol key of a RegExp, or are beside the first
  two, none passes on main and fails now.
- The 805 programs of `scripts/prepared-byte-identity.mts` keep their bytes, those with `Math.random` too.

Tests: `tests/issue-9537-last-es2020-files.test.ts`.
