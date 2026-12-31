---
id: 9617
title: "Linear memory: tests that the whole program shows to be needless"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-31
completed: 2026-12-31
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: performance
area: codegen
goal: performance
parent: 9038
related: [8445, 8674, 9024, 9414]
---

# #9617: tests that the whole program shows to be needless

## Problem

On WasmGC the engine tests for null and for the type of an object. On linear memory our code does it, and #8445 leaves
such a test out only where the same function has shown it before. Whatever comes from a parameter, a call, a field or a
global is tested again. Acorn parsing itself (main 42e7ee0b, 2026-12-25, embedded benchmark) runs 31.2 million
conditional branches per parse, 24.0 million of which always go the same way.

Without any test for null, type or bounds, which is wrong, Acorn would be 5 to 8 % faster. That is the most this can
bring.

## Implementation Plan

An analysis of the whole program on the linear backend, after the start has run while compiling (#9024), so that it
begins with the objects that are really there and leaves out the code that only the start needed.

- `program-facts.ts`: the claims about each place, and the functions that rely on them. A claim begins as strong as can
  be, each reference that arrives weakens it, and its readers are lowered again until nothing changes.
- `places.ts`: the names of the places: fields, parameters, results, globals.
- `known.ts`: what is known of a reference, moved out of `local-facts.ts`, and what holds for either of two.
- `first-facts.ts` and `held-references.ts`: where the host enters, and what memory and globals hold then.
- `heap-blocks.ts`: reads which object lies in a block of memory, taken out of `live-heap.ts`, which copies them.
- The lowering of a function is the analysis: it reads and writes the claims where it takes and leaves operands, so
  there is no second description of the operations.
- `evaluated-startup.ts` runs the start as before, then has the code written anew for the module it found. A setup that
  the start has finished counts as empty in the analysis.

A build that does not optimize (#9477) goes without the analysis. So does a program on a library, and a WASI command,
whose start belongs to run time and whose code #9375 keeps while only its data changes.

Acceptance: a test for each kind of place that a record arrives without a test, and that null and a wrong type still
trap; WasmGC output keeps its bytes; Acorn's branches go down by at least 2 million per parse.

## Result

Measured on 2026-12-31 against main c3ff185da4 on an x64 cloud machine with 4 cores, linear memory, fastest run of
several processes in turns:

| Program | main | with the analysis | change |
|---|---|---|---|
| Acorn parses itself | 9.73 ms | 9.46 and 9.60 ms | -1 to -3 % |
| deltablue | 0.200 ms | 0.169 ms | -15 % |
| richards | 0.093 ms | 0.089 ms | -3 % |
| raytrace, crypto, splay, navier-stokes | | | within the noise |

Acorn's conditional branches go down from 21.7 to 19.6 million per parse, its optimized module from 2.59 to 2.55 MB. All
23 programs of the Acorn corpus give the right tree. The six Octane programs keep their bytes on WasmGC.

An optimized build takes longer: Acorn 37.2 instead of 34.6 seconds. In the first version, on main 42e7ee0b, the analysis
looked at each of Acorn's 2,015 functions 1.7 times on average. Other orders (newest first, by index in rounds) took
longer.

Tried and left out: claims about the elements of sequences, about calls of function values, and about what an exception
carries gave no branch in Acorn and nothing in deltablue, splay and raytrace. "This call never comes back" as a fact
saved 0.1 % more branches for twice the time in the compiler.

What stays tested: the slots of receiver layouts, which hold null on purpose for "no such property", and the bounds of
the hash table's probes, for which nothing knows that a table is never empty.

`tests/issue-9617-linear-program-facts.test.ts` runs hand-written programs on both backends. Each rule of the analysis
was broken on purpose, and each time a test failed.

A function is lowered more than once now, so what it adds to the module must be the same each time: the variables of a
loop that gives back memory belong to the loop (`memory-regions.ts`).

Simplified on the way: `live-heap.ts` no longer decodes blocks itself, one function gives a module the state behind its
start, and `isPacked` is there once.
