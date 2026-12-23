---
id: 8384
title: "Prepared: `??` on a dynamic operand"
status: done
completed: 2026-12-22
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: nullish-coalescing
sprint: current
goal: ir-full-coverage
related: [1820, 1131, 7354, 8341, 8383]
assignee: "ttraenkler/session-e"
---

# #8384 — `??` on a dynamic operand on the Prepared path

## Problem

On the Prepared whole-program path (`TEST262_COMPILER_PATH=ir`, target standalone) `a ?? b` compiles only when both
operands have the same Wasm reference type, which no JavaScript source has. Probes on main `999d893268`, 2026-12-22:

| Form                               | Refusal                                                      |
| ---------------------------------- | ------------------------------------------------------------ |
| `a ?? b` over parameters           | `'??' on non-reference lhs (dynamic) is not supported in IR` |
| `1 ?? 2`                           | the same, `lhs (f64)`                                        |
| `"x" ?? "y"`                       | the same, `lhs (string)`                                     |
| `a ??= 3`, `b \|\|= 4`, `b &&= 5`  | `unsupported body ExpressionStatement shape`                 |

Who needs it: `harness/temporalHelpers.js` line 385 (`assertPlainYearMonth`; 188 test files name it, and it runs only
when called), and 48 files under `test262/test` that hold a `??` expression (census with the TypeScript parser,
2026-12-22).

## Implementation Plan

### Mechanism

`&&` and `||` are lowered by one function (`lowerLogicalAndOr`): the left operand once, a test of it, the right operand
in the branch that needs it, both boxed when their types differ. `a ?? b` is the same with another test: the right
operand where the left one is `undefined` or `null`, else the left one. That is the selection of `&&` with "is nullish"
in the place of "is truthy".

- The function takes the third operator on the Prepared path and is renamed to `lowerShortCircuit`.
- The test boxes the left operand and reads its tag, so a typed left operand needs no arm of its own. A left operand of
  number or Boolean type is the value itself, as the checker's type of the expression says.
- The ordinary pipeline keeps `lowerNullish` (reference types only), so its output does not change.
- `passedOn` (the check of a dynamic value that flows into a typed place) treats an operand of `??` like one of `||`.

### Where the code goes

| Module                                           | Change                                                                              |
| ------------------------------------------------ | ----------------------------------------------------------------------------------- |
| `src/ir/control-flow/logical-select.ts`          | `emitNullishTest`, the tag test for `undefined` or `null`                           |
| `src/ir/functions/function-object-lowering.ts`   | its private copy of that test is removed; it takes `logicalOperandCarrier` from from-ast |
| `src/ir/from-ast.ts`                             | `lowerLogicalAndOr` becomes `lowerShortCircuit` and takes `??` on the Prepared path |
| `src/ir/analysis/operand-admissibility.ts`       | `nullishLeftDecides`, which left operand types are never nullish                    |
| `src/ir/dynamic/source-dynamic-contracts.ts`     | `passedOn` names `??`                                                               |

### Acceptance

Correctness: the value and the evaluation count agree with Node for every kind of left operand, mixed and equal operand
types, nested `??`, in a condition, an argument, a return and a parameter default. No file of the measured list that
passes on main fails after. The JS-host output of programs with `??` is byte-identical.

Code quality: no second short-circuit lowering for the dynamic operand, one definition of the nullish test, no budget
grant.

### `??=`, `||=` and `&&=`: not part of this

None of the three compiles on the Prepared path: a compound assignment there takes the numeric operators only
(`isNumberCompoundAssignOperator`). They need a store that runs in one branch, for a name, a member and an element, and
the function name rule of §13.15.2. 133 test files hold one (census as above). That is an issue of its own; it can
reuse the test and the selection of this one.

### Measured on request: an unmapped `arguments` object for a parameter list that is not simple

A function with a default, a pattern or a rest parameter that uses `arguments` beyond `length` and `arguments[i]`
aborts at run time today (#8383, "Not covered"). Census of `test262/test` with `argumentsUsePlan`, 2026-12-22:

| Function kind                              | Files |
| ------------------------------------------ | ----- |
| function declaration or expression         | 10    |
| class or object method, constructor        | 12    |
| generator or async function                | 17    |

A throwaway prototype on the head of PR 8426 (`570612cb0b`) changes four lines of `src/ir/analysis/ast-scope.ts`:
`mappedArgumentNames` answers the empty set for such a list instead of refusing it, and also looks at the parameters
for a use it cannot serve. The entry needs no change: it takes the vector before the defaults run, and the object is
already made unmapped for such a list. With it 5 of the first 10 files pass (each compiled and run once with its
harness, 2026-12-22; before: none of the 5): `via-params-dstr.js`, `via-params-rest.js`, `no-alias-arguments.js`,
`expressions/function/params-dflt-args-unmapped.js`, `unique-per-realm-non-simple.js`. The other 5 stop at a lexical
`arguments` in the body (2), a static block, `$262`, and one shape the entry still refuses.

So functions cost a small change and give 5 files, after #8383 is on main. The ordinary pipeline asks the same
predicate, so the change must show its JS-host output is unchanged. Methods need more: a class method and an object
method build no `arguments` object at all today, for simple lists too. That belongs with the `arguments` work for
methods, not here.

## Result

Run on 2026-12-22 with `POOL=1`, `TEST262_COMPILER_PATH=ir`, target standalone, honest oracle, on the 48 test files
with a `??` expression (44 rows: the runner leaves out three `staging` files and one `intl402` file). Before: run `q0`,
bundles built from main `999d893268`. After: runs `q1` and `q2`, the same tree with this change, the same rows in both.

|               | pass | compile error | fail |
| ------------- | ---- | ------------- | ---- |
| Before (`q0`) | 13   | 28            | 3    |
| After (`q2`)  | 38   | 4             | 2    |

25 files turn green, none that passed fails. What is left:

- 4 class files with a computed field name: `a class evaluates a computed key at its definition`.
- `coalesce/tco-pos-null.js` and `tco-pos-undefined.js`: the Prepared path makes no tail calls.

`harness/temporalHelpers.js` line 385 (`day ?? date.with(…).day`) is one row of the test. No Temporal file was run.

Ordinary pipeline: 266 binaries (133 web, 133 standalone), 240 of them from sources that contain `??`, have the same
hash with the bundles of both trees (2026-12-22).

Tests: `tests/issue-8384-prepared-nullish-coalescing.test.ts` (5 batched programs against Node).

## Not covered

- `??=`, `||=`, `&&=` (above).
- `??` in the ordinary pipeline stays as it was.
