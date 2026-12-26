---
id: 9502
title: "Prepared path: a switch over integers that lie far apart asks tables instead of every case"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
related: [7763, 9296]
---

# #9502: tables for switches over a wide span

## Problem

A `switch` over integer literals becomes a jump table only where all its tests lie within a span of 128 (#7763). TypeScript's
syntax kinds span about 400 numbers and its scanner's characters reach 65,279. There, a value of unknown type is compared
case by case, and each comparison unpacks the number again: 40 times in `canHaveJSDoc`, which alone takes 2 % of the time
of scanning, parsing and binding (profile of 2026-12-25). A number of known type is compared with each case as a double.

## Implementation Plan

| Module | Change |
|---|---|
| `src/ir/core/switch-table.ts` | `i32SwitchTables` splits the tests into dense runs. It replaces `denseI32SwitchRange`, whose span is one run |
| `src/ir/lowering/control-flow-instructions.ts` | `askTable` emits one run: a jump table, or one comparison |
| `src/ir/control-flow/switch-dispatch.ts` | the value becomes an i32 once, wherever all tests are 32-bit integers |

- A switch that had one table keeps it.
- A double of known type becomes an i32 only on the Prepared lane and from five clauses on, so the number switches of other lanes keep
  their bytes. A string switch with more than 128 cases gets one table there too, instead of a chain.
- `exactKey` holds the conversion that a value of unknown type and a double share.

Acceptance: `tests/issue-9502-sparse-switch-tables.test.ts` agrees with node, the answers of TypeScript's scanner, parser
and binder stay the same, and Acorn and Octane do not get slower. Code quality: the split into runs is one pure function
that both the selection of the missing value and the lowering ask.

## Result

2026-12-25, 4-core cloud box, Node 25.9.

| | main | this change |
|---|--:|--:|
| TypeScript 5.9.3 scan, parse, bind: best round of each of six runs, `954f8c6c3a` | 1151 to 1227 ms, median 1190 | 1042 to 1066 ms, median 1054 |
| its module | 6,969,323 bytes | 6,945,684 bytes |
| Acorn, both backends (`pnpm run check:speed`, main `954f8c6c3a`) | 1.00 | 1.00 |
| Octane deltablue | 1.00 | 1.03 |
| the other five Octane programs | | same code |

The limit of five clauses for a double of known type (`WORTH_A_KEY`) is a guess, not a measurement.
