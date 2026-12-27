---
id: 10144
title: "Variables of numbers declared without a value: `var i; for (i = 0; …)`"
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: s
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
related: [7687, 9074, 9099, 9173, 10125]
assignee: "ttraenkler/npm-speed"
# 2026-12-27: `lowerUninitializedVar` binds such a local as one with an initializer. The rule itself is in
# `src/ir/dynamic/source-dynamic-locals.ts`.
loc-budget-allow:
  - src/ir/from-ast.ts
---

# Variables of numbers declared without a value

## Problem

`var i; for (i = 0; i < list.length; i++) …` takes 6 to 12 times as long as `for (var i = 0; …)` (functions over 100
elements, 2026-12-27, main 49da0005d with 10125). `var i;` starts as `undefined`, so `i` is the dynamic value for all
of its life: each comparison and each step goes through the general operators, and no loop pass knows an index.

129 of 368 `for` loops in the entry files of the 64 npm packages with sample calls are written so (big.js, bignumber.js,
decimal.js, pako and others).

Programs with sealed constructors already type such locals (9099), by facts that exist only there.

## Implementation Plan

- `source-dynamic-locals.ts`: a local without an initializer holds numbers where
  - `object-flow/first-store.ts` (9099) proves that each read comes after a store,
  - no store is of another type (`storeRetypes`, 8391) and none is the dynamic value, the same questions as for a local
    created with a number, in the same fixpoint.
- `lowerUninitializedVar` (`from-ast.ts`) binds it with `bindLocalName`, as if it were created with a zero that no read
  finds. Programs with sealed constructors keep what 9099 gives them.
- `isStoredBeforeRead` takes the names from `identifierIndex`, and the index of names that `source-index.ts` built for
  it goes away.
- **Quality criterion:** no second rule about stores or reads, and no new module.

A test of this found a fault that main has for `var x = 0`, too: `each(function (k) { var x = 0; x = k; … })` did not
compile ("assignment to "x" (f64) got dynamic"), where `each` is also called with a function that writes its parameter.
The lowering takes a parameter's type from the recorded form of the function (9173), and the analysis took it from the
annotations. Both now ask the record.

## Result (2026-12-27, Node 25.9, main 49da0005d against the change)

ns per call over 100 elements:

| Loop | main | change | `for (var i = 0; …)` |
| --- | --- | --- | --- |
| count the spaces of a text | 986 | 121 | 128 |
| find a number in a list | 1804 | 1085 | 1057 |
| sum of a list | 1678 | 1069 | 1055 |

npm packages (24 built, 8 differ): the 14 sample calls of those 8 take 1.02 times less on geometric average, from 1.07
(clsx, big.js) to 0.98 (bignumber.js, within the noise of single calls). bignumber.js is 11.6 kB smaller, pako 7.8 kB,
decimal.js 7.4 kB, base64-js 2.8 kB.

A review with fresh context ran about 1,350 programs against Node and found no wrong result. It found that a variable
declared before the one it takes its value from stayed dynamic: the question about the stores was a question of the
fixpoint, although a "yes" of it takes a "yes" of another away. It is remembered outside of the fixpoint now.

30 related test files: the same tests fail as on main. test262 was not run locally.

What is left: `i = list.length` stores a value that nothing proves to be a number, so the many loops that count down
stay as they are, also with `var i = list.length`.
