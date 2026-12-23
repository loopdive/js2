---
id: 8036
title: "Keep truth-only conditional results unboxed in Prepared IR"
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
related: [8010, 8034, 8035]
assignee: "ttraenkler/codex"
---

# Keep truth-only conditional results unboxed in Prepared IR

## Evidence

On 16 December 2026 the compiler with [8034](https://js2wasm.loopdive.com/dashboard/issue.html?slug=8034) made 852,868 general truth conversions while parsing Acorn 8.16.0 as an ECMAScript 2025 module. A prototype that propagated demand through nested conditionals reduced this to 736,566. Its warm difference was within control variation. The local combination with private typed calls reached 562,629 conversions. TurboFan passes a bit from inlined predicates to branches in the native `parseSubscript` dump. This issue isolates the value-flow change so later call specialization can consume a bit across a join.

## Implementation Plan

1. In `src/ir/passes/project-truth.ts`, compute which conditional results have only ordinary truth conversions as consumers, directly or through other eligible arms. Keep complete carriers for mixed uses, terminators, opaque providers and unsupported value types. Preserve each selected arm's original effects and the representation observed by existing consumers.
2. Reuse an existing truth test of exactly the same SSA snapshot where it dominates. Keep changes local to one buffer and its dominated children. Do not equate repeated expressions or trust arbitrary i32 inputs to be normalized Booleans.
3. Run this pass in `optimizePreparedIrProgramIr` for one standalone WasmGC projection before hygiene, validation and inlining. Preserve JS-host output and shared projections. Keep the public and private calling conventions intact.
4. Verify nested, mixed, reentrant, loop and exception cases, activation and malformed input handling. Compare scoped test262 results, host binaries, unmodified Acorn ASTs, both token streams, API and mutation controls. Measure compiler, O4, harness, first and warm parse, allocation and module bytes separately alongside the historical direct artifact and V8.
5. Reuse the existing operand and terminator walkers, intrinsic signature verifier and inliner renamers. Keep the analysis independent of application names and add no new allowances.

## Result

A full self-parse now calls the general truth helper 773,552 times, down from 852,868. In `parseSubscript` the count falls from 144,996 to 87,405. Projecting the joins also lets the existing field optimizer recognize more uses in `next`. General base-read helper calls across the parse fall from 486,974 to 449,908. These are counts from separately instrumented O4 binaries. The ARM64 body of `parseSubscript` shrinks from 43,272 to 43,252 bytes, compared with 7,704 for V8. The full O4 module grows by 28 bytes.

Unmodified Acorn 8.16.0 parsing its 230,975-byte source as an ECMAScript 2025 module on Node 25.9.0 ARM64. Standalone Prepared WasmGC on main `a68dffe52f1c9` and this change. O4 SHA-256 prefixes are `cb1230ec11d7` and `07314242fead`. Binaryen omitted its unsupported flatten pass for standardized `try_table`. Build times are single observations at different loads. The direct artifact is historical. Load includes module compilation for Wasm or source loading for V8.

| Build | Compiler s | O4 s | Harness ms | Read + hash ms | Load ms | Init ms | First ms | Warm ms | CPU ms | Wasm bytes |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Main | 46.32 | 44.40 | 32.222 | 3.796 | 9.821 | 21.657 | 113.600 | 27.303 | 27.298 | 2,877,805 |
| Identical main | – | – | 31.889 | 1.510 | 9.765 | 21.540 | 111.567 | 27.412 | 27.421 | 2,877,805 |
| Truth projection | 30.53 | 30.34 | 32.843 | 5.505 | 9.753 | 21.573 | 111.021 | 27.174 | 27.169 | 2,877,833 |
| Historical direct | – | – | 32.591 | 6.514 | 7.249 | 26.438 | 276.866 | 71.664 | 71.347 | 2,925,509 |
| Native V8 | – | – | 33.266 | 1.642 | 2.273 | 0.057 | 16.885 | 3.987 | 3.991 | – |

Fourteen process groups rotated the order in both directions. Each lane used 20 warmups and 15 paired blocks of two self-parses per group, for 420 timed parses. Against the pair of identical controls, the median paired warm time changed by −1.26% with 9 wins in 14 groups. The central order statistics span −1.60% to +0.30%. The first parse changed by −2.64% with a range of −3.84% to +1.01% by the same method. Neither change establishes a speedup. Warm throughput is 0.147× V8. The intended gain is a reusable bit at control-flow joins.

Separate heap probes estimated 10.96 MB allocated per parse and 6.28 MB retained per AST on both IR builds. V8 used 6.13 MB and 3.73 MB in this run. Direct Wasm allocated 23.66 MB. The probe does not estimate its retained size.

## Validation

- 24 focused tests passed, including 11 for the new pass. They exercise nested joins, mixed uses, repeated values, distinct reads, control-flow exits, opaque calls and exception regions.
- Raw and O4 matched 23 ASTs and both public API cases each, with zero imports and no aborted bodies. Parser and tokenizer each matched 41,890 tokens in both builds and rejected all four corrupted controls per stream.
- Both honest standalone IR runs completed all 179 selected test262 cases for logical operators, assignments, coalescing and conditionals. Both returned failure with 72 compile errors and 22 runtime failures. Of 85 passes, 67 had verified IR execution. Every verdict, test reachability flag, compiler verification flag and diagnostic matched. No verified binary changed length in this subset.
- The JS-environment comparison matched all 15 binary hashes and 11 refusals.
