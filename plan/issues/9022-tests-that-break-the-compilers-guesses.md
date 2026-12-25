---
id: 9022
title: "Tests that break the compiler's own guesses"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: medium
task_type: test
area: ir
language_feature: compiler-internals
goal: ir-full-coverage
sprint: current
related: [8537, 8624, 8857, 8933, 8937]
---

# #9022 — tests that break the compiler's own guesses

## Problem

Fast code on the IR path guesses: a type annotation is right, a property sits where it sat last time, both operands of `%`
are integers. A run-time check tests the guess and falls back to a slow path. A test whose guesses always hold never runs
the slow path, so a wrong one stays unseen until a user's program misses.

## Implementation Plan

1. **One switch** (`src/shared/contracts/forced-misses.ts`). The place that builds a check asks `forcesMiss()` once. In a
   normal compile the answer is always no, and the output does not change. A test compile passes
   `forcedMisses: { every, first }`: the chosen checks build only their slow path. A check inside a slow path asks
   again, so later numbers depend on earlier misses. One count covers the IR passes and
   the WasmGC instruction passes, since both run inside the one synchronous pipeline call of
   `test262-prepared-entry.ts`. It is an option of the test entry, not of the public compiler.
2. **Two generators** in `tests/helpers/`:
   - `random-object-program.ts`: the same property reads and writes meet objects with another key order, class instances,
     accessors, inherited, frozen and deleted keys, wrapper objects, and changed prototypes.
   - `random-typed-program.ts`: typed number, boolean and string functions, compiled with their types and with the
     types erased. The arguments include `-0`, `NaN`, infinities and values past int32.
3. **A small check for CI** (`tests/issue-9022-forced-misses.test.ts`) and **a script for large runs**
   (`scripts/random-forced-misses.mts <first> <last>`), which share `forced-miss-programs.ts`. Every answer is compared
   with the JS engine's.

Code quality: the answer-reading half of `number-vector-programs.ts` moves to `prepared-program-answers.ts`, free of
vitest, and both users share it. No guard gets a second copy of its slow path.

## The checks that ask

| Check | File |
| --- | --- |
| integer remainder | `src/ir/numeric/remainder-fast-path.ts` |
| literal fields of a new object | `src/ir/program/dynamic-fresh-ordinary-record.ts` |
| `array[i].field`, two stores of parameters, read then write, four copies in a row | `src/ir/program/dynamic-own-data-groups.ts` |
| `push` of one value | `src/ir/program/dynamic-array-push.ts` |
| `pop` and `shift` | `src/ir/program/dynamic-array-like.ts` |
| the last element of an array field | `src/ir/arrays/array-tail-lowering.ts` |
| a regular expression that is one character range | `src/ir/regexp/regexp-range-test-lowering.ts` |
| ASCII prefixes, token regions, terminated scans and switches | `src/ir/strings/ascii-prefix-lowering.ts` |
| the property caches of compact records | `src/backend/wasmgc/program/record-site-access.ts` |

A new check with a slow path asks `forcesMiss()` where it is built.

## Results

Measured on 2026-12-24 on main `d2dfee8af`, Node 22:

- **Normal output is unchanged:** `scripts/prepared-byte-identity.mts` gives the same line for all 805 proving programs
  before and after.
- **Bugs planted by hand** are caught by the CI programs (4 functions each, 8 compiles per backend, about a minute in all):

| Planted bug | Caught without forcing | Caught with forcing |
| --- | --- | --- |
| the slow path of `push` appends the value twice | no | yes |
| the slow path of `%` swaps its operands | yes | yes |
| the integer path of `%` forgets the zero test | yes | yes |
| a missed read-then-write pair forgets the second write | yes | no slow path of the group is built |

  The last row shows why the objects also have to change shape: a forced miss replaces the group, so only a real miss runs its
  own slow arm.
- **Large runs with every check missing** (an earlier version of the switch without the array checks): 400 programs of linked
  objects, no wrong answer. The final script on the seeds 3000 to 3071, 4000 to 4071 and 5000 to
  5071: 144 programs, 864 compiles, no wrong answer.

## Not covered

- The other WasmGC record checks (field tests, cursors, method receivers): PR 8393 rewrites those files. They get the
  switch after it lands.
- The random programs reach remainder, new objects, the property groups, `push`, `pop` and `shift`. The property caches
  have one forced program in `tests/issue-8857-sloppy-record-sites.test.ts`. The other three rows need code shaped like
  a parser's, and no test forces them yet.
- A forced miss can hide a later check: a constructor whose literal fields miss makes no compact records, so the caches
  are not built at all. `first` skips such checks.
- The typed programs hold numbers, booleans and strings only. The IR path does not yet compile typed classes,
  interfaces and arrays as such.
