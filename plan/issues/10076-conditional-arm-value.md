---
id: 10076
title: "Prepared path: the second arm of a conditional keeps its value after a boolean first arm"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bug
area: compiler
goal: ir-full-coverage
related: [8384, 9707]
---

# #10076: the second arm of a conditional keeps its value

## Problem

`c ? false : a || "text"` answered `true` instead of `"text"`. TypeScript's `maybeMappedType` has this shape, so its checker
threw on `interface C { }` followed by `C();`: 5 of the first 1,881 of TypeScript's own compiler tests, all of the failures that
Node does not have, too (run of 2026-12-27 on main c81924d3a).

`lowerConditional` gives the type of the first arm to the second arm as a hint. An i32 hint tells `&&` and `||` that only the
truth of the value is asked for (`lowerShortCircuit`, `booleanPosition`), so the text became `true`.

## Implementation Plan

- `src/ir/dynamic/conditional-carrier-join.ts`: `armHint` gives the second arm no i32 hint, `lowerConditional` asks it. The arms join as before: on i32 where both are
  boolean, else on the carrier (`joinsOnCarrier`).
- No new module and no new predicate; nothing to remove at this place.

## Acceptance criteria

- `tests/issue-10076-conditional-arm-value.test.ts` agrees with Node.
- The 805 programs of `scripts/prepared-byte-identity.mts` keep their bytes.

## Result

Both hold (2026-12-27).
