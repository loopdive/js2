---
id: 8814
title: "Prepared path: parseInt, parseFloat, isNaN and isFinite are called through a value or a member"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
feasibility: medium
reasoning_effort: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
horizon: s
assignee: ttraenkler/claude-octane
depends_on: [8213]
related: [7697, 7909, 8213, 8221]
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8814: the global functions through a value on the Prepared path

## Problem

[#8213](8213-global-function-values.md) (PR 8298) makes `parseInt`, `parseFloat`, `isNaN`, `isFinite` and `eval` real
function values of the realm: identity, `name`, `length`, the live global property. A call through such a value stays a
run-time abort. Measured on that branch merged with main `553d6e0f02`, 2026-12-23:

| program | answer |
| --- | --- |
| `var sc = parseInt; sc("12px")` | abort "call through a value of a built-in the realm cannot call" |
| `["1", "2.5"].map(parseFloat)` | the same abort |
| `Number.parseInt === parseInt` | the whole program refuses: "Number.parseInt is not reachable on this path yet" |

Octane's earley-boyer (`var sc_truncate = parseInt;`) and code-load (`split('').map(parseFloat)`) contain the first
two.

## Implementation Plan

Shape: the siblings of `Date.UTC` ([#7909](7909-octane-base-js-prepared.md)) and `Number.isNaN` (#8221), an identity
rung over the realm's own algorithm.

1. `src/ir/program/dynamic-global-functions.ts` (new): the four algorithms and their rungs. `parseInt` and `parseFloat`
   call the realm contracts the direct call uses (`js.object.parse-int`, `js.object.parse-float`), after the program's
   own ToString and ToNumber. `isNaN` and `isFinite` are ToNumber and the test `Number.isNaN` and `Number.isFinite`
   make. `eval` gets no rung: it stays the abort.
2. `dynamic-prototype-methods.ts`: one line in `heldBuiltinRungs`.
3. The realm catalog marks the four rows native. `Number` holds the two parsers as modelled members, so the separate
   entry of `realm-unlisted-members.ts` for them goes away.
   The realm holds each function a program names alone (`native-realm-requirements.ts`), like a wrapper constructor.
4. The source walk (`methodValueSurvey`): a direct call `parseInt(s)` reads no value, so it brings no rung.

Duplicates removed: ToInt32 of a Number moves from `dynamic-atomics.ts` to `dynamic-number-steps.ts` and serves both;
the NaN and magnitude tests of `dynamic-number-predicates.ts` are one function each, used by both predicate families.

Acceptance:

- `tests/issue-8814-global-functions-through-values.test.ts` agrees with node; its positive cases fail without the fix.
- Programs that hold none of the functions are byte-identical.
- Code quality: no second parser, no copy of a conversion; edits to the shared large modules stay at a few lines.

## Result

- Eight tests: seven fail on the base, the eighth pins the `eval` abort.
- `scripts/prepared-byte-identity.mts`: all 805 programs identical to the base. A program that only calls
  `parseInt(s)` or `isNaN(x)` directly becomes about 400 bytes smaller, because it no longer reserves
  `Number`'s predicate of the same name.
- A program that reads `Number.isNaN` or `Number.isFinite` as a value also holds the global function of that name and
  grows by about 1.5 KB: the source walk records the spelled name, not its owner.
- Every failure in the neighbouring Prepared suites (46 files) also fails on the base; two pinned catalog lists gained
  the new native rows.
- earley-boyer: init, run (with the benchmark's own result check) and teardown complete.

## Not covered

- `escape`, `unescape` and the URI functions as values have no catalog row yet.
- A program that assigns the bare name (`parseInt = f`), or declares it as a parameter or variable anywhere beside a
  read of the global, refuses that read (`pristineBuiltinGlobal`); `Number` and `String` behave the same.
- earley-boyer's literal list of about 1,900 nested `new sc_Pair(…)` is one expression with 21,373 Wasm locals. V8
  needs about 3.4 GB and 9 s to compile it; the cost grows with the square of the number of `new` expressions.
- code-load now runs `cacheBust` (`map(parseFloat)`) and stops at `indirectEval(src)`: `eval` called through a value.
