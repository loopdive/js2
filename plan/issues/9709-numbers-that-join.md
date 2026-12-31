---
id: 9709
title: "Numbers that can be undefined stay numbers in conditionals, `&&`, `||`, `??` and settings"
status: done
created: 2026-12-26
updated: 2026-12-31
completed: 2026-12-31
priority: high
horizon: m
complexity: M
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [9702, 9690, 9400, 9045]
assignee: "ttraenkler/claude-octane"
# 2026-12-31: ten lines where the strict comparison and the conditional ask the new modules; the logic itself is in them.
loc-budget-allow:
  - src/ir/from-ast.ts
---

# Numbers that can be undefined stay numbers in conditionals, `&&`, `||`, `??` and settings

## Problem

In box2d's hottest function, `o = o < t ? o : t` joins two numbers of which each can be undefined. The arms met as dynamic
values, so each run made a boxed number and took it apart again. The same held for `&&`, `||` and `??`, for the properties that a
program uses as settings (`Settings.linearSlop`, [9690](9690-properties-in-globals.md)), for `x === undefined`, and for `parseInt` of a
number, which wrote the number as text and read that.

## Implementation Plan

1. `joinArms` (`src/ir/dynamic/conditional-carrier-join.ts`) joins the two arms of `? :` and of the short-circuiting operators. Where the
   facts name a storage for the result (`joinStorage` in `sealed-locals.ts`), each arm converts into that content and the result is known
   as it. It replaces `emitLogicalSelect` and the join in `lowerConditionalBranches`. Arms that return a call stay as they were: strict code
   gives up its frame for such a call (§15.10), so nothing can convert the result.
2. The home of a kept property of which each read finds a number is an f64 (`KeptHome` in `kept-properties.ts`).
3. `absenceTest` (`sealed-values.ts`): `=== undefined` and `=== null` ask the content.
4. `parseInt` of an integer below 1e21, without a radix or with 10, is that integer (`realm-static-call.ts`).
5. The length of a growing array (#9400) is read as an i32 and no longer goes through f64 and back, and its rare path is two
   instructions instead of all of ToUint32. DeltaBlue had become 7 to 11 % slower by that.

Code quality: one join for all four forms; the contents are those that variables, fields and parameters have already.

## Result

2026-12-26, minimum of 4 rounds of 60 runs beside each other: box2d 9.6 -> 7.8 ms per run (V8 5.2). DeltaBlue 0.200 -> 0.186 ms at the
head of PR 9315. Crypto, Splay and RayTrace stay as they were.

Checks: `tests/issue-9709-numbers-that-join.test.ts`; 353 random programs of `tests/helpers/random-join-program.ts` agree with Node.

Not in here, and the same on main: `var c = 1; if (a) c = c.x;` ends the program (a dynamic value in a variable that the checker calls a
number), and `parseInt` of a text with more than 20 digits can be off in the last place.

## On main

The figures above are from 2026-12-26, on branches that never landed by themselves. The change came to main together with
[9658](9658-names-of-one-run.md), which has the figures of 2026-12-31.
