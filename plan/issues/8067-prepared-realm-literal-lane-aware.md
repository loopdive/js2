---
id: 8067
title: "Prepared: the realm owns a literal only on the native dynamic lane (follow-up to #8052)"
status: done
completed: 2026-12-16
created: 2026-12-16
updated: 2026-12-16
priority: medium
horizon: s
feasibility: easy
reasoning_effort: high
task_type: refactor
area: compiler
sprint: current
goal: backend-agnostic-ir
parent: 8046
related: [8052]
---

# The realm-literal answer ignores the lane

## Problem

A fresh-context review of #8052 (PR #8139) found the linear fix in the wrong layer. The Prepared resolver's
`preparedRealmLiteral` (`src/frontend/builtins/prepare-ordinary-object-access.ts`) answers "the realm owns this
literal" on every lane. That answer routes array literals to `lowerPreparedArrayLiteral`, object literals to
`lowerOrdinaryObjectLiteral` (`src/ir/from-ast.ts`, `lowerObjectLiteral` and the ordinary-literal binding check), and
skips empty-array inference for `const arr = []`. #8052 patched only the array arm: `lowerPreparedArrayLiteral`
refused on a non-native lane after the resolver had already given the literal to the realm (a claim, then a
withdrawal). An object literal on linear still took the realm route and failed the whole compile:

```
linear object success=false  body-shape-rejected: semantic intrinsic js.number.box is unavailable under
number-boundary policy box=unsupported/unbox=unsupported
```

(`.tmp/shapes.mts` probe on main `485ea27f9b`, 2026-12-16: `const o = { x: 1, y: 2 }; return o.x + o.y;`.)

## Implementation Plan

- **Module:** the answer is a source-preparation fact, so the lane goes into the resolver that gives it:
  `prepareOrdinaryObjectAccessResolver` takes `realmOwnsLiterals: boolean`, and `preparedRealmLiteral` returns false
  when it is false. `prepareSourceBuiltinResolvers` (`src/ir/program-source-units.ts`) passes
  `nativeDynamicLane(input.policy)`, the existing lane predicate already imported there.
- **Removes:** the lane branch in `lowerPreparedArrayLiteral` (`src/ir/prepared-array-literal.ts`) and its
  `onPreparedDynamicLane` import; only the spread refusal stays. No lowering-time lane check is left for literals.
- **Effect off the native lane:** all three readers (array lowering, object lowering, empty-array inference) see
  `false` and take the typed lowering, which builds the literal or refuses the unit with its own named gap.
- **Correctness criteria:** on linear an array literal, an object literal and an empty array each compile and never
  throw; standalone output unchanged (`npm run -s check:prepared-bytes` identical, standalone suite probe identical).
- **Code-quality criterion:** net fewer lines; one lane decision for literals, in the resolver; no new predicate.

## Result

Regression test: `tests/issue-8052-prepared-linear-array-literal.test.ts` (updated: linear array / object / empty
array keep the typed lowering's named gap, standalone still builds the realm array and returns 10).

Measured 2026-12-16, base `origin/main` `485ea27f9b` vs branch:

| check | base | branch |
| --- | --- | --- |
| linear shapes probe: array literal | refused "array literal on a lane without the realm's array" (lowering-time) | refused "array literal element type string not in #1804 scope" / "resolver cannot register vec" (typed lowering) |
| linear shapes probe: object literal | whole compile fails (`js.number.box` unavailable) | compiles; unit refused "ordinary read .x of a receiver off its source carrier" |
| linear shapes probe: empty array | refused (realm wording) | refused "empty array 'arr' escapes before its element type is closed" |
| suite probe linear (`.tmp/suite-probe.mts`) | 0/24, 0 THROW | 0/24, 0 THROW (refusal names now the typed lowering's) |
| suite probe standalone | 3/24 | 3/24, output identical |
| `check:prepared-bytes` | — | identical to base (805 rows) |
| test262 IR standalone sample (219 files: Array push/pop, expressions/array, 120 of expressions/object) | 129/219 | 129/219, no per-test change |

Pre-existing, not changed here: `tests/issue-3518-ordinary-object-access-source-plan.test.ts` fails 17 cases on base
and branch alike (it calls the resolver without the `needsDynamicCarrier` argument); standalone
`const a = [1, 2, 3]; return a.length;` behind a typed entry traps `unreachable` at run time on base and branch.
