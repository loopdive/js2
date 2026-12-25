---
id: 8117
title: "Root test cases that already failed on main before the gc target was removed (#8112)"
status: ready
created: 2026-12-17
updated: 2026-12-17
priority: low
horizon: l
feasibility: medium
task_type: test
area: tests
language_feature: compiler-internals
goal: architecture
sprint: current
parent: 8057
related: [8112, 8116]
---

# #8117 — Root test cases that already failed on main

[#8112](./8112-gc-pinned-tests-failing-follow-up.md) retargeted the remaining
gc-pinned tests to standalone. 393 cases in 110 files already failed on main
`dcec14cf` + #8111 (Node 25, 2026-12-17) with the gc target, and still fail on
standalone. Root test files run only when a PR changes them (pre-push hook),
so these failures had gone unnoticed. They are marked `it.fails` with a
`(#8117)` note so the files are green and a case that starts passing is
noticed.

Typical causes in the messages: expectations written for the gc default
(before #8089 made standalone the default), refusal or outcome labels that
changed since, `distinct rec groups would be identical` binary-writer errors,
and string results read across the boundary without the text bridge.

## Implementation Plan

Per file: re-measure on current main, then fix the expectation, fix the
compiler (standalone only), or delete a case whose subject no longer exists.
Drop the `it.fails` with each fix.

## Files (count of `(#8117)` sites)

- `tests/class-method-own-property-shadow.test.ts` (5)
- `tests/issue-1058-ambient-performance-global.test.ts` (5)
- `tests/issue-1058-deferred-callable-property-dispatch.test.ts` (1)
- `tests/issue-1058-generic-asserted-write-through.test.ts` (1)
- `tests/issue-1058-generic-base-node-factory.test.ts` (4)
- `tests/issue-1058-generic-callback-result.test.ts` (6)
- `tests/issue-1058-generic-factory-finish-node-flags.test.ts` (1)
- `tests/issue-1058-interface-callback-coercion.test.ts` (1)
- `tests/issue-1058-multifile-generic-callback-registration.test.ts` (7)
- `tests/issue-1058-node-array-vec-projection.test.ts` (1)
- `tests/issue-1058-nullable-vec-projection.test.ts` (2)
- `tests/issue-1058-optional-method-padding.test.ts` (3)
- `tests/issue-1058-parenthesizer-property-identity.test.ts` (1)
- `tests/issue-1058-property-access-chain-carrier.test.ts` (1)
- `tests/issue-1058-sibling-projection-write-through.test.ts` (4)
- `tests/issue-1058-union-type-carrier.test.ts` (1)
- `tests/issue-1211.test.ts` (1)
- `tests/issue-1231.test.ts` (3)
- `tests/issue-2552-annexb-phase2.test.ts` (9)
- `tests/issue-2921.test.ts` (1)
- `tests/issue-2949-recursive-boolean-dynamic.test.ts` (3)
- `tests/issue-2967-engine-convergence.test.ts` (23)
- `tests/issue-2993.test.ts` (1)
- `tests/issue-3214-callable-abi.test.ts` (3)
- `tests/issue-3234-standalone-suppressederror.test.ts` (1)
- `tests/issue-3284-rc2.test.ts` (2)
- `tests/issue-3390.test.ts` (1)
- `tests/issue-3436-standalone-prelude-leak.test.ts` (1)
- `tests/issue-3520-ir-unit-identity.test.ts` (4)
- `tests/issue-3520-vec-support-callable-abi.test.ts` (7)
- `tests/issue-3521-prepared-free-function-routing.test.ts` (1)
- `tests/issue-3521-r2-withdrawal-shapes.test.ts` (6)
- `tests/issue-3522-ir-builtins-retirement.test.ts` (2)
- `tests/issue-3522-ir-class-compile-once.test.ts` (2)
- `tests/issue-3522-ir-cross-owner-free-function.test.ts` (5)
- `tests/issue-3522-ir-nested-class-expression-ownership.test.ts` (2)
- `tests/issue-3522-ir-nested-class-ownership.test.ts` (2)
- `tests/issue-3522-ir-recursive-closure-ownership.test.ts` (2)
- `tests/issue-3522-nested-class-static.test.ts` (3)
- `tests/issue-3523-ir-algorithms-retirement.test.ts` (3)
- `tests/issue-3523-ir-calendar-retirement.test.ts` (6; #8169 flipped the source-level typed DOM ABI occupant to `it`)
- `tests/issue-3523-module-init-discovery-static.test.ts` (5)
- `tests/issue-3523-module-init-single-pass.test.ts` (2)
- `tests/issue-3523-r4m1-string-module-storage.test.ts` (1)
- `tests/issue-3525-multi-prepared-module-init.test.ts` (1)
- `tests/issue-3525-prepared-mixed-presentation.test.ts` (4)
- `tests/issue-3525-prepared-pipeline-boolean-presentation.test.ts` (1)
- `tests/issue-3525-prepared-pipeline-presentation.test.ts` (1)
- `tests/issue-3525-prepared-zero-suspension-rejection.test.ts` (6)
- `tests/issue-3526-f3s3-function-prototype-call-policy.test.ts` (2)
- `tests/issue-3527-async-call-closure.test.ts` (18)
- `tests/issue-3527-linear-suspension-runtime.test.ts` (6)
- `tests/issue-3527-owned-function-finalization.test.ts` (1)
- `tests/issue-3527-settled-owner-runtime.test.ts` (11)
- `tests/issue-3654.test.ts` (1)
- `tests/issue-3655.test.ts` (1)
- `tests/issue-3656.test.ts` (1)
- `tests/issue-3794-ir-dynamic-replace.test.ts` (3)
- `tests/issue-3975.test.ts` (1)
- `tests/issue-3995-hono-class-boundary.test.ts` (15)
- `tests/issue-4106-ir-async-fetch-user.test.ts` (6)
- `tests/issue-4110-ir-fetch-all-parallel.test.ts` (6)
- `tests/issue-4124-ir-final-async.test.ts` (10)
- `tests/issue-4167-async-rejection-identity.test.ts` (4)
- `tests/issue-4259-class-accessor-outer-writeback-ir.test.ts` (2)
- `tests/issue-4260-prepared-provider-transaction.test.ts` (1)
- `tests/issue-4295-runtime-user-class-method-dispatch.test.ts` (1)
- `tests/issue-4297-conditional-closure-parameter-boxing.test.ts` (4)
- `tests/issue-4383-cross-module-scalar-callable.test.ts` (3)
- `tests/issue-4384-merge-group-regressions.test.ts` (4)
- `tests/issue-4384-moment-js-runtime-body.test.ts` (4)
- `tests/issue-4396-target-profile.test.ts` (1)
- `tests/issue-4526-redux-wave10.test.ts` (5)
- `tests/issue-4527.test.ts` (1)
- `tests/issue-4536-jsdoc-optional-number.test.ts` (1)
- `tests/issue-4584-standalone-prepared-class-cutover.test.ts` (1)
- `tests/issue-4588-standalone-timer-shim-cutover.test.ts` (3)
- `tests/issue-4590-bench-loop-prepared-cutover.test.ts` (3)
- `tests/issue-4591-fib-pair-prepared-cutover.test.ts` (2)
- `tests/issue-4612-fnctor-instance-return-parity.test.ts` (1)
- `tests/issue-4755-module-lexical-assignment-tdz.test.ts` (4)
- `tests/issue-4759-module-namespace.test.ts` (1)
- `tests/issue-5199-generator-prepared-admission.test.ts` (1)
- `tests/issue-5253.test.ts` (1)
- `tests/issue-5297-compat-dynamic-support.test.ts` (1)
- `tests/issue-5313-with-scan-gating.test.ts` (1)
- `tests/issue-5325-getprototypeof-wasmgc-carriers.test.ts` (2)
- `tests/issue-5329-tuple-rest-carrier.test.ts` (3)
- `tests/issue-5330-bare-builtin-namespace-import.test.ts` (2)
- `tests/issue-5334-rest-param-callable-runtime-bridge.test.ts` (7)
- `tests/issue-5347-getprototypeof-compiled-class-instance.test.ts` (4)
- `tests/issue-6422-array-from-host-typed-array-view.test.ts` (4)
- `tests/issue-6846-nested-leading-await-replay.test.ts` (1)
- `tests/issue-6847-async-for-of-continue-destructuring.test.ts` (3)
- `tests/issue-6859-async-assigned-param-across-await.test.ts` (1)
- `tests/issue-6872-marked-hooks-residual.test.ts` (5)
- `tests/issue-7020-literal-expando-bag-tuple-isarray.test.ts` (2)
- `tests/issue-7106-member-closure-shapes.test.ts` (1)
- `tests/issue-7126-void-method-return.test.ts` (1)
- `tests/issue-7144-operand-admissibility.test.ts` (1)
- `tests/issue-7195-ir-callback-argument-closures.test.ts` (2)
- `tests/issue-7354-f0-dead-top-level-bindings.test.ts` (1)
- `tests/issue-7354-fa-function-values.test.ts` (3)
- `tests/issue-7354-h-script-var-dynamic-home.test.ts` (2)
- `tests/issue-7354-str-strings.test.ts` (1)
- `tests/issue-7354-str2-to-string.test.ts` (1)
- `tests/issue-7354-ty-typeof-comparisons.test.ts` (1)
- `tests/issue-7625-module-namespace-import-binding.test.ts` (1)
- `tests/module-eval-mirror-global-attributes.test.ts` (4)
- `tests/standalone-cutover-audit.test.ts` (2)

## Added 2026-12-19 by #8178

50 more cases in 14 files, red on main `400258b4` (Node 22, 2026-12-19) and found when the bridge move
([#8178](./8178-ir-bridge-out-of-src-ir.md)) repointed their imports. Most pin the host lane that left main with
#8057. Same marking, same plan.

- `tests/issue-3053-u1-ir-member-read.test.ts` (1)
- `tests/issue-3520-class-support-callable-abi.test.ts` (1)
- `tests/issue-3526-boundary-residuals.test.ts` (7)
- `tests/issue-3526-number-boundary-intrinsics.test.ts` (3)
- `tests/issue-3526-string-boundary-charcodeat.test.ts` (4)
- `tests/issue-3526-string-boundary-compare.test.ts` (2)
- `tests/issue-3526-string-boundary-concat.test.ts` (3)
- `tests/issue-3526-string-boundary-eq.test.ts` (3)
- `tests/issue-3526-string-boundary-len.test.ts` (3)
- `tests/issue-4102-program-abi-closure-support.test.ts` (1)
- `tests/issue-4486.test.ts` (8, four of them rows of one loop)
- `tests/issue-3518-native-string-number-resources.test.ts` (10, eight of them rows of one `each`)
- `tests/issue-3521-r2-withdrawal-multi-source.test.ts` (1)
- `tests/issue-3526-string-boundary-schema.test.ts` (3)

## Added 2026-12-19 by #8179

12 more cases in 3 files, red on main `6608216b` (Node 22, 2026-12-19) and found when the selector move
([#8179](./8179-ir-selector-out-of-src-ir.md)) repointed their imports. Same marking, same plan.

- `tests/ir-scaffold.test.ts` (1)
- `tests/issue-1182.test.ts` (10, two loops over the same five cases)
- `tests/issue-1372-ir-destructuring-params.test.ts` (1)

### Second batch for #8179 (merge queue, 2026-12-19)

The merge queue runs the first 20 changed root test files of each of its three shards plus the pinned ones (76 files
here), the pre-push hook
only the first 20. 69 more cases in 21 files are red on main `8be6e50e` under Node 25 and Node 22
(`JS2WASM_EVAL_ENGINE=interpreter`, 2026-12-19), with the same verdict per case on the branch. Same marking, same plan.

- `tests/issue-2781.test.ts` (5)
- `tests/issue-2782.test.ts` (3)
- `tests/issue-2790.test.ts` (5)
- `tests/issue-2856-builtins-component.test.ts` (5)
- `tests/issue-2856-extern-in-ir.test.ts` (2)
- `tests/issue-2856-shape-attribution.test.ts` (1)
- `tests/issue-2857.test.ts` (1)
- `tests/issue-2949-direct-member-equality.test.ts` (1)
- `tests/issue-2949-slice3b-any-dynamic.test.ts` (1)
- `tests/issue-2952-slice3.test.ts` (3)
- `tests/issue-2952-slice5.test.ts` (1)
- `tests/issue-2952-slice6.test.ts` (16, ten of them in two loops)
- `tests/issue-2956.test.ts` (4)
- `tests/issue-2972.test.ts` (5)
- `tests/issue-3000.test.ts` (2)
- `tests/issue-3053-u2-claim-flip.test.ts` (4)
- `tests/issue-3142.test.ts` (3)
- `tests/issue-3497-linear-jsdoc-landing-signatures.test.ts` (1)

## Added 2026-12-19 by #8180

4 more cases in 1 file, red on main `8be6e50e` (Node 22, 2026-12-19) and found when the side-backend move
([#8180](./8180-side-backends-to-src-experimental.md)) repointed its imports. Same marking, same plan. (Six more
cases in three files that this move also touches are in the #8179 list above.)

- `tests/issue-3288.test.ts` (4)
- `tests/issue-3499-porffor-typed-bitwise-composites.test.ts` (2)
- `tests/issue-3500-linear-ir-recursive-call-graph-type-evidence.test.ts` (3, one loop)
- `tests/issue-3502-string-contract.test.ts` (1)

## Added 2026-12-19 by #8181

34 more cases in 12 files, red on main `56ac691f` under Node 25 (`JS2WASM_EVAL_ENGINE=interpreter`, 2026-12-19) with
the same verdict per case on the branch. They are in the 76 changed root test files the merge queue runs for
([#8181](./8181-ir-topic-subdirectories.md)), which repoints their imports. Same marking, same plan.

- `tests/issue-2682.test.ts` (7)
- `tests/issue-3518-allocation-runtime-seam.test.ts` (1)
- `tests/issue-3518-certified-delay-source-admission.test.ts` (1)
- `tests/issue-3518-checked-delay-combinator-reservations.test.ts` (4, one loop)
- `tests/issue-3518-native-boolean-boxes.test.ts` (3, one loop)
- `tests/issue-3518-native-number-format-resources.test.ts` (3, the `inventory` rows of one loop)
- `tests/issue-3518-native-promise-inventory-planning.test.ts` (4, one loop)
- `tests/issue-3518-native-promise-inventory.test.ts` (5, four in one loop)
- `tests/issue-3518-native-ref-cell-consumer.test.ts` (1)
- `tests/issue-3518-native-source-closure-consumer.test.ts` (1)
- `tests/issue-3518-native-string-number-source-admission.test.ts` (3, two in one loop)
- `tests/issue-3518-native-string-output-consumer.test.ts` (1)
- `tests/issue-3518-semantic-verification-ownership.test.ts` (1; red on main 131bea67ae, 2026-12-25)

## Added 2026-12-22 by #8547

4 more cases in 1 file, red on main `7220feebbe` (Node 22, 2026-12-22). Three assert that a class extending a function is
refused, which now compiles; `Function.isPrototypeOf(X)` then answers false for `class X extends GeneratorFunction`, a
wrong answer that needs its own fix. Same marking, same plan.

- `tests/issue-8138-ir-generator-function-constructor.test.ts` (4, two loops)
