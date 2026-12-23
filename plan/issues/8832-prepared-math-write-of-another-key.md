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
`Math.random = …` as an escape of `Math`. It hands `Math` to nobody: the store is already counted, by its key
(`memberWrites`), and a setter it runs or a method called on `Math` later gets `Math` as `this`, whose writes are counted
by key as well. So the escape rule only repeated the key rule, for every member instead of the one written.

## Implementation Plan

- `keepsValue`: the object of a dot member keeps its value, whatever is done with the member. One condition less, no new
  code. An alias, an argument (`Object.defineProperty(Math, …)`), an element access, `with`, a write by a key the
  source does not spell and a write of the same key by any route stop the fold as before.
- Acceptance: the untouched members fold; every route that replaces `Math.floor` itself still gives node's answer.
- Quality: the rule gets shorter, no list of methods or special case for `Math`.

## Result (2026-12-23)

- `tests/issue-8832-math-write-of-another-key.test.ts`: 26 tests, 7 of them fail without the change.
- `scripts/prepared-byte-identity.mts`: 805 of 805 programs keep their bytes.
- 1,000,000 calls in a program with a replaced `Math.random`, best of 15, CPU time on a shared box: `Math.sqrt` 28.7 to
  9.0 ms, `Math.max` 24.0 to 5.4 ms. The module went from 44,622 to 42,884 bytes.
- **Octane gains nothing.** raytrace, navier-stokes, crypto and box2d compile to the same bytes.

### Why Octane does not gain, and why there is no run-time guard

All five programs have a second cause: a read or a store whose key the compiler does not know. `base.js` itself reads
`suites[i]`, which counts because a read by an unknown key may answer `Object.defineProperty`. Stores by an unknown key:
raytrace 1 (`destination[property] = …`), navier-stokes 39, crypto 81, box2d 49, splay 0. In sloppy code `this` may be the
global object, so no analysis of the receiver proves that these miss `Math`.

A guard at the call (is the held function still the built-in's?) would be sound. Its gain has an upper bound, measured by
folding every `Math` call whose key no write spells, without any check (unsound, a probe only, on the combined Octane
tree), interleaved, CPU milliseconds per run, minimum / median, box shared (load 4 to 6):

| Bench | today | all folded | Math calls per run, except `random` |
| --- | --- | --- | --- |
| raytrace | 92.9 / 137.6 | 91.0 / 135.7 | 10,631 |
| navier-stokes | 1195 / 1479 | 1164 / 1610 | 2 |
| crypto | 447 / 480 | 439 / 498 | 1,392 |
| box2d | 189 / 228 | 193 / 231 | 65,006 |

The differences are noise. A call through the realm costs about 25 ns, so raytrace can win 0.3 ms of 93 and box2d at most
2 ms of 189. The guard is not built: it needs a new realm contract, and no bench shows a yield today. It pays when
property access and calls are fast enough for 25 ns per Math call to count.

If it is built: an own property is a record of the object's table that keeps its identity when the table grows, and
`delete` empties its value. A guard can hold the record of `Math.sqrt` in a global and compare its value with the
built-in's function: three loads and one `ref.eq`, no lookup. Not checked: whether turning the property into an accessor
empties the value too; if not, the guard must also test the record's accessor flag.
