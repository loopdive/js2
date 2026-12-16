---
id: 8029
title: "Reuse live function property checks and guard forwarded source calls"
status: done
completed: 2026-12-16
created: 2026-12-16
updated: 2026-12-16
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
sprint: current
goal: performance
parent: 7682
related: [7981, 8013, 8027, 8028]
assignee: "ttraenkler/codex"
---

# Reuse live function property checks and guard forwarded source calls

## Evidence

On 16 December main `bb32317a9e54e` has the same compiler and driver as `6f1aa80ed1f98`. In a warm full parse of unchanged Acorn 8.16.0 with the standalone Prepared O4 artifact `fcae61c6a73f`, the realm lookup function ran 171,341 times. The fixed four-argument dispatcher ran 32,468 times, all from a single function forwarding through Function.prototype.call. The five-argument replacement arm ran zero times. A second instrumented build with [saved fields](https://github.com/loopdive/js2/pull/8106) gave the same counts. In four profiles of the second uninstrumented module under CPU sampling, 810 of 34,216 samples were under property reads for the constructor prototype or the forwarder's call property. Those shares are not a prediction of savings. Native JS inlines the constructor at startNode. The Wasm call site checks the selected call method but does not pass its saved target through the existing guarded-entry analysis.

## Implementation Plan

1. In `src/ir/program/function-value-projection.ts`, `dynamic-value-legalization.ts` and `dynamic-prototype-methods.ts`, share the existing source binding hint between construction and the already guarded Function.prototype.call arm. Reuse the private closure tag, capture and actual-argument ABI, ambiguity rejection and the ordinary dispatcher on mismatch. Keep the saved receiver, method read, order of argument effects and replacement arm. No additional program walk or assumption of stable bindings. Avoid competing with the independent call analysis coordinated with Session C.
2. In `src/runtime/wasmgc/values/hinted-data-get.ts` reuse the current live descriptor checks and bounded absence proof for an authenticated source function's own bag and the current Function.prototype bag. Keep the generic Get as continuation before any user code. No cached value, new object field, unguarded prototype or shortcut for builtin metadata. Preserve the existing first ordinary block required by training and the closed projection.
3. Exercise hits, misses, method shadowing, inherited and own getters, exceptions, argument effects, rebinding, omitted arguments and prototype replacement in compiled fixtures. Check runtime activation separately. Compare the changes singly and together against duplicate controls, native V8 and direct Wasm with the same full parser input. Measure phase times, O4 bytes and heap separately. Check ASTs, public APIs, both token streams, mutations, JS environment byte parity and scoped test262 across editions. Quality requires shared guards, bounded code growth, no new dispatcher or application-specific predicates. Keep only changes with verified uses and correct continuation.

## Results on 16 December 2026

A forwarded call uses the saved function and the existing guarded entry convention only after checking the actual `.call` method. A replaced method, ambiguous origin, unexpected callee or observable new.target retains its original path. This change uses no new dispatcher or extra program traversal. A source function and its implicit parent reuse the ordinary live data read, authenticated by the existing closure matcher. A failed slot hint alone never permits following the parent. Collisions, accessors and missing proof resume the original Get. No binding, property value or prototype is frozen.

### Execution and generated code

Separate instrumented copies of the O4 modules compared main `733f86bb933da` with both changes. Over one full warm parse, the realm lookup count fell from 171,341 to 76,891 and ordinary own-property searches from 833,448 to 685,681. The closure matcher increased from 319,622 to 321,089. Calls to the general four-argument dispatcher fell from 32,468 to zero, with 32,468 calls to the guarded entry instead. The replacement arm remained cold. The pair writer still ran 74,359 times, including 32,468 in finishNodeAt. These are counts, not time estimates.

In arm64 TurboFan code, finishNode moved from 600 bytes to 668 (336 for native JS). The body of finishNodeAt moved from 7,396 bytes to 7,392 (572 for JS), with 602 static loads, 126 stores and 192 direct call instructions left in the Wasm body, versus 44, 6 and 7 for JS. Node was still 12,880 bytes and startNode 3,092, while JS inlined Node into the 864-byte startNode. This change removes a dynamic dispatch, but leaves most of the data access and conversion work inside the callees.

### End-to-end results

Unmodified Acorn 8.16.0 parsed its own ECMAScript 2025 module on arm64 Node 25.9.0. SHA-256 for both source and input was `efb0124a960b34d53f9928c4926bfcfd300bb6a3d7ab64ee949b3a8bed1c7e5f`. All IR builds were standalone Prepared, with zero imports and no abort bodies. Binaryen O4 omitted the unsupported flatten pass for standardized try_table. A fresh compile after reusing both existing closure root helpers reproduced the raw bytes (`710552f9627d9353f1e10eb95346c654f5c516ba0a48430b60a2a1e02732de50`). The measured O4 SHA-256 is `d53689923dd25c67893d94d5d476d40744da7be06f288bc47079668bcf107235`.

The first five rows isolate the changes before [the saved reader](https://github.com/loopdive/js2/pull/8106), using the compiler at `bb32317a9e54e`. The two main rows compare the actual integration with that reader. Six rotated groups used separate processes per build, 20 warmups and 15 paired blocks of two full parses. Values are medians of group medians, except compiler and O4 times which are single observations under differing loads. Load measures Wasm compilation or JS import. The direct module was reused.

| Build | Compiler s | O4 s | Process and harness ms | Read and hash ms | Load ms | Init ms | First parse ms | Warm ms | Thread CPU ms | Speed / V8 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Base | 30.97 | 32.17 | 31.890 | 1.973 | 9.900 | 21.099 | 130.359 | 31.144 | 31.152 | 0.126 |
| Identical base | — | — | 32.895 | 3.533 | 9.672 | 20.940 | 130.306 | 30.935 | 30.946 | 0.127 |
| Forwarding | 31.76 | 32.39 | 32.589 | 5.184 | 9.557 | 21.387 | 127.243 | 30.855 | 30.858 | 0.127 |
| Function reads | 32.39 | 31.98 | 33.018 | 5.048 | 9.538 | 20.922 | 128.934 | 30.639 | 30.635 | 0.128 |
| Both | 30.70 | 31.58 | 32.604 | 3.277 | 9.862 | 21.167 | 128.992 | 30.280 | 30.287 | 0.130 |
| Main | 31.28 | 33.15 | 32.181 | 3.332 | 9.557 | 21.049 | 125.070 | 30.912 | 30.907 | 0.127 |
| Main with both | 33.06 | 32.51 | 31.615 | 5.201 | 9.561 | 20.849 | 122.811 | 30.567 | 30.573 | 0.129 |
| Historical direct | — | — | 31.428 | 6.320 | 6.962 | 23.438 | 254.848 | 70.937 | 70.785 | 0.055 |
| Native JS | — | — | 31.484 | 1.600 | 2.218 | 0.056 | 16.654 | 3.931 | 3.934 | 1.000 |

Relative to the midpoint of the duplicate controls in each block, median paired time changed by −1.51% for forwarding, −2.08% for function reads and −2.54% for both. The identical pair differed by −2.59% to +1.16% across groups. Against main with the saved reader, both changes together reduced paired time in six of six groups, median −1.34% (−3.47% to −0.21%). These effects overlap and are small relative to the remaining gap.

The O4 modules before the saved reader were 2,975,500 bytes for the base, 2,975,633 for forwarding, 2,976,574 for reads and 2,976,707 for both. On main the candidate increased raw bytes from 3,006,647 to 3,008,099 and O4 from 2,975,646 to 2,976,853. In two separate heap processes per variant the allocation estimates were 11,419,763 vs 11,419,829 bytes per parse and retention 6,745,855 vs 6,745,856 bytes per AST. These observations show no meaningful memory change. Direct Wasm allocated 23,658,238 bytes without a retention export. Native JS allocated 5,852,126 and retained 3,725,833 bytes.

### Verification

- All four new builds passed 23/23 AST and 2/2 API cases before and after O4. The integration matched 41,890 tokenizer and 41,890 parser tokens in each mode and rejected four deliberate mutations per stream. Fifteen JS-environment binaries matched byte-for-byte, with 11 unchanged refusals.
- The four affected suites passed all 27 tests with Prepared validation. The closure-origin replay now passes the fused reader argument and checks the planner's current layout result. The forwarding and descriptor tests count actual entries, including changed targets, getter exceptions and argument effects.
- Scoped test262 against main compared statuses, compiler-path verification, body reachability and errors. All 755 official cases (520 passes including 36 without body execution, 148 failures, 87 compile errors), six staging cases (four failures, two compile errors) and 49 additional Function.prototype.call cases (31 passes, eight failures, ten compile errors) matched. Verified binary lengths changed in 632, four and 39 cases respectively. The runner exited nonzero on the same baseline failures. Two initial launches without both required bundles produced no verdicts and were excluded. This is a scoped comparison across editions.
