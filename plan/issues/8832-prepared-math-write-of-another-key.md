---
id: 8832
title: "Prepared path: replacing Math.random takes the direct call away from every other Math method"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
assignee: ttraenkler/claude-octane
priority: medium
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: math
goal: ir-full-coverage
sprint: current
related: [7350, 7564, 7628, 8511, 8668, 8724]
---

# #8832 — `Math.random = f` takes the direct call away from `Math.sqrt`

## Problem

```js
Math.random = function () { return 0.5; };
function f(n) { var s = 0; for (var i = 0; i < n; i++) s += Math.sqrt(i); return s; }
```

On main c0a2f926dc (standalone, `prepared-program-required`) `f` has no body: `compound assign RHS has no numeric
carrier (got dynamic)`, and the call traps. Without the first line it answers what node does. Octane's `base.js` has this
line, so its benches were thought to lose their direct Math calls by it.

## Cause

`foldsBuiltinMember` (`src/ir/realm/builtin-global-binding.ts`) keeps `X.k` the built-in where no write in the program
may store the key `k` on a realm object, and `X` never escapes as a value. `keepsValue` counted the store target
`Math.random = …` as an escape of `Math`. It hands `Math` to nobody, and the store is already counted by its key
(`memberWrites`).

The old rule had a second effect: beside such a store every other call went through the realm, which runs calls the direct
forms refuse (`Math.hasOwnProperty(k)`, `Math.nope()`, a dead `Math.hypot(…)`, `JSON.stringify(undefined)`).

## Implementation Plan

- `builtin-global-binding.ts`: a store of a dot member is no escape any more; it is recorded per name (`written`). Beside
  one, `X.k` folds only as the callee of an exact Math call.
- `math-method-table.ts`: `isExactMathCallee`, over the existing list `REALM_MATH_ALGORITHMS`: an exact method or `random`,
  no spread, no `?.()`. The shape check is `spelledMathCallee`, which `realmMathPlan` now uses as well.
- `realm-member-writes.ts`: a field of a derived class is a write of its key, because the parent constructor may return any
  object. `definedKey` replaces the inline key read of `keyWriterWrites`.
- Acceptance: exact Math calls fold beside a write of another key; every other call beside such a write compiles as on main;
  every route that replaces `Math.floor` itself still gives node's answer.

## Result (2026-12-23, on main 4457040f2b)

- Only exact Math calls gain. `JSON`, `Number`, `Object` and the rest behave beside a write as they do on main.
- `scripts/prepared-byte-identity.mts`: 805 of 805 programs keep their bytes.
- 1,000,000 calls beside a replaced `Math.random` (`s += Number(Math.sqrt(i))`), best of 15, CPU time: `Math.sqrt` 29.0 to
  5.8 ms, `Math.max(i, 7)` 40.5 to 2.8 ms; the module 43,617 to 42,696 bytes.
- **Octane gains nothing** (measured on the first version, 30973ea123): raytrace, navier-stokes, crypto and box2d compile to
  the same bytes. Each also reads or stores by a key the compiler does not know (`suites[i]` in `base.js`,
  `destination[property] = …` in raytrace), which counts as a write of every key.

## Review (2026-12-23)

| Finding | Outcome |
| --- | --- |
| F1 calls without a direct form refused or aborted beside a write | Fixed: beside a write only exact Math calls fold, the rest goes through the realm as on main. All reported programs are rows of the test, with `Math.sinh` in a branch that does not run, which broke the same way |
| F2 class fields are not counted as writes | Fixed for derived classes, whose `this` may be `Math`. A base class's `this` and a static field's class are fresh. Since the merge of main's class fields (#8336) a program with one is a row of the test too |
| Q1 titles say "lets the name escape" for rows that write the key | Fixed: their own table, "writes the key" |
| Q2, Q3 the issue overstated the change and described a guard nobody built | Fixed: the text is cut to the change; the tests cover JSON, an unlisted member and a spread |

Not changed: without any write, `Math.hasOwnProperty("floor")`, `Math.nope()`, `Math.hypot(3, 4)` and `Math.max(...a)` are
refused, and `JSON.stringify(undefined)` aborts, on main as here.
