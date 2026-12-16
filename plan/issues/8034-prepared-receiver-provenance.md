---
id: 8034
title: "Preserve the dynamic method receiver across guarded scanner exits"
status: done
completed: 2026-12-16
created: 2026-12-16
updated: 2026-12-16
priority: high
horizon: m
feasibility: medium
task_type: performance
area: compiler
sprint: current
goal: performance
parent: 7682
related: [7981, 8032, 8033]
assignee: "ttraenkler/codex"
---

# Preserve the dynamic method receiver across guarded scanner exits

## Evidence

On 16 December, main `68008b2f354bc` has the same compiler sources as `94462741bf37a`. The unmodified Acorn 8.16.0 self-parse on that standalone O4 build (SHA-256 `1494c999df429e38f63e3397cab8cc8cc8486c38c4aa37d000cddf76bd35517d`) takes 41,296 generic reads on the successful scanner exits. Of these, 14,326 lead to the punctuation handler, 15,801 to the word reader and 11,169 to ordinary token dispatch. The fallback already uses the checked receiver. In the raw module the original local is copied through the intrinsic carrier, then boxed back into a distinct local for the successful exits. The receiver-layout analysis loses the identity proof there.

V8's load elimination follows renames and associates known fields with the original receiver and effect. Here the original dynamic SSA value is still in scope. Reusing the receiver is independent of whether the property, descriptor or method changed.

## Implementation Plan

- In `src/ir/ascii-prefix-lowering.ts` preserve the dynamic local from the scope for all three member continuations. Keep the existing carrier for the region transaction. Preserve the existing conversion for slots and other representations, without rereading a mutable binding.
- Reuse the normal member call builder and existing backend layout checks. Neither the callee nor the result of a Get may be cached across an effect. Keep punctuation argument evaluation after member lookup and do not replay a committed advance.
- Require evidence on the live optimized and unoptimized modules and a small source fixture. Cover word, punctuation and ordinary dispatch, an effectful method replacement or accessor, and observable receiver identity. Reject any implementation that duplicates the property resolver, admits a new unit, bakes in an application name or adds a host dependency.
- Compare complete warm parses against two copies of main, the historical direct Wasm artifact and V8. Measure code size and heap separately. Compare the receiver change alone and in the local experiment with larger constructor layouts. Require exact AST, API and both token streams with negative controls. Check the affected selection boundary, relevant test262 verdicts and byte-identical JS-host output.

## Results on 16 December 2026

The original dynamic local now reaches the normal member call builder. A slot or a value with a different representation keeps the carrier captured before the transaction. This preserves the identity of the receiver without assuming that the method or its descriptor has stayed the same.

In a separate instrumented build, all 41,296 calls from the three successful exits to `__get_with_property_read_base` disappeared. The total fell from 528,270 to 486,974. Calls to `__bind_layout` in the scanner rose from six to seven over 41,891 entries. These are counts during execution, not eliminated property semantics. The live descriptor still determines each call target.

TurboFan ARM64 output for the scanner grew from 14,048 to 14,256 bytes. Static instructions rose from 3,426 to 3,478, loads from 1,124 to 1,139, direct call sites from 272 to 278 and conditional branches from 543 to 552. Stores stayed at 145. Native JS produced 3,912 and 4,056 byte versions with six inlined callees. Keeping the receiver visible removes a repeated runtime lookup but still emits checks and a miss path for each method.

### Full self-parse

Node 25.9.0, ARM64, unchanged Acorn 8.16.0, 230,975 bytes, ECMAScript 2025 module mode. Each comparison used six process groups, alternating order, 20 warmups and 15 paired blocks per group. Wall times are medians of group medians. The paired change compares a block with the mean of two identical control lanes, then takes medians within and across groups. Timing, instrumentation and heap measurements used separate processes.

The initial comparison measured 27.513 and 27.805 ms for main, 27.312 ms for the receiver change, 71.769 ms for historical direct Wasm and 4.000 ms for native JS. The receiver change was faster in five groups. Its paired change of −0.86% was within the control spread of +1.05%.

A separate descriptor vector for larger constructors measured 27.991 ms (+0.53%). Sharing a saved owner measured 27.926 ms (+0.58%). The combined experimental variant included receiver reuse, shared placement, live descriptor checks and a direct Boolean test. It measured 27.819 ms (+0.53%). It cut fused reads to 415,711 but left all 306,781 ordinary own-property searches. This is not a two-factor isolation of the vector. The extra representation stays experimental.

### Final build repeat

All times below are milliseconds. Load covers module compilation or JS loading. Harness startup is shared within a process and should not be added once per parse.

| Lane | Harness | Read and hash | Load | Init | Cold parse | Warm parse | Warm CPU |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Main | 31.625 | 1.535 | 9.707 | 21.258 | 108.225 | 27.462 | 27.472 |
| Main copy | 31.766 | 1.479 | 9.724 | 21.260 | 108.096 | 27.318 | 27.313 |
| Receiver | 31.486 | 3.538 | 9.682 | 21.262 | 110.150 | 27.067 | 27.065 |
| Historical direct | 31.515 | 5.173 | 7.107 | 23.252 | 258.780 | 70.247 | 69.987 |
| Native V8 | 31.394 | 1.582 | 2.232 | 0.054 | 16.817 | 4.147 | 4.131 |

The receiver variant again won five groups. Paired wall change was −1.18% (−2.83% to +0.10%). The control copy measured −0.71% against main. This is a small directional effect with measurable control noise. At 0.153× native speed, a large gap remains.

- Single builds under variable load took 30.647 s for the main compiler plus 31.723 s for O4 and 32.372 s plus 31.450 s for the candidate. The historical direct artifact was reused. The O4 module grew from 2,927,435 to 2,927,502 bytes. Candidate SHA-256 `8eb94c6caad28c0a382162468a39db95dd39afa2b84acd6161ba9f7a55fdebfd` matched the first comparison.
- Two heap processes per lane measured 10,954,075 bytes allocated per parse for main and 10,956,886 for the candidate. Both retained 6,283,927 bytes per AST. Native V8 allocated 5,644,875 and retained 3,749,817. Historical direct Wasm allocated 23,655,706. Retention was unavailable for that artifact.

### Correctness

- The new fixture observed eight admitted transactions and one layout hit on each of the three repeated exits. Main had zero hits on all three. It checks accessors, replacement, receiver identity and effect order. The other 25 tests in eight adjacent files passed. Independent review found no issues.
- Both raw and O4 standalone builds passed 23 AST comparisons and two API cases with zero imports and zero aborted bodies. Parser and tokenizer each matched 41,890 tokens and rejected four deliberately corrupted results per stream and build.
- The JS-host comparison matched 15 binaries byte for byte and 11 refusals. All 219 scoped test262 results matched on verdict, diagnostic, test reachability and compiler verification. Both runners exited with failure, with 55 compilation errors, 12 runtime failures and 152 passes (66 verified). The 78 verified cases also matched source hashes and binary lengths. This was a targeted check, not an edition pass-rate run.
- Size, coercion, oracle and dead-export preservation checks passed. Strict retirement remains unproven because of the existing nonliteral dynamic imports in `src/optimize.ts` and `src/runtime/platform-capability-adapter.ts`.
