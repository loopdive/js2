---
id: 8335
title: "Prepared IR path: BigInt literals as exact values (BigInt on the Prepared path, part 3)"
status: done
completed: 2026-12-23
pr: 8397
assignee: ttraenkler/claude-es2026-temporal
created: 2026-12-21
updated: 2026-12-21
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
depends_on: [7731, 7732]
related: [7525, 7526]
loc-budget-allow:
  - src/ir/from-ast.ts
  # 2026-12-21 (#8335): +3 lines; the literal's one arm in `lowerExprUnchecked` (its test and its call) and the
  # import. The lowering itself is the new module src/ir/dynamic/bigint-literal.ts.
func-budget-allow:
  - src/ir/from-ast.ts::lowerExprUnchecked
  # 2026-12-21 (#8335): +2 lines, the BigInt literal arm beside its literal siblings; an expression kind has no
  # other dispatch point.
---

# #8335 — BigInt literals on the Prepared path

## Problem (measured)

#7732 (the bigint kind of the dynamic value and the realm `BigInt` global) left literals out of scope: `1n` in source
refuses with `ir/from-ast: unsupported expression kind BigIntLiteral`. In the official IR run of main 16b7a835
(2026-12-21, test262 vitest runner, standalone) 432 files stop there, 97 under `built-ins/Temporal` (the harness
file `temporalHelpers.js` holds literals) and 335 elsewhere, plus 4 `function … returns bigint, which has no
Prepared result contract`.

Base on main f7a235c5be (2026-12-21), `scripts/ir-census/prepared-census.mts --harness real --jobs 3` over the 336
positive non-Temporal files of that list (the census skips negative tests): **0 pass**; 278 compile_error, 51 fail
(an abort body holding the literal ran), 7 crash.

## Implementation Plan

A literal is a value only; no operator changes here (BigInt arithmetic and comparison are #7526, the next slice).

- **Front end** — new module `src/ir/dynamic/bigint-literal.ts`, `lowerBigIntLiteral(expr, builder)`: one call of the
  front end's helper symbol `BIGINT_LITERAL_HELPER` (declared beside its siblings in
  `src/ir/program/dynamic-realm-calls.ts`) over the literal's decimal digits, a string constant. The checker's scanner
  already folds a hex / octal / binary literal and numeric separators into decimal digits, so nothing is parsed
  again. `lowerExprUnchecked` (`src/ir/from-ast.ts`) gets one arm, taken only on the Prepared dynamic lane
  (`functionObjects.onPreparedDynamicLane`, the test its neighbour arm uses); every other lane keeps its refusal.
- **Legalization** — `bigintLiteral` in `src/ir/program/dynamic-bigint.ts`, one row in `HELPER_ALGORITHMS`
  (`dynamic-value-legalization.ts`): the realm's exact StringToBigInt row `js.object.bigint-from-string` (#7731's
  builder, arbitrary precision, the canonical narrow or wide carrier) and the `bigint` kind for the result. The
  SyntaxError arm `BigInt("…")` needs is not built: the digits of a literal always parse.
- **Family** — `programObjects` (`src/ir/objects/source-plain-objects.ts`) adds the `bigint` realm family for a
  literal, the line its RegExp-literal and array-literal siblings have, so the kind is admitted and the realm rows are
  held without the program naming `BigInt`.

Reuses: the helper-symbol route of array literals and computed keys; #7731's parse builder; #7732's kind, carrier
equality, `typeof`, ToString and ToBoolean. Removes nothing; no second parser, no i64 path.

Functions returning a literal, closures, object-literal members and module bindings need no change of their own: the
literal is a dynamic value at its source, as an array literal is.

### Out of scope (still refused or aborting, by name)

A literal is covered where an untyped JavaScript value stands. Not covered here:

- a position TypeScript annotates `bigint` or `number | bigint` (a typed parameter, variable or result);
- a literal as a property key, `{ 1n: x }`, also in a destructuring pattern, and as an index, `"abc"[1n]`
  (numeric-literal-like keys matter for test262: follow-up);
- a class field initialised with a literal (follow-up, also in test262);
- `0n ?? 7` and the logical assignments on a BigInt binding;
- operators: `5n + 3n` and `~1n` compile and trap at run time at a named #7526 site, the others are refused at
  build; arithmetic and comparison are #8349;
- pre-existing, unrelated to the literal: `for (k in 5n)` traps without a named reason.

### Acceptance

- Correctness: literals answer like node for `typeof`, strict equality, ToString (decimal, hex source, separators, a
  value beyond 64 bits), ToBoolean, as a function result, in a closure and in an object literal; each test also runs
  with one wrong expectation, which must throw.
- No pass lost on a 400-file sample of the files passing in the official run, on the ES5 sample and on the ES2018 /
  ES2026 passing lists.
- Code quality: the lowering in its own module, classified in `scripts/compiler-boundaries.json`, the legalization beside `bigintOf`, one line in each table it joins;
  no new instruction kind, no special case in a shared switch, `from-ast.ts` grows by the arm and the import only.

## Result

See the PR body for the measured before / after.
