---
id: 8436
title: "Prepared IR path: one rule for the storage of a top-level let or const"
status: done
completed: 2026-12-22
assignee: ttraenkler/claude-es2025
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: s
feasibility: easy
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7831, 8305, 8413, 8433]
---

# #8436 — `const has = new Set([1]).has(1);` at the top level

## Problem

Refused with "module binding 'has' initializer is dynamic but its global is i32". The method returns the dynamic value; the
checker says `boolean`, so the binding got a typed global. A member, an element, the result of a closure and most
method results fail the same way, as initializer and as a later store; a `var` works. The home rule for `let` and `const`
looked at the checker's type and, since #8305, at one shape of initializer (a method call of a primitive).

## Implementation Plan

One rule for a `let` or `const` without an annotation, a `var`'s: **it has the dynamic home, unless its checker type is a
number, boolean or string and no store may carry the dynamic value.**

1. `irOwnedScriptVarHome` (`module-binding-script-var-home.ts`) asks that. #8305's special case and `holdsUntypedValue` go.
2. `storesCarry` (`source-dynamic-provenance.ts`) asks the initializer of a `let` or `const` too; `scriptVarWrites` lists only
   the later writes.
3. `callCarries` answers no for a call that is lowered to a primitive: a `Math` intrinsic (`realmMathPlan`) or a conversion
   (`preparedConversionCall`, the plans of `Number`, `String`, `Boolean`, `isNaN`, `isFinite`, `parseInt` and `parseFloat`, whose
   list `lowerUnitOnce` spelled out before). Without it `let n = Math.floor(x)` would lose its `f64` global.
4. A direct `eval` or a `with` elsewhere in the program does not make a numeric `let` dynamic, as it does a `var`: both refuse
   at their own site, and the test262 harness has a direct `eval`.

**#8305 is covered.** Its case, a replaced `String.prototype.indexOf` that returns an object, is a store that may carry the
dynamic value, like every method result. Its test passes unchanged.

**Code quality.** A rule with a special case and a type list becomes one question about the stores.

## Acceptance criteria

- Such a binding keeps its value's kind when it is read, returned, updated and passed on; an early read is a
  ReferenceError.
- A binding that only holds numbers keeps its `f64` global and its bytes.
- The tests of #7831, #8305 and #8433 pass unchanged. No pass lost on at least 300 passing files.

## Result

2026-12-22, against main `cf1d8e8887`:

| What | Before | After |
|---|---|---|
| 813 control files over all editions | 707 pass, 106 negative tests skipped | the same 707 binaries |
| 51 expressions, each as initializer and as store | 40 of 102 as in node | 96, 39 of the 40 with the same bytes |
| 88 files of #8433 | 0 pass | 10 pass |
| 10 files with a method result in a top-level `const` | 0 pass | 0 pass; 1 instead of 7 refused at the binding |
| 53 tests of related files that fail on main | fail | the same 53 fail |

**Limits, as before.** An annotated binding is a contract and stays refused. A later store of another kind (`let n = 0;
n = "text"`) and an exported binding of a method result have no storage yet. A write to a `const` is refused by name.
`let n = "abc".length` moves from the `f64` to the dynamic global.
