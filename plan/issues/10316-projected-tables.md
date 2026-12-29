---
id: 10316
title: "Read a column of a private literal table with one bounded index"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: high
reasoning_effort: medium
feasibility: medium
task_type: performance
area: compiler
goal: performance
related: [8886, 10313]
---

## Problem

The inner loop still needs two dynamic property accesses for a number in a
row of a private literal table. The program can often prove the row index
is in range and that the table and all its rows stay private.

## Implementation Plan

Prove each use at module scope and project the requested numeric columns
into number buffers. Keep initialization checks and evaluation of the key.
Check escapes, mutations, holes and prototype effects on both backends.
Compare the same inputs with the parent revision and V8.

The resulting loop still converts a floating-point sum to an integer on
each iteration of a masked access. Try checking the invariant offset along
with the bound using the existing checked loop copies. Retain the general
version and require the range trial to show an additional saving.

## Results

The source analysis checks every occurrence of the module-private name.
It keeps the original read when a row might escape, when the key is not
bounded or when any row lacks the requested cell. A constant column still
evaluates its key. The integer trial checks both the bound and the offset
by bit equality, then replaces operands only in the checked copy. The
other copy still handles fractions, negative zero and large inputs.

Using the two loops and five-run method from 10313, compare 28899fdf33
and this change in the same processes. Median CPU ns per iteration on
Darwin arm64 and Node 24.24.0, with a JS checksum check for every call.

| Loop | V8 JS | WasmGC before → after | Linear before → after |
| --- | ---: | ---: | ---: |
| Nested arrays | 1.33 | 7.31 → 1.08 | 8.65 → 1.06 |
| One-unit strings | 1.40 | 10.19 → 1.02 | 9.54 → 0.98 |

The checked numeric loop now has an integer add and mask followed by
one buffer load. All the strings have a first code unit of length one,
so this loop needs no load. Module sizes fell from 51580 to 412 bytes
and from 71280 to 11209 bytes respectively. The color-name and
eslint-visitor-keys modules were byte-identical to their parent builds.
Their dynamic property lookups remain slower than JS.

Both backends pass the new tests. The earlier dense-element test now
includes a store so that its read still tests dynamic dispatch. The
checked-loop suite and the targeted number-buffer cases also passed.
The inherited getter case uses the ordinary function-body harness.
A getter literal in the exported entry itself fails to dispatch on
266497c7d0 as well as this branch and remains outside this change.
