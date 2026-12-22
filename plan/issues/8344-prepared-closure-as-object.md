---
id: 8344
title: "Closures as objects on the Prepared path: own properties and the thrown function value"
status: done
created: 2026-12-21
updated: 2026-12-22
completed: 2026-12-21
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
language_feature: functions
goal: ir-full-coverage
sprint: current
related: [7354, 7773, 7106]
assignee: "ttraenkler/claude-es5"
---

# Closures as objects on the Prepared path

ES5 residue cluster `C-closure-as-object` (5 files, measured on main `ab3684f3e6` plus Session B's open PRs,
`.tmp/es5/residue-B.jsonl` of the perf lane). Two refusals of the Prepared whole-program path
(`TEST262_COMPILER_PATH=ir`, `--target standalone`):

- `foo.caller = 20` with `foo` a closure-typed local: `property assignment on closure()->dynamic is not in slice 4`
  (`lowerPropertyAssignment`; `dynamicMember` admits a dynamic or raw-externref receiver only). Files `13.2-2-s`,
  `13.2-4-s`, `S13.2.2_A8_T2` (`__gunc.prop = arg2`).
- `throw function () {…}`: `dynamic operation coerce.to_externref of a value of type closure has no Prepared
  intrinsic` (`lowerThrowStatement` coerces the closure struct itself; `carrierKindOf` has no kind for a bare
  closure). Files `try/12.14-14`, `try/12.14-16`.

A function value already has one representation on this lane: `functionObjectDynamicValue`
(`src/ir/functions/function-object-lowering.ts`) packs the closure (`emitCallablePack`) and projects it with
`__ir_dyn_call_box`; `memberCarrier` (the element read's and the compound write's receiver) and
`storedCarrierValue` put a closure onto the carrier through it. The named member write and the throw bypass it.

## Implementation Plan

**Baseline** (my scoped IR run of the 5 files on main `f7a235c5be`, 2026-12-21,
`benchmarks/results/base-closure-results-base-closure.jsonl`): 0 / 5 pass, the two errors above.

**Target structure** — no new representation, no runtime or backend change:

- `src/ir/dynamic/dynamic-member-keys.ts`: `isFunctionObjectReceiver(type, cx)` next to `isRawExternrefReceiver`,
  in its shape: a closure receiver where closures are function objects (`createsFunctionObjects`).
  `MemberKeyContext.resolver` picks that method.
- `src/ir/from-ast.ts`, the four member paths, each beside its `isRawExternrefReceiver` sibling:
  - `dynamicMember` (named write) admits a function-object receiver and takes `memberCarrier` for the receiver,
    which the element read and the compound write already take. Its direct `carrierReceiver` call goes: one
    receiver carrier for every member path.
  - the named read arm of `lowerPropertyAccess`: the raw-externref arm becomes the carrier-receiver arm (raw
    externref or function object) through `memberCarrier`.
  - the element read and the element store arms: the same predicate.
  - `lowerThrowStatement`: a closure payload crosses the carrier through `storedCarrierValue` before the
    externref coercion; the coercion then has a kind (`functionValueOperand`).
- JS-host lane: `createsFunctionObjects` is false there, so every new arm is off; gc output stays byte-identical.

**Acceptance**

- The 5 files pass, or stop at a different, named wall (recorded in Results). Neighbours (the two test262
  directories, ES5 + ES2015 files, run before and after) show no pass → not-pass.
- Semantics: strict `f.caller = 1` / `f.arguments = 1` throw the realm's TypeError (Function.prototype's
  accessors); sloppy own-property create, read and update on a closure agree with Node (named and element
  forms); `throw f` then `catch (e) { e() }` calls the thrown function.
- Code quality: one predicate, used at the four member paths in the same shape as `isRawExternrefReceiver`; the
  receiver carrier of all member paths is `memberCarrier`; no helper with one user; no `func-budget` or
  `loc-budget` grant.
- Regression test `tests/issue-8344-prepared-closure-as-object.test.ts` through the Prepared entry with Node
  agreement.

## Results

Measured by me on 2026-12-21 with scoped IR runs of the test262 runner (`TEST262_COMPILER_PATH=ir`,
`TEST262_TARGET=standalone`, QuickJS, corpus `b363f29d3c`), base = main `f7a235c5be` in a detached worktree, head =
this branch:

| Set | Base | Head |
| --- | --- | --- |
| The 5 cluster files (`benchmarks/results/{base,after}-closure-results-*.jsonl`) | 0 / 5 | 5 / 5 |
| Neighbours: `test/language/statements/function` + `try`, ES5 + ES2015 files, 320 (`nb-base-*`, `nb-head-*`) | 266 / 320 | 270 / 320 |

- The 4 neighbour gains are cluster files (`S13.2.2_A8_T2` is a cluster file outside the 13.2 pair; `12.14-14`,
  `12.14-16`, `13.2-2-s`, `13.2-4-s`). The one other change, `try/S12.14_A18_T7` pass → `compile_timeout (10s)` in the head run, is load
  noise: run alone on the head afterwards it passes (`recheck-head-results-recheck-head.jsonl`). No pass → not-pass.
- After the branch moved onto main `a45100cc3f`, the 5 cluster files were re-run on the moved tree: 5 / 5
  (`after3-closure-results-after3-closure.jsonl`).
- Both neighbour runs were made on a box at load 18–25 with 6 lanes; 5 files timed out at the pool's 10 s compile cap in both
  runs alike (`13.2-15-1`, `13.2-17-1`, `13.2-18-1`, `length-dflt`, `name`).
- Code quality: no budget grant; one predicate at the four member paths and the throw; `nativeIteratorReceiver` is
  gone (folded into `dynamicElementReceiver`).
- Deviations from the plan, after the adversarial review (2026-12-22):
  - The predicate is `isFunctionObjectValue(type, resolver)` in `src/ir/functions/function-object-lowering.ts`,
    beside `createsFunctionObjects`, not `isFunctionObjectReceiver` in `dynamic-member-keys.ts`: the throw asks it
    about a value that is no receiver, and the keys module is not where the lane's function-object predicates live.
    `MemberKeyContext.resolver` still picks `createsFunctionObjects`, so the context's resolver is a `LaneResolver`.
  - `lowerThrowStatement` calls `functionObjectDynamicValue` under the predicate instead of `storedCarrierValue`:
    `storedCarrierValue` would also box an object or class throw onto the dynamic carrier, which changes what the
    catch binding holds for those; the function-value projection is the one representation the closure needs.
  - `lowerElementStore` no longer boxes a raw externref receiver before the object/class arm: the receiver is
    carried by `memberCarrier` inside the dynamic arm, before the key is evaluated, as the element read carries it.
    Same emission (the object/class test emits nothing), one carrier call instead of two.
- Pre-existing wall now reached through a new front door (recorded, not fixed here): a *sloppy* function's
  `f.arguments` read or write on a closure-typed local compiles and traps at run time (`unreachable`, abort site
  `a function's own arguments object`, `accessFunctionArguments` in `src/ir/program/dynamic-realm-calls.ts`),
  where base refused the unit by name; Node returns `null`. The realm installs only `caller` as a sloppy function's
  own key (`SLOPPY_FUNCTION_OWN_CALLER_KEY`); a dynamic receiver (`o.f.arguments`) traps the same way on base. Both
  are failures, so no verdict changes. Fix for a later issue: install an own read-only `arguments: null` beside the
  caller key. Strict `.caller`/`.arguments` and sloppy `.caller` agree with Node.
- Other pre-existing walls the review confirmed unchanged for closure receivers: `F.prototype = {…}` then `new F()`
  (`unknown class "F"`), `for (k in f)` (`for-in receiver of closure has no dynamic carrier`), `String(f)`
  (`String() of closure operand is deferred`). Separate slices.
- Not done: nothing of the cluster. `try/12.14-13` (a thrown function *declaration* that writes `this.x` on the
  global object) stays at the `%GlobalObject%` own-property wall of cluster `C-globalobj`.
