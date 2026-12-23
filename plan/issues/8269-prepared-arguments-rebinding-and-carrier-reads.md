---
id: 8269
title: "Prepared path: a body that rebinds or deletes its own `arguments`, and a carrier's element compared with undefined"
status: done
completed: 2026-12-21
created: 2026-12-21
updated: 2026-12-21
assignee: ttraenkler/claude-es5
priority: medium
horizon: s
feasibility: medium
task_type: feature
area: ir
language_feature: arguments-object
goal: ir-full-coverage
sprint: current
parent: 7350
related: [8151, 7562, 7717]
---

# #8269 — `var arguments`, `delete arguments` and `f()[i] === undefined` on the Prepared path

On the Prepared IR path (`TEST262_COMPILER_PATH=ir`, `--target standalone`) three shapes of ES5 code that use a
function's own `arguments` fail to compile:

- **`delete arguments`** (`S13_A11_T1/T2`). The use classifier counts the operand as a write of the binding, so the
  entry cannot build the object (`mappedArgumentNames` answers `false`) and an over-arity call of the function refuses:
  `call to __func has 4 args, expected 0`. Sloppy `delete` of a declarative binding answers `false`
  (§9.1.1.1.7 DeleteBinding; strict code rejects the form early) and `delete-lowering.ts` already lowers it so.
- **`var arguments = v`, `arguments = v`** (`S13_A15_T2/T4`). Same refusal for the declarator. A `var arguments`
  names the binding the entry made (§10.2.11 step 22.f puts `"arguments"` in `parameterBindings`, step 27 skips it), so
  `typeof arguments` before the declaration is `"object"` and only the initializer replaces the value. The entry binds
  the object as a plain SSA value, which a write cannot store to, and the body's hoisting would rebind the name to
  `undefined`.
- **`f()[0] !== undefined`** (`S11.2.4_A1.1_T1/T2`, `A1.2_T1/T2`). `tryLowerUndefinedCompare` refuses an element read
  it cannot prove in bounds unless the receiver is an identifier bound to the carrier: `unproven indexed read cannot be
  compared with undefined`. A call that answers the carrier (a closure called through a dynamic binding, or a planned
  direct call whose callee returns the carrier) reads `undefined` past its end just as well.

## Implementation Plan

Measured 2026-12-21 on main `9321ba6ac1` (own base worktree), `tests/test262-chunk-dynamic.test.ts` scoped to the 14
files of cluster C-arguments (`.tmp/targets.txt`), IR path, standalone, quickjs eval engine: **0 / 14 pass**. 4
`unproven indexed read`, 4 `call to … has N args, expected 0`, 1 `call to f has 1 args` (`with (arguments)`), 5 others
listed under "Not in scope". The 8 files of the first two groups are in scope.

Target structure (no new module, no new representation; revised after the second review, see Results):

- `analysis/ast-scope.ts`: one classifier, `argumentsBindingWrite(node)`, says how an own-`arguments` occurrence writes
  the binding: `"rebind"` (a `var` statement's declarator, an unparenthesized `=` target: the two forms the lowering
  stores), `"other"` (compound, update, parenthesized target, pattern, loop head) or nothing (a use of the object, or the operand of `delete`, which keeps the binding). It replaces the
  three-way write test in `mappedArgumentNames`, which then refuses only `"other"`, and the declarator test in
  `argumentsUsePlan`, which records `rebinds` in the plan. `use` is unchanged for every input, so the ordinary selector
  (`select.ts`, `underArityDirectCallIsBuildable`) answers as before. One predicate, `rebindsStableArguments(fn)`, says
  the entry builds the object as the binding its body rebinds; the entry and the provenance both ask it.
- `functions/arguments-object.ts`: `entryArgumentsObject` binds the object in a slot marked as the body's `var`
  (`bodyVar`) when `rebindsStableArguments`: the binding an uncaptured hoisted `var` gets. No function can capture it (a
  nested function has its own `arguments`; an arrow naming it keeps the entry from building the object). `var
  arguments = v` then lowers as an assignment through the existing `matchingVarBinding` arm and `arguments = v` through
  the existing slot arm of `storeIdentifierWrite`.
- `functions/closure-captures.ts`, which already answers a slot's or a cell's held type: `declareDynamicSlot(name,
  bodyVar, cx)` declares a slot of the carrier, for the entry and for from-ast's `bindUndefinedDynamicSlot`, which built
  it inline (the same storage, `resolveDynamic()`, and the same refusal).
- `functions/function-hoisting.ts`: `matchingVarBinding`'s binding test becomes `bodyVarBinding(binding, body)`, which
  `hoistFunctionBody` asks for every hoisted name: a name the entry bound as the body's var keeps that binding. This
  replaces its `mappedParameter` special case (a mapped formal carries `bodyVar` already), so the rule is written
  once. The body-bindings analysis records the entry-bound `arguments` (`entryBound`, from `rebindsStableArguments`),
  and `isHoistedVar` reads it there, so the provenance counts such a `var arguments` as its carrier local: the checker
  types `var arguments = "x"` as a string. The module stays free of IR emission.
- `from-ast.ts`: the undefined-compare guard exempts a receiver that lowers to the carrier (`expressionProducesDynamic`)
  on the Prepared lane; elsewhere the old identifier test stays, so the ordinary pipeline compiles as before.
  `dynamicLeaves.call` answers a planned direct call by its plan's signature on the Prepared lane, which has no
  `calleeTypes` table. That leaf serves every carrier question on the lane (`+`, a conditional's arms), so the
  regression check covers more than the five directories below. No net growth of `from-ast.ts`.

Not in scope (stay as on the base): `10.6-13-a-2/3` (`arguments.callee.caller` is `null` by #7489's decision), the
two `S13.2.2_A18` files (`with (arguments)` needs the realm's `Object.prototype` presence), `block-decl-func-skip-
arguments.js` (rest parameters in a closure plus an Annex B function named `arguments`) and `compare-array-
arguments.js` (a spread of an identifier and function source text). The over-arity refusal for a callee that cannot
build its object stays: that body is the run-time abort either way.

Acceptance:

- Correctness: the 8 in-scope files pass; no pass → not-pass in the five test262 directories the 14 files live in
  (1,081 files) or in a stride sample of the rest of the ES5 edition; the ordinary (non-Prepared) pipeline's output is
  byte-identical on the test262 files that rebind or delete `arguments` (the JS-host `gc` target left main with #8057,
  so there is no gc output left to compare).
- Code quality: one classifier for writes of the `arguments` binding, read by both analyses; one predicate for "the
  entry rebinds the object", read by the entry and the provenance; the body-var test written once for `var` lowering
  and hoisting; no new module, no `from-ast.ts` growth, no size-budget grant.

## Results

All runs 2026-12-21, `tests/test262-chunk-dynamic.test.ts` with `TEST262_COMPILER_PATH=ir`, standalone, quickjs eval
engine, `COMPILER_POOL_SIZE=2`; base is main `9321ba6ac1` in its own worktree, head is this branch before the merge of
main `346804e9cb` (which touches none of these paths' behaviour).

| Set                                            | Base | Head | pass → not-pass |
| ---------------------------------------------- | ---: | ---: | --------------- |
| The 14 cluster files                           |    0 |    8 | —               |
| The five directories they live in (1,081)      |  698 |  707 | none (see below) |
| Every 9th ES5 file outside them (943 of 8,487) |    — |  875 | none (see below) |

- **Targets:** `S13_A11_T1/T2` (delete), `S13_A15_T2/T4` (`var` and `=`), `S11.2.4_A1.1_T1/T2`, `A1.2_T1/T2` (carrier
  element compared with undefined) pass. The six files under "Not in scope" fail as on the base.
- **Neighbours:** besides the 8 targets, `language/arguments-object/non-strict-arguments-object-is-immutable.js` passes
  (the base aborts `f1`: `arguments object beyond arguments.length`). The head run's 14 pass → `compile_timeout` rows
  ran under a load average up to 22; each passes when re-run alone. The 14 `harness/` rows that time out on the base run
  pass there when re-run alone too, so they are load, not this change.
- **ES5 sample:** 68 head non-passes; re-run on the base, 67 fail the same way and the 68th, a head
  `compile_timeout`, passes on both when re-run alone. No sampled file changes verdict.
- **Ordinary pipeline:** the 334 test262 files that rebind or delete `arguments` (`var arguments`, `arguments =`,
  `delete arguments`), compiled with their harness through `compile()` (default target, no Prepared entry): 334 / 334
  byte-identical, base vs head.
- **Tests:** `tests/issue-8269-prepared-arguments-rebinding.test.ts` (delete, `var` and `=` rebinding, carrier
  receivers, the writes that still refuse). Pins moved to agreement with node: three rows of
  `tests/issue-7562-prepared-arguments.test.ts` and the `delete arguments` row of
  `tests/issue-7471-prepared-delete.test.ts`. That file's three other abort pins had gone stale on main (later merges
  lower those deletes); the pre-push hook runs the file once it changes, so they now compare with node too. Related
  suites (#8151, #7717, #7926, #7963) pass.
- **Review:** a fresh-context review of the diff and this plan found 7 quality nits; 6 are fixed (one predicate for the
  entry and the provenance, no dead disjunct, `=` unwraps parentheses as `delete` does, `CellRole` without exporting
  `BlockFunctionBinding`, the test rows, this plan's text). The seventh asked for the wider measurement above.
- **Second review** (fresh context, diff and plan; 3 minor findings, 4 nits). Fixed: the rebound object lives in a
  slot like an uncaptured hoisted `var`, not a cell (F1); `dynamicCell` and `CellRole` are gone, so
  `function-hoisting.ts` emits no IR and `bindHoistedCell` keeps its exact-one-role union, and the slot helper
  `declareDynamicSlot` sits in `closure-captures.ts` beside the cell helpers, shared with from-ast's
  `bindUndefinedDynamicSlot` (F2, F3); only an unparenthesized `=` rebinds, the form the lowering stores, so
  `(arguments) = v` refuses as on main again (F4, a new row in the #8269 test pins it); `bodyVarBinding` documents its
  script-level case (F5); the body-bindings analysis records the entry-bound `arguments` (`entryBound`), which
  `isHoistedVar` reads instead of matching the name (F6). Kept, with evidence: the three stale #7471 pins (F7) fail on
  main `5c4eaaf2ff` when run there (`-t` on each row: 3 failed), so a PR that touches the file cannot push without
  them; they belong to #7692 (computed key), #7609 (script `this`) and PRV-7471 B2 (`with`).
- **Re-measured after the second review**, 2026-12-21, same harness: base main `5c4eaaf2ff` (own worktree), head the
  review fix on that main. The 14 cluster files: 8 pass (the same 8). The five directories (1,081 files): base 714,
  head 723; pass → not-pass none; gained the 8 targets and `non-strict-arguments-object-is-immutable.js`. Ordinary
  pipeline on the 334 rebinding files: 334 / 334 byte-identical, base vs head.
- **Not done:** parenthesized assignment targets (`(x) = v`) are a general lowering gap (`unsupported
  ExpressionStatement shape`); `(arguments) = v` keeps main's refusal until that gap is closed.
