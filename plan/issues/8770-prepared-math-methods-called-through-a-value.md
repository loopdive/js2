---
id: 8770
title: "Prepared path: Math.floor called through a value traps, and so does every Math.floor of a program with a `with`"
status: ready
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: math
goal: ir-full-coverage
sprint: Backlog
related: [7564, 8142, 8157]
# Not on main yet, so not in `related`: 8696 (a Math result is a number), whose review found the program with `with`.
---

# #8770 — `[1.5, 2.5].map(Math.floor)` traps

## Problem

```js
[1.5, 2.5].map(Math.floor);                                   // trap
var o = { x: 5 }; var x = 1; with (o) { x = Math.floor(2.5); } // trap
function f(o) { with (o) { x = 1; } } Math.floor(2.5);        // trap, f is never called
```

On main 6fa09e99ad and again on 295ffe8b08 (2026-12-23, `standalone`, the runner's options) each ends in the run-time abort `call through a value of a
built-in the realm cannot call`. Of the 35 `Math` functions (without `random`) only `atan2`, `log`, `max`, `min` and `pow` can be
called through a value.

## Cause

- `REALM_OBJECT_ALGORITHMS` (`src/ir/program/dynamic-prototype-methods.ts`) gives the built-in caller an algorithm for
  those five and `sumPrecise`. `nativeMethods` of the `MATH` row (`src/runtime/contracts/native-realm-catalog.ts`) names the same
  six a second time.
- A `with` anywhere counts as a write of every key of every object (`foldsBuiltinMember`,
  `src/ir/realm/builtin-global-binding.ts`). Then no `Math.k` of the program is folded, and every call reads the function as a
  value. That is slow but right as soon as the value can be called.

## Implementation Plan

- `mathFixed` (`src/ir/program/builtin-method-algorithms.ts`) is general already: arity and intrinsic come from
  `NUMERIC_MATH_METHODS`. Only its three names are written out. They become every method of that table with one fixed arity
  that has a body on this lane: 14 more, `abs`, `acos`, `asin`, `atan`, `ceil`, `clz32`, `exp`, `floor`, `fround`, `imul`,
  `round`, `sign`, `sqrt` and `trunc`.
- Which have a body is known from the table of providers (`f64-leaf-callables.ts`). The catalog lies
  below `src/ir` and cannot ask it, so the names move to `src/shared/contracts/math-methods.ts`, and one test holds them
  against the providers.
- `nativeMethods` and the algorithms read that one list.
- A rung is written only for a name the source reads as a value (`heldAsValue`), so a program with direct calls keeps its bytes.

Tried 2026-12-23 with the names written into both places on a copy of main: all 14 answer as Node does, and so do `map(Math.floor)`,
`Math.floor.call(null, 2.5)` and the seven programs with a `with` that trapped.

### Acceptance

- The programs above, and each of the 19 functions through a variable, as a callback and by `call`, agree with Node, also for
  an argument whose `valueOf` throws and for a missing argument.
- `scripts/prepared-byte-identity.mts`: a changed row reads a `Math` function as a value or holds a `with`.
- Quality: one list of callable `Math` functions instead of two.

### Not in this issue

- The 14 methods without a body on this lane (`sin`, `log2` and the like), `hypot` and `f16round`: they stay the named abort.
- `Math[k](2.5)` with a computed `k` still traps after the change, for another reason that is not looked into yet.
- In a program with a `with`: `JSON.stringify(1)` inside it aborts (`property presence can depend on unpopulated realm
  properties`), `isNaN(1)` and `parseInt("12", 10)` inside it are refused (`identifier "isNaN" is not in scope`), as is `var f = isNaN`
  without one. `Number.isInteger` as a value is refused under #7350.
