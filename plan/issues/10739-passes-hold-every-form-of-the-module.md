---
id: 10739
title: "The passes over a finished module keep every form of its code in memory"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
feasibility: medium
reasoning_effort: medium
task_type: performance
area: compiler
goal: npm-library-support
related: [9923, 10007, 10711, 10727]
---

# Give up the code before a pass once the pass is done

## Problem

webpack's compile makes its module whole since #10727 (minute 44 to 47) and is then killed for lack of memory in the
passes over that module (`finalizeInternalGcProgram`): 13 GB for the process, 6.5 GB of it live objects and 2 GB number
columns (2026-12-31, two runs).

The passes share one table of what the code contains (`src/wasm/physical/code-columns.ts`, #9923). It has the lists it
was read from, so it keeps every form of the code alive: the emitted one, the one with the internal carriers, and the one
with the invocation context in parameters. These are the three largest entries of the sampled heap below `runPasses`
(628, 267 and 852 MB). lodash's table has 719,030 rows after the first pass and 1,530,196 after the second, though the
program has only half as many.

A second, smaller holder: `constructorSelectors` asks for the contents of every function of the program and, unlike the
other walks over all functions (#10711), never lets the answers go.

## Implementation Plan

- `code-columns.ts`: `forgetMuchCode()` gives up the table if it has at least a million rows. A small program keeps it,
  because the next pass asks for some of the same code again. Same shape and name as `forgetManyAnswers` (#10711).
- `internal-gc-carriers.ts`: call it where the pass before wrote most of the code anew: behind the invocation context,
  before the steps in columns, and where the code is packed for good.
- `regexp-literal-support.ts`: `constructorSelectors` calls `forgetManyAnswers()` between two functions. Its check of one
  call moves to `selectorOf`; whether the target is the genuine constructor is now asked for all calls of a function
  before their selectors, so a function with both faults is refused with the other message.

### Acceptance criteria

- The emitted bytes stay the same.
- After the call the table no longer holds the code that was asked about before; a small program still has its table.
- Quality: no new state and no second way to forget.

## Result

lodash (1.5 million rows), live after a forced collection, in MB:

| At | Objects before | Objects after | Buffers before | Buffers after |
|---|---|---|---|---|
| after the invocation context | 677 | 565 | 186 | 52 |
| before the steps in columns | 583 | 567 | 157 | 41 |
| behind them | 608 | 582 | 215 | 69 |

The figures come from a trial that forgot at the places in the table, whatever the number of rows. What lands forgets
only from a million rows on, for lodash once: after the invocation context, where most is gained. webpack has about seven
times as many rows and gets there again. A test covers the function; that the passes call it is covered by these
measurements only.

The bytes of lodash and of the 805 programs of `scripts/prepared-byte-identity.mts` are the same as before. lodash takes
84.3 and 83.5 s before, 84.9 and 84.7 s after (two compiles at a time, in turns).

Holding fewer forms in the variables of the passes themselves was tried too: it saves 7 MB for lodash and was left out.
