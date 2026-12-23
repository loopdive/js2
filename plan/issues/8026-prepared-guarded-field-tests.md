---
id: 8026
title: "Carry guarded Prepared field reads through their truth tests"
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
related: [7981, 8007, 8008, 8017]
assignee: "ttraenkler/codex"
---

# Carry guarded Prepared field reads through their truth tests

## Evidence

On 16 December 2026 the full standalone Prepared [compact read groups build](https://github.com/loopdive/js2/pull/8100) produced O4 SHA-256 `e65029a6547d60ced64825b1ef2636f1fb05766f50fde342b2ef031a84061aaa`. Of 1,128,923 fused Gets in the warmed Acorn 8.16.0 self-parse, 383,580 immediately fed ToBoolean. The three option tests in Node and two in finishNodeAt together account for 162,340 of them. In two separate arm64 Node 25.9.0 profiles with 48 warm parses each, the union of the two general readers accounted for 21.50% and 21.78% of all CPU samples and the truth helper for 3.85% in each. Sampling includes callees and cannot assign precise elapsed time to an operation.

TurboFan checks the parser map before loading the options property array and its slots directly. It still checks the current values. Options copied through a dynamic loop can be anything. Profile observations can select an optimization but cannot authorize a read or a Boolean conversion.

## Implementation Plan

1. In `src/backend/wasmgc/program/receiver-layout.ts` test extending the existing private view to unreassigned parameters with repeated literal reads. Reuse only slots already allocated for methods. Preserve independent receivers, descriptor updates and the original miss continuation.
2. In `native-realm.ts` and `fused-property-read.ts` connect the registered native ToBoolean contract to the closed projection. Compare a typed consumer for a literal own-data read with the ordinary sequence. Keep the actual key, current descriptor, table and realm guards. Branch on the actual Boolean carrier or null and preserve the original conversion for any other value. Neither accessors nor diagnostics may execute twice.
3. Exercise hits, independent arguments, aliases, lazy storage, replacement, deletion, reentrant getters and throws. Compare each change and their composition with duplicate full-parse controls, native V8 and historical direct Wasm. Check full ASTs, both APIs, token streams, scoped test262 results, host bytes and module sizes. Keep compiler, optimization, module load, initialization, harness, cold and warm times separate. Retain proven reusable simplifications and report costs even when timing is inconclusive.

## Result on 16 December 2026

The backend now reuses the method layout for an argument only when it already has a slot for the key and the argument starts at least two property chains for that key. Any assignment or tee to the parameter disables this. Each argument has a separate local view. A view exposes a current descriptor and never saves the result of a Get. No extra storage is attached to instances.

The consumer accepts an immutable hashed literal followed by the fused Get and native ToBoolean. It uses the existing masked slot hint, checks the exact key and live data flags, and reads the current payload. A Boolean or null completes the test. Other payloads use the existing conversion once. Missing or retired storage, accessors, identity-only objects, unusual receivers and uninitialized realms resume the ordinary sequence before any observable read. The two optimizations can apply independently and leave the compact group pass in place.

### Composition experiment

Unchanged Acorn 8.16.0 parsed its own 230,975-byte module with ECMAScript 2025 on arm64 Node 25.9.0. The source and input SHA-256 was `efb0124a960b34d53f9928c4926bfcfd300bb6a3d7ab64ee949b3a8bed1c7e5f`. All IR variants used the complete standalone Prepared route. The control was the compiler at `2bc08df490f16`. The two orders used six independent process groups each, 20 warmups and 15 paired blocks of two parses per variant. Measurements used the uninstrumented O4 modules and the paired dogfood harness. For each block we divided the variant time by the mean of two identical control times, then took medians within and across groups.

| Experiment | Warm parse ms | Paired time change | O4 bytes vs control |
| --- | ---: | ---: | ---: |
| Control and identical copy | 31.899 and 31.989 | +0.95% copy vs control | 0 |
| Argument views for repeated reads | 31.594 | −1.19% | +4,328 |
| Field tests | 31.343 | −2.15% | +47 |
| Both | 31.200 | −2.58% | +4,383 |
| Historical direct Wasm | 70.293 | — | — |
| Native V8 | 3.899 | — | — |

The combination won all 12 groups against the control midpoint. Adding argument views after field tests gave −0.50%, while adding field tests after argument views gave −1.39%. Identical copies differed by −1.19% to +4.15%. The individual timings overlap that variation. We did not establish a larger-than-additive effect. The broad variant also entered the layout binder 2,687 extra times with no hits on those extra entries. Restricting views to repeated chain roots keeps the reusable fact without displacing leaf optimizations.

### Independent run with the narrower implementation

Six fresh rotated process groups used the same protocol. The new build beat the control midpoint in all six, with paired wall time −2.49% (−3.34% to −0.91%) and thread CPU −2.49%. The duplicate control measured −0.49% (−4.50% to +0.71%). The broad and restricted forms were close. The restricted form saved 3,883 bytes versus the broad form and avoided the extra binder entries. Compiler and O4 times below are single builds under different loads and do not support a compile speed comparison. Load measures Wasm module compilation or JS loading. Harness and first parse are outside the warm timing.

| Build | Compiler s | O4 s | Process and harness ms | Read and hash ms | Load ms | Init ms | First parse ms | Warm ms | CPU ms | Speed / V8 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Control | 55.25 | 49.70 | 31.496 | 1.529 | 9.741 | 21.104 | 127.535 | 31.926 | 31.934 | 0.123 |
| Identical control | — | — | 31.740 | 3.727 | 9.712 | 20.780 | 125.649 | 31.802 | 31.814 | 0.123 |
| Broad | 34.35 | 38.00 | 32.040 | 6.466 | 9.824 | 21.506 | 130.947 | 31.086 | 31.085 | 0.126 |
| Restricted | 30.97 | 32.17 | 31.518 | 5.672 | 9.621 | 20.811 | 129.881 | 31.194 | 31.181 | 0.125 |
| Historical direct Wasm | — | — | 31.553 | 7.170 | 6.869 | 23.154 | 257.864 | 70.274 | 69.829 | 0.056 |
| Native V8 | — | — | 31.430 | 1.477 | 2.219 | 0.059 | 16.519 | 3.912 | 3.910 | 1.000 |

The raw module grew from 3,005,239 to 3,006,082 bytes and O4 from 2,975,000 to 2,975,500 bytes. The restricted O4 SHA-256 was `fcae61c6a73ffd06503be457985abc037ee22c34af944abfb06dfd2e6ba1b025`. Separate heap runs in two processes per variant measured 11,419,259 and 11,421,976 bytes allocated per parse for the control and restricted variant, both retaining 6,745,855 bytes per AST. Direct Wasm allocated 23,657,539 bytes and native JS 6,219,845, with 3,726,410 retained for JS. These are heap measurements, not process RSS.

### What changed in the generated code

Three separate warm counter replays agreed. General fused Gets fell from 1,128,923 to 707,567 and ordinary truth conversions from 1,174,433 to 892,382. Of 341,335 field tests, 282,051 returned directly. Of the 59,284 taking the ordinary conversion, 17,388 also needed the general Get. Layout binds stayed at 28,238 and ordinary own-property searches stayed at 833,448. The optimization does not remove that search cost.

In Node, 194,808 general Get calls at the measured sites fell to zero and the new helper ran 97,404 times. In finishNodeAt it ran 64,936 times. On arm64, optimized Wasm machine code for Node grew from 12,660 to 12,880 bytes (3,165 to 3,220 instructions) and finishNodeAt shrank from 7,412 to 7,396 (1,853 to 1,849). The shared consumer used 444 bytes and 111 instructions. Static instruction counts describe code size, not dynamic work. TurboFan emitted 912 and 572 bytes respectively for native JS. It can guard the receiver map, load the property array and use fixed offsets. Our next opportunity is to prove more about field positions and lifetime while keeping a continuation after any operation that can change the layout.

### Verification

- Raw and O4 matched 23/23 ASTs and 2/2 API cases with zero imports and no abort bodies. Both tokenizer and parser streams matched all 41,890 entries in each build and rejected four deliberate mutations each.
- Prepared validation passed the receiver layout, compact record, live field and shared property suites. Fixtures cover independent receivers, reassignment, replacement, deletion, getter reentry, exceptions, different payload kinds and all three profile modes.
- All 755 official test262 cases in the scoped selection retained their verdicts (520 passes including 36 without entering the body, 148 failures, 87 compile errors). The six staging cases retained four failures and two compile errors. No changes in error, path verification, body reachability or verified byte length. This is a compatibility check on a subset. Generated fixtures and Acorn counters establish activation.
- Fifteen JS-environment binaries matched byte-for-byte, with 11 unchanged refusals. Typecheck, lint and the compiler inventory passed locally.
