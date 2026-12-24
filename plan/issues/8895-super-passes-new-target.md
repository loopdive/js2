---
id: 8895
title: "Prepared IR path: classes with `extends` in a program that reads `new.target`"
status: done
completed: 2026-12-24
assignee: ttraenkler/claude-node-path
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: implementation
area: ir
language_feature: classes
goal: node-compatibility
sprint: current
parent: 8802
related: [8167, 7844, 8441, 8471, 8593]
---

# #8895 — `extends` in a program that reads `new.target`

## Problem

```js
class A { constructor() { this.t = new.target; } }
class B extends A {}
new B();   // refused: is in a program that reads `new.target`, which `super(…)` does not pass on yet (#8167)
```

One `new.target` anywhere refuses every class with a heritage. It is cause 5 of [#8802](8802-node-lib-census-and-loader.md)
and the first refusal of Node's whole `path` program: `internal/util` reads one in `deprecate`, and `primordials` has
`class SafeMap extends Map`.

## Implementation Plan

Measured on main 93444e9a1c, 2026-12-24: with the refusal taken out, 5 of 10 small programs already answer as Node
does. #8441, #8471 and #8593 made `super(…)` hand new.target to the parent's [[Construct]] since. The other five fail
validation: a derived constructor that reads `new.target` itself has two parameters for it, the leading one of #7844
and the one in its frame (#8167), and its trampoline fills the frame alone.

1. `src/ir/classes/derived-constructors.ts`: the frame's entry takes the scope name `new.target`, the one every read
   and every arrow's capture asks for. Its own name for the same value goes away.
2. `src/ir/functions/this-binding.ts`: `newTargetParameter` answers no for a derived constructor; the frame has it. So
   `enterClosure`, which takes the record for a function expression, asks whether the closure is a constructor.
3. `src/ir/classes/prepared-class-refusals.ts`: the refusal and its walk over every source go.

Acceptance: a chain of classes sees what Node sees, for explicit, implicit, nested, function and built-in heritages,
arrows and `Reflect.construct`; no test262 file lost; the byte rows of `scripts/prepared-byte-identity.mts` unchanged.
Quality: one scope name and one parameter for one value, no new branch in the lowering.

## Result

A review with fresh context ran 67 programs: 61 agree with Node, 6 are refused or stop by name, none answers wrongly.
Its five remarks on structure and comments are fixed.

Main 93444e9a1c against this branch, 2026-12-24, Prepared path, standalone:

- 135 test262 files (every file with `new.target` next to `extends` or `super`, and 120 drawn from those with
  `extends`), `prepared-census.mts --harness real`: 79 pass to 81, none lost. Two more get past the refusal:
  `staging/sm/class/superCallBaseInvoked.js` stops at a heritage that is a proxy, `staging/sm/Reflect/construct.js` ran
  into the census's 60 seconds.
- `scripts/prepared-byte-identity.mts`: the 805 rows are the same.
- Node's `path` program now stops at the next cause of #8802, a class that a function reads before its definition
  (`SystemError`, #7842).
