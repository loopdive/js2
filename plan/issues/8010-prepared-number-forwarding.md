---
id: 8010
title: "Forward native numbers through Prepared carrier round trips"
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
related: [7683, 7991, 8009]
assignee: "ttraenkler/codex"
---

# Forward native numbers through Prepared carrier round trips

## Evidence

On 15 December 2026 the full standalone Prepared self-parse of Acorn 8.16.0 on [the direct receiver branch](https://github.com/loopdive/js2/pull/8085) entered the numeric unboxer 503,272 times per parse, both raw and O4. The raw local provenance probe found 72,422 with a single static box producer, including 41,967 computed keys in two scope loops. These are candidates. A single physical writer does not by itself prove SSA identity. The separate 64,698 reads of mutable globals are outside this proof. See [the census](https://github.com/loopdive/js2/pull/7526#issuecomment-7749880540).

## Implementation Plan

1. In `src/ir/passes/forward-boxed-numbers.ts` recover the original SSA operand of a native number box when the matching number unbox consumes that exact result. Forward chains without replaying a read or a call. Keep all other carrier users. Unknown carriers, values read back from mutable storage and coercions retain their original semantics. Preserve negative zero, fractions, infinities and NaN.
2. In `src/ir/program-middleend-ir.ts` restrict the rewrite to standalone WasmGC with native number boundaries. Feed the result to existing hygiene so folding, dead code elimination and counter narrowing see the original value. Reuse the deep operand renamer from `src/ir/passes/inline-small.ts` for instruction and terminator uses. Remove the duplicate terminator walk in `src/ir/passes/gvn-core.ts`. Quality criterion is a single proof independent of the consumer, no new runtime mechanism, no dependence on source spelling, no extra allocation or speculative type fact at runtime.
3. In `tests/issue-8010-prepared-number-forwarding.test.ts` exercise nested and transitive uses, retained carriers, dynamic inputs and evaluation order. Check raw and optimized standalone Acorn, ASTs and API, token streams and negative mutations, affected test262 verdicts and byte-identical host output. Compare the full warm parse with matched controls, native V8 and direct Wasm. Report physical work removed, bytes and timings independently.

## Implementation and proof

The pass runs before the first hygiene round. It checks a single native WasmGC projection and both native providers. All projections in a mixed request share the IR, so the primary policy alone cannot authorize this rewrite. Both intrinsics must have valid semantic signatures and no pre-attached provider. Async plans are excluded. The immutable payload is either an exact signed i31 or the original f64, including negative zero. Redirecting the use to the producer's SSA value cannot invoke another getter, repeat arithmetic or reread a mutable slot.

An ordinary `coerce.to_externref` applied to that proven carrier is an identity copy. Tracking this case also reaches the cold string and diagnostic arms of a computed access. Callable projections, other input types and unknown reads do not give a new numeric fact. Live carrier users keep their box.

The first review found that the previous operand walker skipped loop buffers. All deep substitutions now go through `mapNestedBuffers`, and GVN uses the direct operation while entering its own scopes. The terminator rewrite also has a single implementation. A differential probe compared all 97 direct instruction kinds against the main renamer and `directUses`. The source change removes a net 351 lines. No new runtime storage or guard is required.

## Measurements on 15 December 2026

Acorn 8.16.0 parses its own unmodified module as ECMAScript 2025, 422 top-level statements. Source SHA-256 `efb0124a960b34d53f9928c4926bfcfd300bb6a3d7ab64ee949b3a8bed1c7e5f`, corpus driver `f2e0fb53c72abdd2e3d52015d99604a8f90067f02a4999167829e00490fc7cf2`. Node 25.9.0, V8 14.1.146.11-node.25, arm64. Every Wasm candidate uses required Prepared standalone WasmGC with no imports and no abort bodies. Binaryen O4 preserved names and omitted its unsupported flatten pass for try_table. The direct Wasm reference uses the historical module with SHA-256 `61ca065345a7a430b250c7063adacb1753e89cac64d3dee0818d2c4a449a4ec9`.

Each timing series rotates fresh processes in both orders, with 20 warm-ups, 15 blocks of two full parses and six groups. Warm wall and thread CPU columns are medians of process medians. Paired changes use medians of block ratios against the two-control mean within each group, then the median across groups. The duplicate comparison uses a single control. Harness, module compilation (JS load for V8), initialization, first parse and warm parse are in milliseconds. Source compilation and O4 are separate single observations in seconds, under different machine loads. An empty compile field means an existing artifact was reused.

### Interaction with direct receiver reads

Main before the receiver change is `242f1cc415d0`. The receiver change landed in [PR 8085](https://github.com/loopdive/js2/pull/8085) at `412dce88474b`. The next main `33044d436dd6` changes npm reports only. This first series measures the exact box-to-unbox proof before propagating it through carrier copies.

| Arm | Source s | O4 s | Harness | Module | Init | Cold | Warm | CPU | O4 bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Neither | 49.687 | 47.322 | 31.328 | 9.537 | 20.804 | 116.589 | 31.594 | 31.593 | 2,974,925 |
| Number proof alone | 30.696 | 34.069 | 31.470 | 9.526 | 20.897 | 117.028 | 31.644 | 31.646 | 2,975,388 |
| Receiver reads (main) | 30.346 | 31.940 | 31.457 | 9.509 | 20.802 | 114.980 | 31.895 | 31.900 | 2,975,291 |
| Main duplicate | — | — | 31.083 | 9.545 | 20.885 | 116.639 | 31.738 | 31.740 | 2,975,291 |
| Both | 31.869 | 31.789 | 31.348 | 9.505 | 20.797 | 116.103 | 31.720 | 31.703 | 2,975,754 |
| Direct Wasm | — | — | 30.628 | 6.844 | 23.166 | 239.964 | 68.694 | 68.662 | 2,925,509 |
| Native V8 | — | — | 30.823 | 2.141 | 0.053 | 16.393 | 4.091 | 4.074 | — |

The exact number proof changed paired wall by +0.11% without the receiver change and −0.12% on main (duplicate −0.29%). Both versus neither measured +0.56%. The first series does not establish a speed change or a positive interaction. Its instrumented counterpart removed 67,866 unbox calls and 22,952 box calls per parse. In the two scope loops it removed all 41,967 hot unboxes feeding key formatting, but diagnostics and primitive receiver paths still referenced the boxed value through an intervening copy.

### Forwarding through an identity copy

The second series uses the same controls and method. The final candidate is `c7cd237d594f`. The inputs to this series were verified against their corpus reports by SHA-256.

| Arm | Source s | O4 s | Harness | Module | Init | Cold | Warm | CPU | O4 bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Main | 30.346 | 31.940 | 31.605 | 9.688 | 21.148 | 119.268 | 32.456 | 32.455 | 2,975,291 |
| Main duplicate | — | — | 31.255 | 9.627 | 21.115 | 123.464 | 32.156 | 32.152 | 2,975,291 |
| Exact number proof | 31.869 | 31.789 | 31.319 | 9.652 | 21.064 | 121.718 | 31.895 | 31.901 | 2,975,754 |
| With carrier copies | 31.777 | 31.494 | 32.481 | 9.827 | 21.263 | 121.397 | 32.038 | 32.044 | 2,974,719 |
| Direct Wasm | — | — | 30.729 | 7.053 | 24.335 | 249.784 | 69.261 | 69.177 | 2,925,509 |
| Native V8 | — | — | 31.623 | 2.235 | 0.054 | 16.868 | 3.885 | 3.889 | — |

The final paired wall change versus main was −0.66% (five of six groups, range −1.56% to +1.09%), paired CPU −0.66%. The duplicate gave −0.23% wall and ranged from −1.49% to +0.91%. The copy step alone measured +0.10% paired wall versus the exact proof. These changes are within control variation. The full candidate runs at 0.121× native V8 throughput and 2.16× direct Wasm in this series. The raw module shrinks by 1,560 bytes and O4 by 572 bytes versus main.

A separate heap probe rotated three fresh processes per arm. After 18 warm-ups it measured two blocks of 12 parses using V8 total allocated bytes and the post-GC slope of six retained ASTs. Main allocated about 11,418,866 bytes per parse and retained 6,745,869 per AST. The candidate measured 11,418,969 and 6,745,856 respectively, native V8 5,550,189 and 3,726,304. Heap use is unchanged within measurement variation. Calls to the boxing helper are not equivalent to heap allocations. In particular a fitting signed integer can use an immediate i31.

### What composed and what remains

| Stage | Number unbox entries | Number box entries | Boxes in the two scope loops | O4 SHA-256 |
| --- | ---: | ---: | ---: | --- |
| Main | 503,272 | 345,355 | 41,967 | `2fcd83ef33429be00d3a1ec085e4a162f604ce2c7ca08ace34ce8a6b66fc00a1` |
| Exact proof | 435,406 | 322,403 | 41,967 | `b9d756df494464ec7409bb01a6235d4cf702e972562bad72800580a6c70b64d5` |
| With carrier copies | 430,850 | 277,489 | 0 | `2dc125b72f577687573b562531357d4a25020d9adb9349c67369892c60c0a29e` |

Independent counters on instrumented copies of the raw and O4 modules agree per caller over three full parses after warm-up. These copies use a private counter memory and are excluded from timing. The final raw module SHA-256 is `3619b1f203dc610235f7770e4bf1759af2f57fc96d0a6aa951b63683bd55cfd6`. Following copies removes an additional 44,914 box and 4,556 unbox entries. The original SSA value becomes available to the next optimization in both scope loops. A static cold string-length alternative remains.

ARM64 TurboFan disassembly shows the instruction area of `currentVarScope` going from 8,236 through 8,216 to 7,564 bytes and `currentThisScope` from 6,040 through 6,032 to 5,704. Together their static load counts fall from 893 to 825, direct branch-with-link sites from 181 to 168 and indirect ones from three to zero. This removes 1,008 bytes of machine instructions in those two functions. It does not account for time in their callees. In `readInt` the final 24,368 bytes, 1,833 loads and 276 direct call sites are still far above native V8's 2,624 bytes, 178 loads and 20 direct call sites. These are static counts.

V8 inlined the scope lookup into the 736-byte `inAsync` getter. It reuses the backing store and integer mask in the loop. Its [bounds check](https://github.com/nodejs/node/blob/v25.9.0/deps/v8/src/compiler/js-native-context-specialization.cc#L3494-L3504) permits an [indexed load with explicit hole handling](https://github.com/nodejs/node/blob/v25.9.0/deps/v8/src/compiler/js-native-context-specialization.cc#L3608-L3625). Our loop still formats a key, performs a property lookup and converts intermediate bitwise results back from f64. The next consumers are the guarded dense index path coordinated with Session C and eliminating repeated ToInt32 on proven integer results. Their combined effect needs a fresh paired measurement.

## Validation

- Both raw and O4 match 23/23 exact ASTs and 2/2 API cases. Each parser and tokenizer stream matches all 41,890 entries and detects four deliberate token mutations per stream. Neither artifact imports host functions or contains abort bodies.
- All 197 sampled test262 verdicts agree with main across ES3, ES5, ES2015, ES2022 and ES2025. Of 181 passes, 175 executed on standalone IR and six were negative parses. The same six runtime failures and ten compile errors remain. No skipped or missing rows. This is a focused sample. Six ordinary host modules and two Prepared host modules are byte-identical. Four Prepared refusals match.
- All 13 new tests pass. The wider run has 149 passes and four failures that reproduce on unchanged main with the same assertions, one in the inline-small buffer caller suite and three in the number boundary suite. Typecheck and the focused quality gates pass. The preservation check passes. Existing dynamic imports in `src/optimize.ts` and `src/runtime/platform-capability-adapter.ts` still prevent strict dead-export closure certification.
- Independent review found a missed nested loop walk, a mixed-policy hazard and a risk of hiding malformed intrinsics. All three are addressed and covered. Re-review found no blocker in the shared walker or carrier-copy rule.
