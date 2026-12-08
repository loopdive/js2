---
id: 7922
title: "Run String.prototype.concat through a value on the Prepared path"
status: done
created: 2026-12-08
updated: 2026-12-08
completed: 2026-12-08
priority: medium
horizon: s
feasibility: easy
sprint: current
goal: ir-full-coverage
parent: 7350
related: [7661, 7693, 7700]
---

# String.prototype.concat on the Prepared path

## Problem

`String.prototype.concat` is no algorithm of the Prepared realm's String.prototype, so a call that reaches it through
a value (`o.concat = String.prototype.concat; o.concat(x)`, `concat.call(1, 2)`) aborts in the realm's built-in
caller. A local IR run of the ES5 scope on 2026-12-08 (main def0b56b) failed 11 of the 19 ES5 concat files there or
at the same abort in module init.

## Implementation Plan

- `src/ir/program/dynamic-string-concat.ts` (new), an algorithm row next to `split`'s and `replace`'s in
  `string-method-algorithms.ts`, behind the shared RequireObjectCoercible: ToString of the receiver into a carrier
  slot, then each argument's ToString appended left to right. A direct call uses its arguments; a call through the
  realm's caller loops over the argument vector (`forEachArgument`, as String.fromCharCode does).
- Reuses `appendText` (`slot-instrs.ts`, join's and the console's accumulator) instead of a new concatenation loop.
- `native-realm-catalog.ts` lists `concat` in `NATIVE_STRING_PROTOTYPE_ALGORITHMS`. As for every native String
  method (`slice`, `indexOf`, …), this also routes a typed `"s".concat(x)` on the function-object lane through the
  realm's current String.prototype method (`primitiveRealmMethodCall`), and a `.concat` member read anywhere holds
  the wrapper family (`callsStringMethods`).
- `slot-instrs.ts` gains `startText` (seed the accumulator with a string), which `emptyText` now uses.

## Acceptance

- `tests/prepared-string-concat.test.ts`: borrowed receivers, conversion order, call/apply with many arguments,
  the null/undefined TypeError and an abrupt conversion, agreeing with Node.
- No pass → not-pass among the ES5 `built-ins/String/` files.

## Result

Local IR runs (standalone, honest oracle) on this branch (base origin/main bc6c8528) against the 2026-12-08 local run
of main def0b56b on the same files:

- 730 ES5 `built-ins/String/` files: 535 → 549 passing, +14 (all `concat`), no pass → not-pass.
- 212 ES5 `built-ins/Array/` files: 149 → 149, no change.

Size: a small program whose only `.concat` calls are on arrays grows from 52,041 to 58,730 bytes, because the name
now holds the wrapper family and adds the String rung at each `.concat` site. A program that already reads any other
native String method name (`slice`, `indexOf`, `split`, …) holds that family already.
