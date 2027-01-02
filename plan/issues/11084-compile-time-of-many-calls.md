---
id: 11084
title: "Octane: Mandreel's compile takes the square of its size"
status: done
sprint: current
completed: 2027-01-02
created: 2027-01-02
updated: 2027-01-02
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: codegen
goal: performance
related: [874, 8538, 11080]
---

# Octane: Mandreel's compile takes the square of its size

The website shows a time limit in place of Mandreel's figure. Its source has 5 MB, 1,212 functions and a few names that
are used tens of thousands of times. On main 7346343a1 its compile did not end within 48 minutes here (2 January 2027,
4 cores beside other builds). Profiles of the running compile showed four causes, one behind the other:

1. `countRealmSites` (`src/ir/realm/realm-entry.ts`) lists the calls of each name and made a new list for each call.
2. `{ ...ast, diagnostics }` reads the analysis' lazy properties, so the types of the whole program were worked out for a
   copy that only changes diagnostics, and again later.
3. `localOf` (`src/ir/analysis/object-flow/locals.ts`) went through all uses of a name in the file for each variable of
   that name.
4. `FixedParts` (`src/ir/packed/fixed-parts.ts`) remembers the number of each instruction in a WeakMap. V8 tells the keys
   apart by 21 bits: past 2 million keys a store takes 80 µs and not 1. It was 75 % of the time at that point.

## Implementation Plan

- `src/shared/contracts/list-under.ts`: the one function that adds to a list in a map, in place. It replaces seven copies of itself
  and the lists that were copied for each item of a program.
- `withDiagnostics` (`src/checker/index.ts`) changes the diagnostics of an analysis and keeps the rest lazy.
- `usesByName` in `locals.ts` finds the uses of a name once per file and checker. It takes the place of the class
  `Locals`, so both callers share it.
- `FixedParts` starts a new WeakMap after a million instructions. A forgotten instruction is read again and has the same
  number.
- Acceptance: the same modules come out, and each of the four grows with the program.

## Result

On the same busy machine the compile is through lowering after about 7 minutes and in the optimizer after 12. On main it
was still in step 1 after 48. It is not finished within the 10 minutes that the benchmark gives a program, so Mandreel's
row stays open: the rest is no single step but the optimizer's work on 1,212 functions, with half of the time in the
garbage collector at 8 GB.

Richards, DeltaBlue, RayTrace and Splay compile to the same bytes as on main.

Test: `tests/issue-11084-compile-time-of-many-calls.test.ts`. Before, the 100,000 calls took 43 s and three million
instructions 43 s; now under 1 s and 4 s.

Left open: about 45 places write the get, push or set of `listUnder` out, and seven still copy lists that stay short
(`src/emit/binary.ts`, `src/checker/node-library.ts` and others).
