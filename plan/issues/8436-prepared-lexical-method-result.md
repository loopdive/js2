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
# 2026-12-22: the conversion of a bitwise operator's dynamic operands (plan item 8) belongs beside the lowering of those
# operands, which is in this file.
loc-budget-allow:
  - src/ir/from-ast.ts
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
3. The result of a conversion (`Number`, `String`, `parseInt`, …) may carry the dynamic value, as on main. It is a primitive, but
   its readers have no typed operand: `let v = Number("4"); JSON.stringify(v)`, `v.missing`, `throw v` and the `.length` of a
   `String(…)` were refused when the binding was typed. `Math.floor(x)` keeps `n`'s `f64` global by #8668's `answersNumber`.
4. A direct `eval` or a `with` elsewhere in the program does not make a numeric `let` dynamic, as it does a `var`: both refuse
   at their own site, and the test262 harness has a direct `eval`.
5. **Bindings that store each other's numbers stay typed.** `let min = 5, max = 2; const t = min; min = max; max = t;` is a cycle:
   each may hold the dynamic value if the next does. All start as "no" and one becomes "yes" only for a reason that enters
   the cycle. #7687 has that rule for locals; `leastFixpoint` (`src/ir/analysis/least-fixpoint.ts`) takes over its solver, and
   locals, globals and function results ask it. A `var` gains by it too. It works through a list, so the length of a chain
   does not matter: rings of 1,000 globals and of 2,500 locals compile to main's bytes.
6. `n++` and `n--` as a value and a literal's `.length` are numbers.
7. The i32 fast path (`computeI32PureNames`) took a plain `let u;` for an int32, and a global that a function stores into:
   `let u; function f(r) { u = r; } f(3); u >> 1` ended in a verifier error, `let u = 0; function f() { u = 5e9; } f(); u | 0` gave
   2147483647 instead of 705032704. Both also on main. Neither name is in its set now.
8. An operand such a name leaves dynamic is converted where a bitwise operator reads it: `let s = 6; const w = [1][0]; s = (s ^ w) | 0`
   keeps `s` an integer. Main has no lowering for this pair in a function either.
9. A function that only calls itself or throws has the checker's result `never`. That says nothing about its value, as `any` does, so
   its result stays dynamic.

**#8305 is covered.** Its case, a replaced `String.prototype.indexOf` that returns an object, is a store that may carry the
dynamic value, like every method result. Its test passes unchanged.

**Code quality.** A rule with a special case and a type list becomes one question about the stores. One fixpoint, not one for
locals and one for the program. One set of conversion plans for the program, not one more for each unit.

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
| 51 expressions, each as initializer and as store | 40 of 102 as in node | 96, the 40 with the same bytes |
| 301 programs of the review | 174 as in node | the same 174, 171 of them with the same bytes, and 51 more |
| 88 files of #8433 | 0 pass | 10 pass |
| 10 files with a method result in a top-level `const` | 0 pass | 0 pass; 1 instead of 7 refused at the binding |
| 7 programs with a function that never answers | 7 as in node | the same bytes |
| 21 programs with a bitwise operator beside a dynamic operand | 4 as in node | 19, and 2 refused by name (`s ^= w` on a top-level binding) |
| 53 tests of related files that fail on main | fail | the same 53 fail |

**Limits, as before.** An annotated binding is a contract and stays refused. A later store of another kind (`let n = 0;
n = "text"`) and an exported binding of a method result have no storage yet. A write to a `const` is refused by name.
`**` of a dynamic number is refused (#8473). `let a = Number.isInteger(5)` has a dynamic global, 10 bytes more.

## The union with #8633

2026-12-23, on main cdd5dba6ca with PR 8654 (4a51ac65aa) and #8769 merged in. #8633 brings the fixpoint and the names of its
questions, so this change only adds questions to it: `least-fixpoint.ts` and `source-dynamic-locals.ts` are #8633's, unchanged.

A review with fresh context found that a first version of the union typed the result of a conversion and so refused 47 of 952
small programs that main runs. That exemption is gone (plan item 3). Measured after that:

| What | Before | With this change |
|---|---|---|
| 1,195 programs of the review, against main | | none lost, 29 more as in node |
| 260 random programs of top-level bindings, two seeds, against main | 243 as in node, 17 refused | 259 as in node, 1 refused |
| 300 test262 files that write top-level bindings (ES5, ES2015), against main | 239 pass | the same 239 |
| 805 programs of `prepared-byte-identity.mts`, against main with PR 8654 | | the two rows that PR 8654 changes are equal to it |
