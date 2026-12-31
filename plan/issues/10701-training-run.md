---
id: 10701
title: "Order the code of a Wasm module by a training run (`--train`)"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
feasibility: medium
reasoning_effort: medium
task_type: performance
area: emit
language_feature: none
goal: performance
related: [8428, 8430, 8461, 8603, 8977, 10287]
---

# #10701 — A training run orders the code

## Problem

TypeScript's scanner, parser and binder, compiled with js2, take three times as long as on V8. Cachegrind (32 KB
instruction cache, one input, per round) counts 13.3 million misses of the instruction cache for js2 and 2.3 million
for V8. V8 watches the program and keeps the code together that runs. js2 only has rules about the code itself: of
56 million branches of two inputs, they name the usual side of 16 million, name the wrong side of 6 million, and say
nothing about 26 million that nearly always go one way.

The parts to do better are on main since issues 8428 and 8430: `applyWasmBranchProfile` gives hints, moves arms that
never ran out of their function and copies small functions to the calls that run often. But only a test file could make
such a profile, so no user had it.

## Implementation Plan

- `src/emit/branch-counts.ts`: runs a copy of the module with counters. `src/emit/branch-training.ts`: makes the profile
  from them. Both move out of `tests/dogfood/wasmgc-cold-if.ts`, which imports them. The encoder of the compiler
  replaces the test file's own LEB128 code, and three positional flags become named ones.
- `train` in `OptimizeOptions` and `CompileOptions`: a function that gets the exports. The optimizer keeps the names of
  the functions until the profile is applied. A failed run is a warning, and the ordinary module is written.
- `--train <file>` on the command line. The file's default export gets the program's exports, wrapped, so that they take
  strings and objects.
- With a source map the code stays in its place, and only hints are added.
- Acceptance: same answers with and without; the branch that the sample never takes still works; modules without the
  option keep their bytes; the shared code exists once.

## Result on 2026-12-31

TypeScript 5.9.3, scan, parse and bind of six inputs, on main c3ff185da4, Node 25.9 (V8 14.1), Xeon at 2.8 GHz. Sum of
the inputs' lower quartiles in ms, 12 rounds in turns in one process. All builds give the same answers as Node.

| Build | All inputs | Bytes |
| --- | ---: | ---: |
| wasm-opt -O3, as the command line builds | 666 | 5,264,880 |
| trained on the largest input | 581 | 5,590,547 |
| trained on two small inputs, a sixth of the time | 611 | 5,415,856 |

Inputs that the training run did not see gain 10 to 13 %, except the one that only scans, which stays the same. Training takes 5 to 10 s here.

What did not help: more of the static rules for WasmGC (694 to 708 against 695 ms), and versions of tests by the type
that usually comes first (`typedBranches`, 590 against 588 ms), so `--train` leaves them out.
