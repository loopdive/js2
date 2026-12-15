---
id: 8012
title: "Preserve the lifted function at closure allocation for compact record planning"
status: done
completed: 2026-12-15
created: 2026-12-15
updated: 2026-12-15
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
sprint: current
goal: performance
parent: 7682
related: [7791, 7983, 8002, 8011]
assignee: "ttraenkler/codex"
---

# Preserve the lifted function at closure allocation for compact record planning

## Evidence

On 15 December 2026, a scratch extension of the existing guarded method path to source constructors converted 41,131 of 41,132 calls to direct entries in the complete Acorn 8.16.0 self-parse. It simultaneously disabled 41,095 compact allocations. A private tag moved the function reference one instruction away from the position expected by the compact planner. This increased bytes allocated per parse from 11.42 MB to 24.84 MB. Preserving the closure origin restored all 41,095 compact allocations while retaining all 41,131 direct calls. The experiment is based on [the integer consumer branch](https://github.com/loopdive/js2/pull/8092), `bb45ddc9e151`. The current main for this change is `9dc213c3bab7`. This issue addresses the producer fact and its two consumers. The experimental constructor dispatch itself remains separate.

## Implementation Plan

1. The existing `src/ir/lower-generic.ts` path resolves the lifted entry and passes it to `emitClosureNew`. Represent that fact once on the physical allocation in `src/wasm/model/instructions.ts` and `src/ir/backend/wasmgc-emitter.ts`, together with the existing optional candidate. This is compiler metadata only.
2. Keep method specialization gated on an actual candidate in `src/backend/wasmgc/program/invocation-context-plan.ts` and `src/backend/wasmgc/program/guarded-prototype-methods.ts`. Preserve the same ABI and identity checks. In `src/backend/wasmgc/program/compact-record-sites.ts` use the existing reaching definition of the stored value. Remove the positional search for the function reference and saved local. No new whole-program walk, runtime field or JavaScript assumption. Retain conservative rejection of ambiguous writes and the small constructor test.
3. In `tests/issue-8012-prepared-closure-origin.test.ts`, check tagged and untagged closure allocations, missing or ambiguous definitions and unrelated stores. Run the existing guarded-method, compact-record and explicit invocation suites. Compare standalone Acorn binaries, host bytes and targeted test262 with the unmodified parent. Require the exact control artifact when the separate constructor consumer is absent and the compact combined artifact with that consumer present. Count emitted code and full warm time separately from the retained heap. Review the pass for coupling and unnecessary representation changes.

## Implementation

Every lowered WasmGC closure allocation records its lifted function handle and, when applicable, the existing method candidate. The same producer fact reaches both consumers. Guarded methods still require a candidate and the original runtime identity proof. A plain closure cannot request direct dispatch merely by having an entry. The allocation planner uses the existing unique definition of the stored value. It no longer counts backwards across the arity, captures or private fields. The metadata is discarded at encoding. No runtime cache, new object field or extra program traversal is needed.

This is a storage heuristic. The decision never makes a constructor immutable or skips a JavaScript check. A current prototype read, argument effects, the real closure environment and any returned object must still be respected. The scratch direct-call consumer is outside this PR.

## Composition experiment on 15 December 2026

The producer was independently checked with and without a guarded constructor consumer on `bb45ddc9e151`. Without the consumer, the raw binary matched the measured control. With it, the raw binary matched the variant retaining compact allocation. Three separate instrumented self-parses per arm returned 422 statements and identical counters. They were not timed.

| O4 variant | Direct construction calls | Generic | Compact creations | Allocated MB per parse | Retained MB per AST |
| --- | ---: | ---: | ---: | ---: | ---: |
| Control | 0 | 41,132 | 41,095 | 11.42 | 6.75 |
| Guarded entry, positional recognition | 41,131 | 1 | 0 | 24.84 | 16.76 |
| Guarded entry, preserved origin | 41,131 | 1 | 41,095 | 11.42 | 6.75 |

For the guarded entry, retaining compact allocation saved 6.28% wall time in the paired comparison. This avoids a regression. The paired change against the untouched control was −0.14%, with a range from −1.42% to +1.89%. No speedup over the control was established. The smaller binary in the broken combination omitted compact storage. Its reduction was not a net improvement.

Six process groups each used 20 warm-ups, then 15 paired blocks of two full parses with rotating order. Node 25.9.0, V8 14.1.146.11-node.25, ARM64. Acorn 8.16.0 parsed its own unmodified ECMAScript 2025 module. The input SHA-256 was `efb0124a960b34d53f9928c4926bfcfd300bb6a3d7ab64ee949b3a8bed1c7e5f`. O4 omitted the unsupported Binaryen flatten pass for standardized `try_table`. Build times are single observations in seconds. Other times are in milliseconds. For V8 the module column measures JS loading. The timing medians below are per-process medians aggregated over groups. The paired changes above use matched blocks. Separate heap processes measured four 12-parse allocation windows and two six-tree retention series with explicit collection.

| Variant | Source s | O4 s | Harness ms | Module ms | Init ms | First ms | Warm ms | CPU ms | Speed vs V8 | O4 bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Base | 31.488 | 34.367 | 31.308 | 9.893 | 21.508 | 126.463 | 31.958 | 31.953 | 0.124× | 2,973,628 |
| Source first | 30.771 | 31.707 | 31.289 | 9.592 | 21.147 | 128.454 | 32.166 | 32.170 | 0.123× | 2,974,459 |
| Guarded | 30.639 | 31.001 | 31.187 | 9.286 | 20.195 | 125.125 | 33.873 | 33.865 | 0.117× | 2,933,835 |
| Both | 30.650 | 30.604 | 31.603 | 9.270 | 20.360 | 128.387 | 33.910 | 33.874 | 0.117× | 2,934,666 |
| Guarded + compact | 30.766 | 31.536 | 32.041 | 9.628 | 21.365 | 128.104 | 32.160 | 32.153 | 0.123× | 2,974,706 |
| Both + compact | 30.574 | 31.557 | 32.047 | 9.581 | 20.911 | 124.168 | 31.853 | 31.862 | 0.124× | 2,975,537 |
| Duplicate | — | — | 31.626 | 9.814 | 21.395 | 126.578 | 32.001 | 32.003 | 0.124× | 2,973,628 |
| Direct | — | — | 31.352 | 6.910 | 23.273 | 256.630 | 70.294 | 70.137 | 0.056× | 2,925,509 |
| V8 | — | — | 31.566 | 2.173 | 0.055 | 16.642 | 3.963 | 3.963 | 1.000× | — |

Source first denotes the single-builtin threshold from [the parallel experiment](https://github.com/loopdive/js2/pull/8078) reproduced locally on the same base. Neither experimental consumer is part of this implementation. The combined paired change of −0.72% spans −1.20% to +0.37%, compared with −0.61% for the duplicate control.

## Verification

On main at `9dc213c3bab7` and with the new producer alone, the pinned standalone Acorn build is byte-identical (raw SHA-256 `3619b1f203dc610235f7770e4bf1759af2f57fc96d0a6aa951b63683bd55cfd6`). The matching O4 artifact (`2dc125b72f577687573b562531357d4a25020d9adb9349c67369892c60c0a29e`) was replayed against the final site table. Both passed 23/23 exact AST comparisons and 2/2 API cases. There is no standalone module size or warm speed claim for the metadata change.

Typecheck and 18 existing compact-record, guarded-method and invocation tests passed. The two new cases compile and execute both tagged and untagged closures and replay the planner on invalid or ambiguous registrations. Independent review found that a function reference could be mistaken for an initialization call. The recognizer now requires an actual call, with a negative regression case for the reference. The JS-host comparison matched the control. The scoped test262 comparison is reported separately in the pull request.
