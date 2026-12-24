---
id: 8981
title: "Octane mandreel does not compile: three slow walks, repeated functions and one eval"
status: done
created: 2026-12-24
completed: 2026-12-24
priority: high
feasibility: easy
reasoning_effort: medium
task_type: performance
area: compiler
goal: standalone-mode
sprint: current
related: [4431, 4432, 8372]
---

# #8981 — Three walks make a large source compile for minutes

## Problem

Octane's mandreel (5 MB, 1.47 million AST nodes) did not compile in 280 s on the Prepared path. Tick profiles of the
first 100 s (main `e21fcb2a5` with PR 8830, node 22.24, 2026-12-24) and a profiler attached later
name three causes:

1. **Early errors, 71 % of the ticks.** `isStrictMode` stores an answer for every node in a `WeakMap` (#4431). V8
   hashes the keys of a `WeakMap` to 21 bits, so beyond about two million entries every `set` probes most of the table.
   The compiler parses the source more than once: the first walk over its nodes takes 1.1 s, the second 40.6 s.
2. **`Object.create(null)` proof, about half of the ticks after that.** Each unit starts by refreshing a snapshot of
   every node of the program (#8372), although the program has no such call.
3. **`verifyEmissionSchedule`** compares every pair of instructions with an effect in a block. Mandreel's start-up code is
   one block of its data; the check alone ran for minutes.

## Implementation Plan

- `src/compiler/early-errors/predicates.ts`: one helper `rememberChain` stores the answer of a walk at every
  eighth ancestor and at the function or file where the walk ended, never at the node asked about. It replaces the same
  loop in four predicates. A walk ends after about eight steps, and a long list adds nothing per element.
- `src/frontend/builtins/prepare-object-create.ts`: a program without an admitted call gets one resolver that always
  answers `undefined`, and no snapshot.
- `src/ir/analysis/effects.ts`: with the earliest execution point of all later instructions at hand, the check of one
  instruction ends where none of them can run before it. A block in program order costs one look per instruction.
- `benchmarks/octane/driver.mjs`: mandreel declares twelve functions twice, which only a script may do; the driver is a
  module. It leaves out the replaced ones.
- `src/ir/eval/eval-call-lowering.ts`: mandreel has an `eval` of a run-time text that its benchmark never reaches. It
  stopped the whole function; now the program stops at the call, and only for a String.
- Quality criterion: no second cache shape, no new state.

## Result
Node 22.24, 2026-12-24, shared cloud machine with four cores.

- `isStrictMode` over mandreel's second parse: 40.6 s before, 1.3 s after; the first parse stays at about 1.3 s.
- 35.7 million answers of the four predicates over 1,500 generated programs, asked in random order, equal the old ones.
- 40,000 generated schedules give the same violations as the old check.
- Mandreel (5 MB of source) compiles in 11 minutes, where it used to run out of time, into 17.4 MB of Wasm. It runs:
  21 to 29 s per run, far slower than V8. 39 % of that goes into finding its global variables by name.
- Its driver declared twelve functions twice, legal in a script and an error in the module the harness makes of it. The
  driver now leaves out the replaced ones.
- A function with `eval(text)` of a text made at run time stopped at its start, also where the call was never reached.
  It now stops at the call, and only for a String.
