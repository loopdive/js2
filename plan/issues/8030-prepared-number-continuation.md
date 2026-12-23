---
id: 8030
title: "Share the nonprimitive ToNumber continuation and specialize signed comparisons"
status: done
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
related: [7777, 7960, 8028, 8029]
assignee: "ttraenkler/codex"
---

# Share the nonprimitive ToNumber continuation and specialize signed comparisons

## Evidence

On 16 December, the standalone Prepared Acorn build on main `733f86bb933da` (O4 SHA-256 `a52e5d5a3e7251429b8a312c0fed1cf6b850630351943a2188b9c278cb9775ab`) has 426 guarded numeric conversions across 151 functions. The repeated slow arms span 94,986 bytes of Wasm bodies before accounting for replacement calls (380 × 222 and 46 × 231). At 95 field sites alone they occupy 21,252 bytes. Recording the saved reader showed 95,998 i31 guard hits and no misses on one full self-parse. Of those, 95,927 consumed an exact i32 constant in a comparison. The input cannot establish a permanent type or rule out effects. The 45,304-byte arm64 parseSubscript body on this build compares to 7,704 bytes in native JS.

## Implementation Plan

1. Preserve the single evaluation, primitive predicate and unbox in `src/ir/program/dynamic-value-chains.ts`. For a known nonprimitive arm with the same object and function conversion contract, call one demand-lifted numeric continuation. Reuse the program's existing OrdinaryToPrimitive helper lifting, identity, provenance, refusal and legalization in `src/ir/to-primitive-helpers.ts`, `program/to-primitive-variants.ts` and `program/dynamic-value-legalization.ts`. Generalize the existing lifting recipe in `src/ir/lifted-helper-function.ts` to return f64 directly for this continuation. Do not copy branches or exception handlers between functions. Preserve Symbol, BigInt, user conversion, thrown exceptions and all unsupported-program diagnostics. Exclude cases without a proof of equivalent behavior.
2. Separately test a signed i31 comparison with an exact integer constant at `fusePropertyConsumers` in `src/backend/wasmgc/program/fused-property-numbers.ts`. Keep the initial property Get, other uses, exceptional path and original f64 comparison on a miss. Preserve branch targets. Share the existing producer proof and the signed opcode mapping with `narrow-counters.ts` through the dynamic operator contract. Retain the experiment only if it preserves semantics and simplifies the emitted hot path.
3. Exercise demanded and absent helpers and actual guarded hits and misses with Prepared standalone and Node tests, including reentrant valueOf, accessor mutation, throws, NaN, negative zero, fractional and boundary constants. Check all affected test262 verdicts on the scoped manifest, JS-environment bytes, raw and optimized ASTs and both token streams, API and mutations.
4. Compare both variants independently and together on the unchanged complete warm parse including native V8 and historical direct Wasm. Separate compiler, Binaryen, load, initialization, harness, cold and warm time, module size and memory. Inspect the emitted Wasm and native code for remaining work. Require a measurable structural benefit or runtime improvement without an unacceptable regression.

## Results on 16 December 2026

The original primitive test and unbox stay at the use. Only the exact ordered nonprimitive set admitted by the same program can share the continuation. Its result is f64. The helper is lifted by the existing OrdinaryToPrimitive machinery on demand. A BigInt refusal retains its original shared diagnostic owner. Symbol protocol and shadowing checks remain in the source function. The signed comparison consumes only a directly adjacent exact int32 constant and comparison. Both slow conversions still reach the original f64 pair. The existing counter pass and the new use share one signed opcode mapping.

### Full parse

Unmodified Acorn 8.16.0 parsed its own ECMAScript 2025 module on arm64 Node 25.9.0. Source and input SHA-256 `efb0124a960b34d53f9928c4926bfcfd300bb6a3d7ab64ee949b3a8bed1c7e5f`. Main `733f86bb933da` and `287002d4131ed` have identical compiler and dogfood sources. The integration comparison also uses [plan 8029](https://github.com/loopdive/js2/pull/8108) at `63a588270e30b`. Six rotated groups used separate processes per build, 20 warmups and 15 interleaved blocks of two full parses. Times are medians of group medians except for compiler and Binaryen, which are single observations under differing loads. Load measures Wasm compilation or JS import. The historical direct artifact was reused. O4 omitted the unsupported flatten pass for try_table.

| Build | Compiler s | O4 s | Process and harness ms | Read and hash ms | Load ms | Init ms | First parse ms | Warm ms | Thread CPU ms | Speed / V8 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Main | 31.28 | 33.15 | 30.798 | 1.428 | 9.457 | 20.993 | 123.918 | 31.020 | 31.031 | 0.142 |
| Identical main | — | — | 31.082 | 5.753 | 9.322 | 20.838 | 124.157 | 30.852 | 30.849 | 0.143 |
| Shared continuation | 30.49 | 37.04 | 31.738 | 5.756 | 9.291 | 20.696 | 112.583 | 31.023 | 31.023 | 0.142 |
| Signed comparison | 39.06 | 34.76 | 31.206 | 5.779 | 9.517 | 20.869 | 127.955 | 30.822 | 30.828 | 0.143 |
| Both | 32.76 | 34.41 | 31.408 | 5.279 | 9.370 | 20.775 | 112.603 | 30.868 | 30.878 | 0.143 |
| 8029 | 33.06 | 32.51 | 32.023 | 6.007 | 9.601 | 21.296 | 125.328 | 30.370 | 30.370 | 0.145 |
| 8029 with both | 35.76 | 30.51 | 31.263 | 5.651 | 9.377 | 21.192 | 114.434 | 30.708 | 30.699 | 0.144 |
| Historical direct | — | — | 31.346 | 6.962 | 6.934 | 23.327 | 262.532 | 69.602 | 69.451 | 0.063 |
| Native JS | — | — | 31.835 | 1.621 | 2.155 | 0.054 | 16.577 | 4.408 | 4.371 | 1.000 |

The median paired warm change against the midpoint of the identical controls was −0.32% for sharing, −0.29% for the comparison and −0.12% for both. Adding both to 8029 gave +0.53% against 8029. These are within the spread between independent copies of one binary. There is no demonstrated warm speedup.

### Footprint and remaining costs

Raw Wasm fell from 3,006,647 to 2,931,818 bytes. Sharing saved 62,078 bytes in O4 and the signed comparison cost 211 bytes. Together they reduced the module from 2,975,646 to 2,913,779 bytes (−2.08%) and the sum of function bodies from 1,246,373 to 1,184,522 bytes (−4.96%). On 8029 the module went from 2,976,853 to 2,914,986 bytes. The paired heap runs found 11,418,969 vs 11,418,965 bytes allocated per parse and 6,745,856 vs 6,745,847 retained per AST on main and both respectively. Direct Wasm allocated 23,658,680 bytes with no retention export. Native JS allocated 5,840,078 and retained 3,726,302. Heap use on the IR path was effectively unchanged.

In the arm64 TurboFan captures, readWord1 went from 38,376 to 35,244 bytes, 2,849 to 2,609 loads and 1,560 to 1,397 conditional branches. Native JS used 1,352 bytes, 78 loads and 37 conditional branches and inlined fullCharCodeAtPos, fullCharCodeAt and isIdentifierChar. The Wasm parseSubscript shrank from 45,304 to 44,040 bytes while parseExprAtom grew from 28,460 to 28,804. These counts describe static code.

Separately instrumented O4 reported zero calls of the shared slow continuation during the warm self-parse. The i31 arm executed 95,998 times. Of 95,927 exact comparison opportunities, 93,939 executed signed comparisons and 1,988 still used f64 after O4. There were still 430,850 calls to the number unboxer, 527,554 general fused field reads and 833,448 ordinary property searches. The latter fell to 685,681 with 8029. Sharing a cold body reduces code size while leaving the common property and dispatch work intact.

### Verification

- After the shared opcode and lifting refactor, the raw compiler output on `287002d4131ed` matched the measured candidate byte for byte (SHA-256 `71ef779aa714f106fb7776722e0163c6023d034f6c1a9c8b4d0d09d0d094f362`). The O4 digests were `b2be5fd763c73239149b50a2c25f525e03f837c04162553283add329537ad2e0` for both and `f32b2269f4459c3bd801fdb4f9f55968e6e149a5778c146b54e1ff17fb5e9830` for the combination with 8029.
- Every raw and O4 IR variant had zero imports, no abort bodies, 23 exact ASTs and both public API cases correct. The selected candidate matched both 41,890-token streams before and after O4. Each rejected all four deliberate mutations. All 15 JS-environment binaries matched byte for byte, with 11 unchanged refusals.
- The 54 targeted tests passed with the Prepared validator. The comparison fixture observed both arms and checked coercion, re-entry and exceptions against Node.
- The scoped standalone IR test262 comparison found no verdict, execution-path verification or test-entry changes. Among 420 numeric cases, 350 passed, 56 failed to compile and 14 failed at runtime on each side. In two existing failures (S9.3_A5_T1 and S9.3_A5_T2) the four-frame trap excerpt now includes the shared continuation. Both still trap at the same unsupported operation in the same primitive conversion. Among the 755 official constructor and binding cases, 520 passed (484 with verified IR execution), 87 failed to compile and 148 failed at runtime. All six separately checked staging cases kept their existing results (four failures, two compilation errors). Across those manifests 976 verified binaries changed length. These runs cover 1,181 files and do not establish full-edition parity.
