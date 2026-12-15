---
id: 8004
title: "Prepared IR path: a name nothing binds reads the global object at run time (Float16Array, structuredClone)"
status: done
assignee: ttraenkler/claude-ir-absent-globals
created: 2026-12-15
updated: 2026-12-15
completed: 2026-12-15
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7978, 7354, 7363]
---

# #8004 — unbound global names on the Prepared path

## Problem

Measured 2026-12-15 on #7978's branch (`claude/ir-typedarrays`, da036fa4), 249-file ES2015 `built-ins/TypedArray*`
subset: 226 files stop at compile time with `identifier "Float16Array" is not in scope`. The harness
`testTypedArray.js` feature-tests `typeof Float16Array !== 'undefined'` (and `BigInt64Array`, `BigUint64Array`),
and the test262 runtime shim's `$262.detachArrayBuffer` tests `typeof structuredClone`.

`typeof X` of a name nothing binds was answered only by a closed-world proof (`builtin-global-binding.ts`,
`absent`): no code can create `X` as a global property. That proof cannot succeed on these programs, and not only
because the harness calls `Object.getPrototypeOf` (a reflective route):

- the runtime shim survives dead-binding elision (`testTypedArray.js`'s `obj[Symbol.iterator] = …` is a computed
  capability that keeps every script `var`), so `$262.global = globalThis` hands the global object on and
  `$262.evalScript` holds an `eval` of unseen text;
- `copyIntoArrayBuffer`'s `destView[i] = srcView[i]` is a store under an unknown key on a non-fresh receiver;
- `testTypedArrayConversions` reads `byteConversionValues.values`, a mention of the key writer `Object.values`.

Making the proof see through these would mean proving the shim dead and widening `realm-member-writes.ts`'s
freshness and writer rules, each its own soundness argument. The specification needs none of it.

## Implementation Plan

§9.1.1.4 a global name resolves through the global Environment Record, whose object record's HasBinding is
HasProperty on the global object (§9.1.1.2.1). The Prepared native realm holds that object (`%GlobalObject%`, with
[[Prototype]] %Object.prototype%), and the IR already reads a global direct eval's `var` through it (#7363,
`readEvalGlobalVar`). So a name nothing binds reads the global object when the static proof fails:

- **`builtin-global-binding.ts`**: `absent` becomes `unboundGlobal`, one predicate with two answers
  (`UnboundGlobalName`): `"absent"` (the unchanged proof: `typeof` folds to "undefined") or `"global-object"` (the
  read asks the global object). The name test is shared, not copied: `realmGlobalMayHold` (below). It answers
  nothing where a scope between the read and the global environment may gain a binding no source spells: an
  enclosing `with`, or a direct eval of unseen text in an enclosing function or the Script.
- **`program/builtin-prototype-keys.ts`**: `realmGlobalMayHold(name)` and `isUnheldGlobalName(name)`, the one test
  of "the realm's global object may hold this name before code runs". It replaces the inline copy in
  `native-realm-requirements.ts`'s collision check and the inline test in the old `absent`. Unheld: #7978's
  `UNHELD_TYPED_ARRAY_CONSTRUCTORS` and the new `HOST_ONLY_GLOBAL_NAMES` (`shared/contracts/provided-global-name.ts`:
  `structuredClone`, the timers, `queueMicrotask`, `process`), names a realm with no host never holds.
- **`identifier-read.ts`**: the kind `eval-global-property` becomes `global-object-property` (it is no longer only
  eval's) and is also the answer for `"global-object"`. The resolver method `unresolvedNameIsAbsent` becomes
  `unboundGlobalName`.
- **`from-ast.ts`** call dispatch: `readsDynamicModuleCallee`, which already routes a callee read through a global
  property (#7363) to `lowerBindingCall` (read the value, call it with `this` undefined), also takes such a name
  (`function-object-lowering.ts`'s `callsGlobalObjectProperty`), where the program creates a function value (the resolver's `createsFunctionValues`; without one no dispatcher
  exists and the call keeps its by-name refusal): `$262.detachArrayBuffer`'s guarded `structuredClone(…)` no longer
  makes the whole shim function abort. `function-object-lowering.ts`'s `readsDynamicGlobal` counts a global-object
  read (#7363's and this one) as a dynamic leaf, so `bindingHoldsDynamic` and the carrier-leaf analysis agree with
  the read's lowering.
- **`literal-dynamic-code-lowering.ts`**: `readEvalGlobalVar` asks HasProperty (`js.object.has`), not
  HasOwnProperty, as §9.1.1.2.1 does, so a key code adds to `Object.prototype` resolves too.

Not changed: what the realm can do with a global-object write of a key it does not model (it aborts by name, as
before), the JS-host lane (the resolver arm is `nativeDynamicLane` only, so gc output is unchanged).

Acceptance:

- correctness: `tests/issue-8004-prepared-unbound-globals.test.ts` (Node agreement in a fresh realm): `typeof` of an
  unheld or undeclared name, ReferenceError on a read, an `Object.prototype` key found, an unmodelled global write
  still aborts by name, no BigInt TypedArray constructor;
- no ES5 pass → not-pass on the 1,200-file sample;
- code quality: one predicate answers both "absent" and "read the global object" (no second absent-proof), the name
  test exists once (`realmGlobalMayHold`), the lowering reuses #7363's read.

## Adversarial review

Fresh-context review, 2026-12-15 (correctness verdict: met, about 75 probes). Findings and resolutions:

| Finding | Resolution |
| --- | --- |
| should-fix: the new call arm in `lowerCall` duplicates `readsDynamicModuleCallee`, which already routes a callee read through a global property to `lowerBindingCall` | Arm and its +2 `loc-budget-allow` grant dropped. `function-object-lowering.ts`'s `callsGlobalObjectProperty` (Script property, #7363 eval `var`, #8004 global-object name) is the one test `readsDynamicModuleCallee` asks; `readsDynamicGlobal` also counts #7363's and #8004's global-object reads, so `bindingHoldsDynamic` and the carrier-leaf analysis treat them as dynamic leaves |
| should-fix: `enclosingScopeMayBindUnseen`'s `directEvalCalls` + `WeakMap` is a second per-file walk | Removed. `shared/intrinsic-prototype-writes.ts` exposes `sourceDirectEvalCallees`, the direct-call subset of the walk's `dynamicCodeReferences`; `isDirectEvalCall` is a type guard |
| nit: a call of a global-object name in a program that creates no function value failed late (`js.closure.call … has no Prepared intrinsic`) | The callee route needs the resolver's new `createsFunctionValues` (`ProgramObjects.functions`); otherwise the call keeps the base's by-name refusal (`direct call to "missingFn" has no exact AST-site plan`). Test case added |
| nit: comment said `Function` declares into the global environment | Reworded: an indirect eval's `var` and function declarations become global-object properties |
| nit: inline `import("…").UnboundGlobalName` in `IrFromAstResolver` | Top-level `import type` |
| nit: `HOST_ONLY_GLOBAL_NAMES` repeats 7 entries of `GLOBAL_VALUE_NAMES` | `GLOBAL_VALUE_NAMES` spreads `HOST_ONLY_GLOBAL_NAMES` (the duplicate `globalThis` entry dropped) |
| nit: stale message "eval property collides with an intrinsic"; 176-char test comment line | Message names what it checks now ("a global-object property read names a global the realm holds"); comment rewrapped |

## Result

Prepared census (`scripts/ir-census/prepared-census.mts --harness real`), 2026-12-15, base = #7978's branch
`claude/ir-typedarrays` da036fa4, branch = this change on top of it:

| Subset | base | branch |
| --- | --- | --- |
| 249 `built-ins/TypedArray*` files (ES2015) | 10 pass, 11 fail, 228 compile_error (226 `Float16Array` not in scope) | 10 pass, 235 fail, 4 compile_error |
| 60 ES2015 files including `detachArrayBuffer.js` (outside the 249) | 0 pass, 36 fail, 24 compile_error | 14 pass, 45 fail, 1 compile_error |
| ES5 1,200-file sample (`/home/user/lanes/s5.txt`) | 961 pass | 962 pass, 0 pass → not-pass |

The 224 TypedArray files that now compile all stop at the same run-time abort in the harness's module code: `call
through a value of a built-in the realm cannot call`, from `Array.prototype.concat`, which the realm leaves out of a
program that names `Symbol` (`dynamic-prototype-methods.ts`, `!objects.namesSymbol`; `source-plain-objects.ts` drops
`concat` from the method values) because `@@isConcatSpreadable` is not modelled. Repro: `var a = [1]; var b =
a.concat([2]); var s = Symbol.iterator;`. That is the next slice: IsConcatSpreadable (§23.1.3.2.1) in
`dynamic-array-concat.ts`.

After the review fixes, merged with main 61933021 (2026-12-15): the 249 `built-ins/TypedArray*` files 12 pass, 234
fail, 3 compile_error (no pass → not-pass against the run above); the ES5 1,200-file sample 979 pass, 0 pass →
not-pass against `/home/user/lanes/s5.jsonl` (main 68cde243, 959 pass).

Tests: `tests/issue-8004-prepared-unbound-globals.test.ts`.
