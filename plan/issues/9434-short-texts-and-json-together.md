---
id: 9434
title: "Texts built from pieces and JSON of plain data on main together"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: high
horizon: s
feasibility: easy
task_type: performance
area: runtime
goal: ir-full-coverage
sprint: current
related: [8635, 9213, 9239, 9418]
---

# Texts built from pieces and JSON of plain data on main together

## Problem

PRs 9100 (#9213) and 9126 (#9239, contains 9100) conflict with main, and they were left out of the train of #9418 for two reasons: a benchmark
showed slower appends, and a program on a compiled library (#8635) did not build with the JSON writer.

## Implementation Plan

- Merge 9126 unchanged into a branch and resolve in the merge commit. Joined short texts keep both: the shared buffer of #9213, on main's
  strings that hold their hash.
- The JSON writer calls the number formatter. A program that formats no number itself reserves none, but the library it is built on has one:
  `numberToStringFunction` answers either.

Quality: one place knows the formatter's key.

## Result

Appending 10,000 times, fastest of 40, Node 25.9, wasm-opt level 4, 2026-12-25, the train of #9418 without and with this change:

| Program | without | with |
| --- | --- | --- |
| `s = s + "hello world!!!!"`, never read | 0.036 ms | 0.138 ms |
| the same, one character read at the end | 0.260 ms | 0.214 ms |
| `s = s + "abcde"`, never read | 0.037 ms | 0.075 ms |
| the same, one character read at the end | 0.165 ms | 0.091 ms |
| `s += "word" + i + ";"`, read | 1.15 ms | 0.39 ms |

The work moves from the first read to the append and gets smaller. Only a text whose characters nobody reads gets slower.

`tests/issue-7354-str2c-formatter-census.test.ts` was red on main, because it still named the formatter's `trap` function, which main dropped.

The merge queue stopped the first attempt at the counter of repaired types (`check:stack-balance`, 1,252 against 1,244): the helper that joins
several texts is too large to be inlined now, so four calls per example hand it their constants directly. The repair pass cast each of them from
the flat text to its declared supertype, which needs no cast. Arguments now follow the rule that assignments to locals already followed
(`isDeclaredRefSubtypeAssignable`), and the counter falls to 300. The walk over the arguments
loses 34 lines that computed `argOffset += delta` in three branches.

Main compiled no realm library any more since #8781: a library serves every entry of the runtime, also `js.object.create-realm`, which it never
calls. It needs no copies of the realm then (`tests/issue-8635-program-on-compiled-library.test.ts`).
