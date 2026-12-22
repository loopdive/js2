---
id: 8445
title: "Linear memory tests a proven type only once"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: backend
language_feature: compiler-internals
es_edition: multi
goal: ir-full-coverage
parent: 8379
depends_on: [8427]
related: [8381, 8405]
origin: "Profile of Acorn on linear memory (#8427): about 40 % of the time is property reading, much of it repeated type tests"
---

# #8445 — Linear memory tests a proven type only once

## Problem

Runtime bodies test a reference and then cast it, often several times in a row. `js.object.get` tests its receiver and
its key three to four times each. V8 removes a repeated cast from a WasmGC module. In linear memory a cast is a tag
compare, a load and a number compare, and V8 does not know that they always answer the same.

## Implementation Plan

- `src/backend/linear/local-facts.ts` (new) keeps what a function has proven about its variables: not null, and the
  type. An object never changes its type, so a fact ends only where its variable is assigned.
- `function-lowering.ts` carries the facts through control flow. An arm knows the outcome of its condition; a label
  knows what every branch to it knows; a loop and a `catch` forget the variables their body assigns.
- `object-lowering.ts` asks the facts before it emits a test, a cast or a null check, and adds what a passed one proves.
- `operand-stack.ts`: an operand knows the variable it was read from, and what follows from it as a condition.
- No new pass and no second walk: the lowering already visits every instruction in order with declared types.
- A variable declared without null has none only once it is set. The facts know that, so the backend refuses a program
  that reads one too early; WasmGC traps there.
- Only the linear backend changes. V8 does this for WasmGC, so WasmGC would gain nothing.

### Acceptance

- Acorn's corpus on linear: 23/23 files and 2/2 API cases. The 805 proving programs behave the same on both backends.
- Faster than #8427 on Acorn parsing itself, measured in one run.
- Code quality: one module holds the facts; no operation has its own special case for "already tested".

## Result (2026-12-22)

- Acorn: 23/23 files, 2/2 API cases. Proving programs: 764 the same, 41 refused by both, 0 different.
- The module shrinks from 3,884,065 to 3,828,010 bytes, trap sites from 5,748 to 3,693.
- WasmGC output cannot change: only `src/backend/linear/` is touched.

Acorn parsing itself, thread CPU in ms (median / minimum of 11 blocks after 20 warm-ups, one run, load 28 to 41):

| V8 | WasmGC | linear before | linear now |
|---|---|---|---|
| 6.60 / 5.88 | 38.19 / 36.42 | 78.97 / 76.21 | 74.23 / 73.15 |

About 5 % here; an earlier run the same day gave 9 %. The machine is shared, so take the size as roughly that.

**What the remaining distance is.** Two local experiments that are not in this PR:

- WasmGC without its program passes (`src/backend/wasmgc/program/`) needs 117.27 / 112.12 ms, in a run where linear
  needs 74.54 / 73.26.
- Linear with those passes needs 39.65 / 37.02 ms, in a run where WasmGC needs 37.47 / 32.04. Acorn's corpus passes. The
  experiment ran the passes on the GC form of the program and translated the result back, which the compiler must not do.

So the passes are what linear is missing, and letting them run on the neutral program is step 9 of #8379.

### Tests

- `tests/issue-8445-linear-local-facts.test.ts`: one program for each place where a fact has to end, compared with
  WasmGC, and the number of tests left where a fact holds. Each rule was removed once to see its test fail.
- Random programs over four variables with nested conditions, loops, branches and exceptions, both backends compared:
  105,000 calls, no difference. The generator found each of eight planted mistakes. It is not part of the PR.
