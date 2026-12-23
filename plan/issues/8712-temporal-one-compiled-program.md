---
id: 8712
title: "Temporal library: one compiled program instead of eleven"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: easy
reasoning_effort: high
task_type: test
area: testing
language_feature: Temporal
goal: ir-full-coverage
parent: 8341
related: [8374, 8579, 8594, 8614, 8657, 8704]
depends_on: [8579]
assignee: "ttraenkler/temporal-lib-2"
---

# Temporal library: one compiled program instead of eleven

Eleven test files compile the whole Temporal library, each with a program of its own. Together that costs 41 minutes of CPU and up
to 3.8 GB for one file (#8579). On 2026-12-23 one of them was killed in a push hook, because the machine ran out of memory. The
merge queue runs the same files.

## Implementation Plan

1. **One test file compiles one program**, `tests/issue-8712-temporal-compiled-table.test.ts`: a table of every public function and
   getter, run once with the built-ins as they are and once after 45 of them are replaced.
2. **The table is data** (`tests/helpers/temporal-answer-table.ts`): the source of an object, then the names of its getters and
   calls, each beside its answer. The program has a function for each object and none for each call, because a function costs
   compile time. The test makes the program from the table, runs it in node, and compares both with the answers. The table does
   not know how the library gets into the program: with the image of issue 8374, one constant of the test changes.
3. **It compiles like every other test**, with `printedWithoutAborts` in `tests/helpers/prepared-node-agreement.ts`, which gives
   the printed lines, so a wrong answer is shown under its call. The first version ran the compiler as a bundle in a process of its
   own. Since #8614 vitest loads the compiler prebuilt, and that process saves nothing (see Results).
4. **The ten files of the types and parts, and the test of #8579, keep what runs in node** and lose the compiled part. What only
   that part checked goes into the table.
5. **The table is also the caller of the trace** (`tests/helpers/built-in-trace.ts`, #8579), in place of a list of arguments.
   Its objects are of another realm, so the trace has to allow two lines of the library and not 13.
6. **What does not need the compiler does not load it.** `nodeOut` moves out of `prepared-node-agreement.ts`, which imports the
   whole compiler, into a small module.

Quality: no second way to compile a program; no answer stands twice, once for node and once for the compiler;
`answersWithoutAborts` goes away with its last user.

Acceptance: every public function and getter gives an answer at least once (`valueOf` always throws), and a check in node says so.
No part of the library that a compiled program
ran before is left out. The answers equal those of node and of the js-temporal polyfill 0.5.1, or the difference is named.

## What the compiled programs checked and the table did not

Measured in node with the block coverage of V8, on the library of c92758c786: which pieces of the library's code did the eleven
programs run, and the table of the trial (#8579) not? **191 pieces, 60 of them errors.** Each has a row now. The table reaches
155,617 of the 158,547 characters of the library, the eleven programs 152,883 of 158,613 before the review of #8579.

**Block coverage does not see everything.** V8 counts the code after a call that throws as run. The review of this issue (Session
O, on 56be4e7ac2) counted each call, branch value and return value only when it completes: 2,463 places, of which the eleven
programs reached 2,332 and the table 2,383. Six places the old programs reached and the table did not. The worst:
`PlainMonthDay.prototype.with` never succeeded in the table. Five more rows reach all six, and the check of the public functions
now counts a call only when it returns.

| Area | Pieces | For example |
| --- | --- | --- |
| differences and rounding relative to a date or a zone | 40 | a window that moves on, a `relativeTo` that is a bag or an object |
| the types themselves | 29 | `with` without a field, two calendars, a constructor out of range |
| strings that are read | 26 | a year with a sign, `foo=bar`, a time in a date string |
| arguments and options | 26 | `valueOf`, `Symbol.toPrimitive`, a wrong option, an increment that does not divide |
| `Temporal.Duration` | 21 | mixed signs, a largest unit below the second |
| calendar and fields | 20 | month and monthCode that differ, `M02L`, the year 2000 |
| units and rounding modes | 14 | half to even on both sides, a mode below zero |
| time zones | 8 | `GMT`, `Etc/GMT`, a zone taken from a string |
| strings that are written | 7 | a year beyond 9999, the calendar as a critical annotation |

Five things are no piece of the library's code, but a kind of value that only a compiled program passed. They have a row too: a
number as a string, a Number object, a time after a space with a comma, a string without separators, an exact time before 1970.

The trace of #8579 had a caller of its own, a list of arguments for every function. It ran 55 pieces that the table did not, for
example a receiver without the slots of its type. 38 rows cover 36 of them; the other 19 return early or are a second way to the
same error.

So have the parts that ask for the objects and not for an answer: tags, `instanceof`, `<`, enumerable properties, `name` and
`length`, the descriptor of `toTemporalInstant` and its wrong receivers, a call without `new`, the order in which a property bag
is read, a zero that is not negative.

**Left out:**

- The other answers of the type programs. They run the same code with other numbers, and are checked in node only.
- A program that never names `Temporal` and calls `Date.prototype.toTemporalInstant` (#8619). It runs in node only. It
  becomes a question for the compiler when the library comes from an image (#8374).
- What #8579 already names: the order of property reads beyond one example, subclassing, `toLocaleString` with Intl. test262
  covers the first two in node.

## Results

2026-12-23, compiled on the standalone Prepared path with the self-checks of the compiler on. The branch was merged for the
measurement with main 9e88baec57 and PR 8484, which hold #8614 and #8704.

- The table has 524 answers, five of them after the review. All 2 × 524 equal those of node, and no function body aborts.
- They equal the js-temporal polyfill 0.5.1 in 502 cases with Node 22.23. The other 22 are explained at the head of the table.
  With Node 24 it is 23, because that has `Intl.DurationFormat` for `Duration.prototype.toLocaleString`.

### Cost

One file after another on a machine with 4 cores that other work used too.

| Compiler | Eleven files | One table |
| --- | --- | --- |
| of 2026-12-22 | 2,438 s CPU | not measured |
| with #8704 (native slots) | 1,701 s CPU, 2,034 s of time | 140 s CPU, 154 s of time |
| with #8704 and #8614 (prebuilt compiler) | 722 s of time | 93 s CPU, 94 s of time |

Beside the table, the eleven files keep their part in node: 47 s together, 3 to 8 s each.

| Memory, with #8704 and #8614 | Largest process |
| --- | --- |
| the largest of the eleven files, `issue-8579`, in the push hook | 3.8 GB |
| the table with the heap limit of the push hook, 4,096 MB | 2.3 GB |
| the table with the heap limit of vitest.config.ts, 1,024 MB | 1.2 GB |

Two files at once, as on a CI runner with 4 cores and 16 GB: two of the table together 4.8 GB and 150 s.

**A process of its own saves nothing any more.** The same table: 78 s CPU inside vitest, 89 s with the compiler as a bundle in
its own process, with a heap limit of 1,536 MB and 1.3 GB.

**One function for all answers is expensive to load.** The first form of the program had one function with 221 kB of code, and V8
allocated 2.7 GB in total for it. With a function for each object the test needs 140 s CPU and not 185 s. The function that calls
built-ins through a value (`__realm_builtin_caller`) is the next one: 108 kB in this program, 1.1 GB in total. It is loaded when
the program has replaced built-ins; in four small programs it had less than 6 kB.

