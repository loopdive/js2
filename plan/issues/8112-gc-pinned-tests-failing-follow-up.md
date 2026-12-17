---
id: 8112
title: "Test files still pinned to the removed gc target (follow-up of #8111)"
status: ready
created: 2026-12-17
updated: 2026-12-17
priority: medium
horizon: l
feasibility: medium
task_type: test
area: tests
language_feature: compiler-internals
goal: architecture
sprint: current
parent: 8057
related: [8110, 8111]
---

# #8112 — Test files still pinned to the removed gc target

After [#8111](./8111-retarget-gc-pinned-tests.md) and
[#8110](./8110-reject-gc-target.md), these test files still compile with
`target: "gc"` (or pass `"gc"` as a lane), which is now a compile error
naming branch `js-host-mode`. Each one either failed on main already on the
measuring box (main `dcec14cf`, Node 22) or fails some case when retargeted
to standalone, so #8111 could not change it without the pre-push hook
refusing it.

Per file: retarget to standalone when the test is about language semantics
(`tests/equivalence/standalone-helpers.ts`), delete when it tests host-only
behaviour (host imports, value bridge, accelerators, gc byte identity, gc vs
standalone parity), `it.fails` plus an issue for a real standalone gap.
Not every listed file is broken: some only name a lane `"gc"` with default
options, a V8 `gc` function or a lowering strategy called `"gc"`.

## Implementation Plan

Measure each file on current main first (Node 25 like CI where possible);
then triage as above, a batch of files per PR.

## Files (grep on #8111's branch)

- `tests/async-frame-host-throw-rejects.test.ts`
- `tests/class-method-own-property-shadow.test.ts`
- `tests/class-vararg-bridge-export.test.ts`
- `tests/cross-backend-diff.test.ts`
- `tests/dogfood/marked-runtime.test.ts`
- `tests/dogfood/upstream-standalone-lane.test.ts`
- `tests/es5-array-new-filter-holes.test.ts`
- `tests/es5-string-coercion-residuals.test.ts`
- `tests/issue-1004.test.ts`
- `tests/issue-1058-ambient-performance-global.test.ts`
- `tests/issue-1058-deferred-callable-property-dispatch.test.ts`
- `tests/issue-1058-generic-asserted-write-through.test.ts`
- `tests/issue-1058-generic-base-node-factory.test.ts`
- `tests/issue-1058-generic-callback-result.test.ts`
- `tests/issue-1058-generic-factory-finish-node-flags.test.ts`
- `tests/issue-1058-host-builtin-function-value.test.ts`
- `tests/issue-1058-interface-callback-coercion.test.ts`
- `tests/issue-1058-multifile-generic-callback-registration.test.ts`
- `tests/issue-1058-node-array-vec-projection.test.ts`
- `tests/issue-1058-nullable-vec-projection.test.ts`
- `tests/issue-1058-optional-method-padding.test.ts`
- `tests/issue-1058-parenthesizer-property-identity.test.ts`
- `tests/issue-1058-property-access-chain-carrier.test.ts`
- `tests/issue-1058-recursive-struct-narrowing.test.ts`
- `tests/issue-1058-sibling-projection-write-through.test.ts`
- `tests/issue-1058-union-type-carrier.test.ts`
- `tests/issue-1211.test.ts`
- `tests/issue-1231.test.ts`
- `tests/issue-2515.test.ts`
- `tests/issue-2552-annexb-phase2.test.ts`
- `tests/issue-2693-host-delegated-select.test.ts`
- `tests/issue-2949-concrete-arg-dynamic-param.test.ts`
- `tests/issue-2949-recursive-boolean-dynamic.test.ts`
- `tests/issue-2949-slice3-dynamic-lowering.test.ts`
- `tests/issue-2967-engine-convergence.test.ts`
- `tests/issue-2992-accessor-widening.test.ts`
- `tests/issue-2993.test.ts`
- `tests/issue-3053-u1-ir-member-read.test.ts`
- `tests/issue-3074.test.ts`
- `tests/issue-3087.test.ts`
- `tests/issue-3214-callable-abi.test.ts`
- `tests/issue-3234-standalone-suppressederror.test.ts`
- `tests/issue-3281.test.ts`
- `tests/issue-3284-rc2.test.ts`
- `tests/issue-3369.test.ts`
- `tests/issue-3390.test.ts`
- `tests/issue-3420-species-result-store.test.ts`
- `tests/issue-3436-standalone-prelude-leak.test.ts`
- `tests/issue-3489-test262-module-goal.test.ts`
- `tests/issue-3491-test262-fyi-module-fixtures.test.ts`
- `tests/issue-3492-test262-fyi-top-level-await-parity.test.ts`
- `tests/issue-3496-fyi-original-harness-module-init.test.ts`
- `tests/issue-3504-test262-fyi-module-goal.test.ts`
- `tests/issue-3505-host-compilemulti-harness-callable-init.test.ts`
- `tests/issue-3506-test262-fyi-negative-fixtures.test.ts`
- `tests/issue-3510-test262-fyi-two-lane-cli.test.ts`
- `tests/issue-3518-runtime-producers.test.ts`
- `tests/issue-3518-whole-program-route-audit.test.ts`
- `tests/issue-3520-ir-unit-identity.test.ts`
- `tests/issue-3520-vec-support-callable-abi.test.ts`
- `tests/issue-3521-prepared-free-function-routing.test.ts`
- `tests/issue-3521-r2-withdrawal-shapes.test.ts`
- `tests/issue-3522-ir-builtins-retirement.test.ts`
- `tests/issue-3522-ir-class-compile-once.test.ts`
- `tests/issue-3522-ir-cross-owner-free-function.test.ts`
- `tests/issue-3522-ir-nested-class-expression-ownership.test.ts`
- `tests/issue-3522-ir-nested-class-ownership.test.ts`
- `tests/issue-3522-ir-recursive-closure-ownership.test.ts`
- `tests/issue-3522-nested-class-static.test.ts`
- `tests/issue-3522-private-method-call-sites.test.ts`
- `tests/issue-3522-super-accessor.test.ts`
- `tests/issue-3523-ir-algorithms-retirement.test.ts`
- `tests/issue-3523-ir-calendar-retirement.test.ts`
- `tests/issue-3523-ir-module-init-compile-once.test.ts`
- `tests/issue-3523-module-init-discovery-static.test.ts`
- `tests/issue-3523-module-init-single-pass.test.ts`
- `tests/issue-3523-r4m1-string-module-storage.test.ts`
- `tests/issue-3525-multi-prepared-module-init.test.ts`
- `tests/issue-3525-prepared-finalization-descriptors.test.ts`
- `tests/issue-3526-f3s3-function-prototype-call-policy.test.ts`
- `tests/issue-3527-async-call-closure.test.ts`
- `tests/issue-3527-linear-suspension-runtime.test.ts`
- `tests/issue-3527-owned-function-finalization.test.ts`
- `tests/issue-3527-settled-owner-runtime.test.ts`
- `tests/issue-3529-integration-preflight.test.ts`
- `tests/issue-3540-function-tostring-source-facade.test.ts`
- `tests/issue-3565.test.ts`
- `tests/issue-3599-fyi-source-executor-reuse.test.ts`
- `tests/issue-3654.test.ts`
- `tests/issue-3655.test.ts`
- `tests/issue-3656.test.ts`
- `tests/issue-3766-string-indexof-receiver-coercion.test.ts`
- `tests/issue-3787-ir-string-fromcharcode.test.ts`
- `tests/issue-3789-ir-dynamic-param-slots.test.ts`
- `tests/issue-3790-ir-dynamic-string-loop.test.ts`
- `tests/issue-3794-ir-dynamic-replace.test.ts`
- `tests/issue-3795-ir-dynamic-member-set.test.ts`
- `tests/issue-3975.test.ts`
- `tests/issue-3995-hono-class-boundary.test.ts`
- `tests/issue-4106-ir-async-fetch-user.test.ts`
- `tests/issue-4110-ir-fetch-all-parallel.test.ts`
- `tests/issue-4124-ir-final-async.test.ts`
- `tests/issue-4167-async-rejection-identity.test.ts`
- `tests/issue-4208-update-to-number-ir.test.ts`
- `tests/issue-4259-class-accessor-outer-writeback-ir.test.ts`
- `tests/issue-4260-prepared-provider-transaction.test.ts`
- `tests/issue-4295-runtime-user-class-method-dispatch.test.ts`
- `tests/issue-4297-conditional-closure-parameter-boxing.test.ts`
- `tests/issue-4383-cross-module-scalar-callable.test.ts`
- `tests/issue-4384-merge-group-regressions.test.ts`
- `tests/issue-4384-moment-js-runtime-body.test.ts`
- `tests/issue-4396-target-profile.test.ts`
- `tests/issue-4508.test.ts`
- `tests/issue-4526-redux-wave10.test.ts`
- `tests/issue-4527.test.ts`
- `tests/issue-4536-jsdoc-optional-number.test.ts`
- `tests/issue-4584-standalone-prepared-class-cutover.test.ts`
- `tests/issue-4588-standalone-timer-shim-cutover.test.ts`
- `tests/issue-4590-bench-loop-prepared-cutover.test.ts`
- `tests/issue-4591-fib-pair-prepared-cutover.test.ts`
- `tests/issue-4612-fnctor-instance-return-parity.test.ts`
- `tests/issue-4616-node-builtin-named-value-import.test.ts`
- `tests/issue-4755-module-lexical-assignment-tdz.test.ts`
- `tests/issue-4759-fyi-self-namespace-routing.test.ts`
- `tests/issue-4759-module-namespace.test.ts`
- `tests/issue-5199-generator-prepared-admission.test.ts`
- `tests/issue-5253.test.ts`
- `tests/issue-5267-finally-reentry.test.ts`
- `tests/issue-5297-compat-dynamic-support.test.ts`
- `tests/issue-5312-uninitialised-field-reads-undefined.test.ts`
- `tests/issue-5313-with-scan-gating.test.ts`
- `tests/issue-5321-namespace-host-reexport.test.ts`
- `tests/issue-5325-getprototypeof-wasmgc-carriers.test.ts`
- `tests/issue-5329-tuple-rest-carrier.test.ts`
- `tests/issue-5330-bare-builtin-namespace-import.test.ts`
- `tests/issue-5334-rest-param-callable-runtime-bridge.test.ts`
- `tests/issue-5339-iife-return-in-catch.test.ts`
- `tests/issue-5342-module-global-capability-probe.test.ts`
- `tests/issue-5342-object-literal-host-builtin-property.test.ts`
- `tests/issue-5347-getprototypeof-compiled-class-instance.test.ts`
- `tests/issue-5367-await-promise-all-inline.test.ts`
- `tests/issue-5383-standalone-temporal-provider.test.ts`
- `tests/issue-5385-test262-native-lane.test.ts`
- `tests/issue-6421-static-builtin-spread-args.test.ts`
- `tests/issue-6422-array-from-host-typed-array-view.test.ts`
- `tests/issue-6425-node-lane-textencoder-construct.test.ts`
- `tests/issue-6436-plain-call-ambient-this.test.ts`
- `tests/issue-6438-raw-exports-struct-decode.test.ts`
- `tests/issue-6450-node-builtin-named-call.test.ts`
- `tests/issue-6651-namespace-instanceof-object.test.ts`
- `tests/issue-6676-standalone-dynamic-function-no-provider.test.ts`
- `tests/issue-6790-runtime-registries.test.ts`
- `tests/issue-6834-module-self-import-graph.test.ts`
- `tests/issue-6846-nested-leading-await-replay.test.ts`
- `tests/issue-6847-async-for-of-continue-destructuring.test.ts`
- `tests/issue-6859-async-assigned-param-across-await.test.ts`
- `tests/issue-6864-empty-parenthesized-expression.test.ts`
- `tests/issue-6872-marked-hooks-residual.test.ts`
- `tests/issue-6875-extern-get-native-string-receiver.test.ts`
- `tests/issue-6884-class-bridge-arg-unwrap.test.ts`
- `tests/issue-6885-host-heterogeneous-array-literal.test.ts`
- `tests/issue-6931-standalone-host-loose-eq.test.ts`
- `tests/issue-6939-for-head-boxed-var.test.ts`
- `tests/issue-6944-proto-chain-fnctor-instance.test.ts`
- `tests/issue-6972-arguments-companion-slot.test.ts`
- `tests/issue-7020-literal-expando-bag-tuple-isarray.test.ts`
- `tests/issue-7066-concat-select-desync.test.ts`
- `tests/issue-7106-member-closure-shapes.test.ts`
- `tests/issue-7106-module-init-chunks.test.ts`
- `tests/issue-7106-module-init-string-position-args.test.ts`
- `tests/issue-7106-prophelper-dyn-delete.test.ts`
- `tests/issue-7106-regexp-literal-host-free.test.ts`
- `tests/issue-7106-vector-index-semantics.test.ts`
- `tests/issue-7126-void-method-return.test.ts`
- `tests/issue-7144-operand-admissibility.test.ts`
- `tests/issue-7188-ir-only-presentation-internal-declarations.test.ts`
- `tests/issue-7190-prophelper-not-and-logical.test.ts`
- `tests/issue-7195-ir-callback-argument-closures.test.ts`
- `tests/issue-7265-ir-move-only-bool-call-into-dynamic.test.ts`
- `tests/issue-7269-ir-property-helper-alias-call-vardecls.test.ts`
- `tests/issue-7305-dynamic-function-value-call.test.ts`
- `tests/issue-7354-f0-dead-top-level-bindings.test.ts`
- `tests/issue-7354-fa-function-values.test.ts`
- `tests/issue-7354-str-strings.test.ts`
- `tests/issue-7354-str2-to-string.test.ts`
- `tests/issue-7354-t2-string-number-add.test.ts`
- `tests/issue-7354-ty-typeof-comparisons.test.ts`
- `tests/issue-7361-typeof-static.test.ts`
- `tests/issue-7375-compound-non-numeric-rhs.test.ts`
- `tests/issue-7624-block-scoped-bindings.test.ts`
- `tests/issue-7625-module-namespace-import-binding.test.ts`
- `tests/issue-7632-runtime-eval-binding-sync.test.ts`
- `tests/issue-7643-runtime-eval-abi-finality.test.ts`
- `tests/issue-7857-generator-select-refusal.test.ts`
- `tests/issue-8043-standalone-nonextensible-grow.test.ts`
- `tests/module-eval-mirror-global-attributes.test.ts`
- `tests/standalone-cutover-audit.test.ts`
- `tests/stress/eslint-tier1.test.ts`
- `tests/test262-edition-ratchet.test.ts`
- `tests/test262-harness-truth-table.test.ts`
- `tests/test262-prepared-entry.test.ts`
