---
id: 7718
title: "IR cleanup: route the remaining boxConcreteToDynamic sites through the shared carrier rule"
status: ready
sprint: current
created: 2026-12-03
updated: 2026-12-03
priority: medium
horizon: m
feasibility: medium
reasoning_effort: high
task_type: refactor
area: ir
goal: ir-full-coverage
depends_on: [7716]
related: [7716, 7354, 7686]
---

# #7718 — One carrier rule for every "put this value on the dynamic carrier" site

## Problem

`src/ir/from-ast.ts` has two ways to put a concrete value on the dynamic carrier:

- `boxConcreteToDynamic`, a private function in `from-ast.ts`. It handles strings, numbers, Booleans and Prepared
  object literals, but not closures.
- `storedCarrierValue` and `carrierOperand` (`src/ir/function-object-lowering.ts`), the shared rule. Off the
  function-object lane it is `boxConcreteToDynamic` itself. On the Prepared lane it also takes a closure's function
  value and a raw externref.

#7716 moved the `||` / `&&` operand join and the proven-dynamic `var` initializer to the shared rule. It also moved
`carrierOperand` next to `storedCarrierValue`, so the comparison, switch and `+` paths, and `dynamicStoreOperand`,
share it. These call sites still make their own choice, and each refuses a closure operand on the Prepared lane where
the shared rule would carry it (count on #7716's branch, 2026-12-03, by `grep -n "boxConcreteToDynamic(" src/ir/from-ast.ts`):

- 4281: wrapper at a return;
- 7493, 8121, 8905: call arguments;
- 9109: the `toDynamic` callback;
- 9179, 11327, 15164: "dynamic, else box";
- 9701: a replacement value;
- 10363, 10395, 10440, 13149: assignment / compound / super right-hand sides;
- 13525;
- 13848: the `?:` arm join (`armOnCarrier`). Lane L7701 owns it (#7686 / #7725 stack): coordinate, don't take it here.

(7592 is the `boxConcrete` host hook that the shared rule itself calls off the function-object lane, so it stays.)

## Implementation Plan

To be written before code, with a measured yield. Measure first: compile the test262 ES5 edition and acorn on the
Prepared path, count the refusals each site produces for a closure or externref operand, and take the sites in order of
yield.

**Target:** each site calls `carrierOperand` or `storedCarrierValue` and keeps its own refusal. In the end
`boxConcreteToDynamic` is reachable only through the `boxConcrete` host hook.

**Code-quality acceptance:** no site keeps a hand-rolled "dynamic, else box" test.

**Byte identity:** off the function-object lane ordinary and gc bytes cannot change, for the same reason as #7716.
