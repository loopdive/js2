---
id: 8060
title: "Keep indexed loop reads on live WasmGC records"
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
related: [7983, 8047, 8048]
assignee: "ttraenkler/codex"
---

# Keep indexed loop reads on live WasmGC records

## Evidence

On 16 December 2026 at `8705b0ba374aa`, standalone Prepared IR emitted 41,095 compact records during a full parse of unchanged Acorn 8.16.0. Mirroring the first 16 descriptor references in additional struct fields had traded 1,053,567 array reads for 1,130,922 struct reads and 43,153 more calls. The paired median difference was −0.17% in ten groups. The descriptor still pointed to the value.

A separate experiment used the actual value slots when reading an indexed element's field. Before accounting for records, its helper had forced 1,720 materializations, 6,902 extra struct allocations, and 652,085 extra bytes allocated per parse. Supporting compact records fixed the allocation cost. Preserving the read result through numeric consumers removed the remaining 50,919 extra unboxings. The combined prototype with private Boolean entries was faster than those entries alone in 17 of 18 rotated groups. This issue covers the indexed reads.

## Implementation Plan

- In `dynamic-value-legalization.ts` identify numeric slot reads updated by loops as candidates. In `lowerOwnDataGroups` sink only an adjacent single-use key box into the indexed miss. Leave the second read and any number conversion at the original use, with independent continuations.
- Extend `buildArrayTail` and the registered native source operations with exact unsigned array-index and own-data checks. Reject unsupported receivers, fractional values, holes, accessors and tombstones before executing effects. Preserve ECMAScript's negative-zero key and exclude 2³²−1.
- Route the field probe through `recordAccess` while the compact representation is live. Pass both read identities to `fusePropertyConsumers` independently of the optional compact-record plan. Keep all dynamic conversions for unproved types.
- Count actual fast paths and compare getter order, alias mutation, value conversion, throwing accessors, inherited indices and numeric boundary cases against Node. Validate both raw and O4 ASTs, tokens, API, scoped test262 across editions and JS-environment output. Measure warm parse, machine code, bytes, memory and startup separately against identical controls, the private Boolean entries, historical direct Wasm and native V8.

## Result

The standalone WasmGC path now checks the index before converting the key to a JavaScript value. A successful array probe returns the current own element. A separate field probe can read the live value in a compact record. Each miss executes just its original Get with the evaluated operands. A getter, coercion or callback can change the next read. No receiver, property value or numeric type survives such an effect by assumption.

The numeric consumer recognizes a probe result even when a primitive or accessor miss expanded to a different expression. It tests the selected value for i31 and boxed double at the use. Other carriers still run the original conversion. These checks also work when the program has no compact constructors. The loop criterion only chooses sites worth trying.

The production candidate on `607169b72f465` replaced 44,913 general Gets and 54,906 fused Gets with guarded probes per complete parse. Across the module direct calls fell from 7,544,276 to 7,499,346, conditional operations from 57,293,750 to 56,944,292 and reference tests from 20,025,305 to 19,665,920. General own-property searches stayed at 210,305 and numeric unboxings at 435,699. Struct loads increased from 27,551,554 to 27,596,445. ARM64 TurboFan code grew from 5,108 to 5,184 bytes for currentVarScope and from 5,672 to 5,804 bytes for currentThisScope.

## Full parse on 16 December 2026

Acorn 8.16.0 parsed its unchanged 230,975 bytes as an ECMAScript 2025 module on Node 25.9.0, ARM64. Each of 18 rotated groups used two identical copies of main, the prototype, the final candidate, the historical direct Wasm module and native JS. Each process warmed up 20 times and ran 15 blocks of two full parses. No instrumentation ran during timing. Compiler and O4 times are single observations under different machine loads, including concurrent test262 work during the final O4 build. Binaryen omitted its unsupported flatten pass for try_table. A fresh main compile reproduced the control's raw Wasm byte for byte.

| Build | Compiler s | O4 s | Harness ms | Read and hash ms | Load ms | Init ms | First ms | Warm ms | CPU ms | Wasm bytes |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| main | 48.01 | 39.81 | 34.243 | 1.568 | 10.101 | 22.589 | 108.236 | 26.856 | 26.814 | 2,883,630 |
| Identical main | – | – | 33.336 | 1.568 | 10.148 | 22.294 | 109.506 | 26.926 | 26.867 | 2,883,630 |
| Prototype | 46.91 | 53.97 | 34.590 | 1.539 | 10.017 | 22.350 | 108.961 | 26.629 | 26.592 | 2,885,718 |
| Indexed record reads | 34.00 | 148.48 | 34.248 | 1.556 | 9.944 | 22.445 | 107.626 | 26.428 | 26.388 | 2,885,719 |
| Historical direct | – | – | 33.714 | 1.551 | 7.269 | 25.113 | 278.342 | 73.172 | 72.788 | 2,925,509 |
| Native V8 | – | – | 34.241 | 0.402 | 2.332 | 0.065 | 17.625 | 4.085 | 4.072 | – |

The paired warm time against the mean of both controls fell by 0.83% with 16 wins in 18 groups. Paired CPU time fell by 0.75%. Comparing the controls themselves gave −0.55% with ten wins. These per-block ratios differ from ratios of aggregate medians. The result is a small gain at 0.155× native V8 throughput. The optimized module grew by 2,089 bytes. Separate heap measurements showed 10,956,586 allocated bytes per parse and 6,283,927 retained per AST versus 10,956,789 and 6,283,928 on main. Memory use was effectively unchanged.

The final module differs from the prototype by one byte of size in an unexecuted function. Per-function dynamic instruction counts matched. The remaining large receiver still needs its own representation. It exceeds the small-record width and its dynamic allocation sites require a constructor identity guard.

## Validation

- All 20 focused tests passed. Ten fresh-realm cases cover compact slots, alias writes, getter order, thrown values, holes, inherited indices and conversion effects. Eight more check numeric boundaries and both fast numeric representations without a constructor. Wasm counters distinguish hits from ordinary fallback.
- Both raw and O4 passed 23 exact AST comparisons and two API cases with no imports and no aborted bodies. Parser and tokenizer each matched 41,890 tokens and rejected four deliberate mutations per stream and build. The final organization of the builders produced the identical raw Acorn binary.
- In the cross-edition test262 sample all 826 results, reached-test flags, path verification and diagnostics matched main. Each run exited 1 with 545 passes (441 verified), 182 compile errors and 99 runtime failures. No verified binary length changed. This sample checks collateral effects. The focused tests above exercise the new paths.
- JS-environment output matched on 15 binary hashes and 11 refusals. Type checking, formatting, inventory, coercion and budget checks passed. The repository-wide architecture graph still has unresolved edges.
