---
id: 8508
title: "A binding that a later store gives another type has no storage on the Prepared path"
status: done
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: s
feasibility: medium
task_type: bugfix
area: ir
goal: ir-full-coverage
sprint: current
related: [7354, 7687, 7831, 8049, 8391, 8413, 8466, 8503]
assignee: "ttraenkler/session-e"
---

# `let arg = "x"; arg = 1;`

```js
let arg = "x";
arg = 1; // module binding arg has no exact typed storage: unsupported
function f() {
  let o = { a: 1 };
  o = 2; // assignment to "o" got f64
  return o;
}
```

At the top level one such `let` refused the whole program. A top-level `var` already worked: it holds the dynamic value
where a store needs it. In a function #8391 widened a local created with a primitive; one created with an object or a
function still ended at the run-time abort. A top-level `const n = o.a` refused as well
("initializer is dynamic but its global is f64"): the checker types `o.a` a number, the program computes it dynamically.

## Implementation Plan

### Target structure

- Top level (`src/ir/modules/module-binding-script-var-home.ts`): a `let` or `const` whose type has a typed storage (number,
  boolean, string) asks the question a `var` asks, whether one of its stores may hold the dynamic value or another type
  (`storesDynamic`). The provenance walk behind it now counts the first value as a store. One of any other type, a Map
  (#8413) too, has the dynamic home. `holdsUntypedValue`, a second classifier of the first value with a special case for
  method calls, goes. A write to a `const` throws (#8466), so its first value is its only store.
- `src/ir/modules/module-bindings.ts`: the refusal of a store of another type and the string storage ask the same home.
- In a function (`src/ir/dynamic/source-dynamic-locals.ts`): `storeRetypes` (#8391, in
  `src/ir/modules/heterogeneous-module-bindings.ts`) asks its question for a first value of any JavaScript type, no
  longer only a primitive.

### Acceptance criteria

- `tests/issue-8508-binding-stored-other-type.test.ts` agrees with node.
- A binding whose stores have one type keeps its `f64` or `i32` storage (pinned in the same test).
- JS-environment output is byte-identical.
- Quality: one rule for `let`, `const` and `var` at the top level; no second classifier.

## Result

Measured on 2026-12-22 against main 37b130ef64 (which has #8391), comparing the compiled program's answer with node's:

- 102 small programs with a top-level `let` or `const`: 99 agree (31 before).
- 162 functions that store a value of one type into a local of another (every pair of the common kinds of value): 146 agree (126 before).

Measured on main 71ede5c91a (which has #8413): 184 small programs with a top-level `const` or `let` and one of 92 kinds of
first value: 156 agree (122 before).

No program that agreed before differs now. The JS-environment and standalone output of the ordinary pipeline is
byte-identical for 263 programs (20d510a86c against 71ede5c91a).

Test262, 1,124 files, 20d510a86c against 71ede5c91a: 613 pass on both sides, none lost, none gained. Only 2 of 652 compared
programs change in size, so test262 hardly has a retyped binding: the evidence for those is this issue's test, which takes
every pair of eight kinds of value, and the small programs. Neighbouring tests, 34 files: the same 48 of 1,138 rows fail
before and after.

Still refused, each for its own cause:

- a local created with a number and assigned a member the checker types a number, where the program computes it
  dynamically (`let v = 1; v = O.a`): the checker's type is no evidence for the join (#7687);
- an object literal's local that only takes objects or `null` keeps its own representation, and `typeof` of it refuses
  (#8492);
- a class expression's binding that is assigned again (#7842);
- a bigint literal at the top level.
