---
id: 8672
title: "Compact records slow a small loop of `this.x` reads by about 20 %"
status: ready
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
sprint: current
parent: 7682
related: [7983, 7981, 8017, 8658]
---

# Compact records slow a small loop of `this.x` reads by about 20 %

## Problem

A compact record (7983) keeps the properties of a small object in fields of its own instead of a map with descriptors.
It saves memory and made Acorn's self-parse about 5 % faster. A read of such an object looks its key up among the
record's keys.

A program with fewer than 128 distinct property writes has no receiver layout (7981), so each `this.x` takes that
lookup. There it is slower than the map it replaced.

Measured on 2026-12-23, main `8543235393`: a constructor with 4 fields, 9 more properties on the prototype, a loop with
8 reads of `this.x` per step, 3.8 million reads in all. Median and best of 11 calls in one process.

| Build | Median | Best |
| --- | ---: | ---: |
| `this` as an argument, compact records (main) | 60 ms | 56 ms |
| `this` as an argument, compact records switched off | 51 ms | 44 ms |
| `this` in a global variable, so no compact records | 51 ms | 47 ms |

The same loop with 130 properties on the prototype has a receiver layout. There compact records cost nothing (best of
39 ms with and without them).

The machine had other work. A second round in another order gave the same ranking for the best times of the first and
the last row's program, but higher values.

## Implementation Plan

1. **Find what costs.** Count per read, in the loop above: reads of own fields by their position in the record, misses
   that go on to the prototype (`absentOnParents`), and reads that materialize the map. Run the loop with own reads
   alone and with inherited reads alone. The record's lookup compares keys one after the other, so a late field and a
   miss should cost most. This is a guess until counted.
2. **Choose the cure by that count.** In this order of preference:
   - a cheaper lookup in `compact-record-access.ts` or `compact-record-reads.ts`, which every program gets;
   - the receiver layout for smaller programs, where the reads per site pay for it (`MIN_PROTOTYPE_SIZE` in
     `native-realm.ts`), measured against its bytes;
   - no compact record at an allocation site whose class reads far more than it allocates (`compact-record-sites.ts`
     already chooses per site).
3. Change one place. No second record form and no test for a program's name or size alone.

## Acceptance criteria

1. The loop above is not slower than with compact records switched off, beyond the noise, over at least 5 processes.
2. Allocation and retained memory of 7983's selected constructor stay as they are.
3. Acorn's self-parse is not slower. Session B measures it.
4. `issue-7983` and the tests of its follow-ups pass. Sizes of six programs before and after are in the PR.
5. Code quality: the cure extends an existing module and adds no branch for one program.
