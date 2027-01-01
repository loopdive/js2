---
id: 10868
title: "Large programs: rows per instruction that nothing reads"
status: done
assignee: ttraenkler/npm
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: performance
area: ir
language_feature: compiler-internals
goal: npm-library-support
sprint: current
related: [9997, 10839]
---

# Large programs: rows per instruction that nothing reads

`deriveNativeObjectAccessRequirements` holds a row per object operation and, beside it, a row per "gap": what is not known
about its receiver, key or prototype. In jsdom 30.0.1 the rows take 444 MB while the module is planned (sampled live heap,
main ebb6fe0c19, 2027-01-01). Nothing reads the gaps of this pack. The gaps of the other packs are their own.

The runtime manifest holds a row per use of an intrinsic, with its place: 0.7 GB in the same build. Its readers ask only
which intrinsics are used.

A string literal is one instruction per code unit. Those up to 255 were shared, the others not: 0.3 GB for the Unicode
tables of jsdom.

## Implementation Plan

- `src/ir/program/native-object-access-requirements.ts`: no gaps, and none of the questions asked only for them.
  Three tests lose the lines that named them.
- `src/ir/runtime/manifest.ts`: one use of each intrinsic, the first by file and place, so the manifest stays independent of
  the order in which uses are added. `src/ir/runtime/intrinsic-preparation.ts` hands each use over as it finds it and keeps
  no list of its own.
- `src/runtime/wasmgc/values/string-literal-bodies.ts`: the instructions of all code units are shared, each made when first
  used.

Quality: only removal; one pass over the intrinsics where there were two.

## Test Results

- Byte identity over 805 programs (three targets): all the same.
- Tests of the manifest, of object accesses and of string literals pass.
