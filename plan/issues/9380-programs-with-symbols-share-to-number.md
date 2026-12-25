---
id: 9380
title: "A program that holds Symbols shares ToNumber's rare kinds too"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
horizon: s
feasibility: easy
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
related: [7777, 8881, 9366]
---

# Programs with Symbols write ToNumber out at every site

A site that converts an untyped value to a Number tests for a Number and calls one shared function for every other kind (#8881),
except in a program that holds Symbols: there each site writes out all kinds. The realm's console and iteration hold Symbols, so
that is every program that prints an object. `inColumns` of the console library alone had 232 tests for a Number.

## Implementation Plan

Remove the exception in `conversionBuilders` (`src/ir/program/dynamic-value-chains.ts`). The shared function is written with the same
builders as a site, so it has the Symbol's TypeError and `@@toPrimitive` already. Nothing in #8881 or the code depends on the
exception.

## Result

2026-12-25 against `f7fb04cf8`, Node 22, `ir: true`:

| Program | before | after |
|---|---|---|
| prints an object and a Map at run time, optimized | 748,788 | 678,463 |
| the same, not optimized | 914,648 | 841,950 |
| arithmetic on untyped values and a Symbol, optimized | 146,905 | 140,956 |

A few small programs grow by 24 bytes, where one function costs more than the arms it replaces.

A loop over Numbers in a program with a Symbol has the same bytes in both. Loops over texts take 10 to 11 ms (before: 8 to 10 ms) for
300,000 passes, and over objects 13 to 16 ms (before: 16 ms); the runs vary that much. The 805 proving programs keep their bytes.

A review compared 45 operands at 27 sites, and every ordered pair of them, on both trees and with Node: 3,240 equal results.

## Acceptance criteria

- [x] One test for a Number and one call at a site, with and without Symbols: `tests/issue-8881-number-test-alone.test.ts`
- [x] Node's answers for every pair of kinds, Symbols and `@@toPrimitive` included: the same file
