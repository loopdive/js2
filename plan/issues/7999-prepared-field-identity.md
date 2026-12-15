---
id: 7999
title: "Guard object identity at strict comparisons of field values"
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
related: [7981, 7983, 7984, 7995, 7996]
assignee: "ttraenkler/codex"
---

# Preserve object identity from the read to the comparison

## Evidence

On 2026-12-15 a fully Prepared standalone Acorn 8.16.0 self-parse performed 577,197 generic strict comparisons. Two read-to-comparison sequences fed the right operand 284,869 times, either directly on the stack (128,408) or through a saved local (156,461). Both operands in those cases were ordinary objects or subtypes. This was an instrumented replay of the [module-field experiment](https://github.com/loopdive/js2/pull/7526#issuecomment-7743722879) on e6a7249495d4. It reproduced raw SHA-256 `5c4b6bc3fd695c91a90a98ba582d1b2b8d2d13ca6f35ed3aa4bd4ab8f857145d` before probing and passed 23 AST and two API controls after probing. Counts measure reach. They do not prove types.

## Implementation Plan

1. On main c44cbb9c4166 use the existing authenticated object representation and strict comparison handle at the closed Prepared projection. In `src/backend/wasmgc/program/fused-property-numbers.ts` reuse the evaluated-operand analysis in `receiver-paths.ts`. Preserve the existing read, its evaluation order, side effects, diagnostics and the specialized builtin comparison. Keep property selection separate from comparison emission. Do not copy the full source-read matcher or use key names.
2. Compare an inline object guard at the consumer with a shared guard. Ordinary object identity is decisive only after a live type proof. Allow eq-compatible references for a direct Wasm reference comparison. Retain the original generic comparison with both saved values on uncertainty, especially for NaN, signed zero, noninterned strings, BigInt, wrapper objects, null and undefined. No getter may run twice. Require no changes to JS-host emission.
3. Exercise real emitted modules with two live shapes, aliases, primitive substitutions, changes in accessors or prototypes, exceptions and reentry. Include a positive direct-hit control and a negative fallback control. Require identical outcomes against Node and a verified boundary inventory. Validate targeted test262 editions and host bytes. Keep CI as the full regression check.
4. Measure the complete unchanged warm self-parse in reordered runs against the same base, a duplicate control, the direct artifact and V8. Compare the composition with shared module fields and assess code size, compiler, module, initialization, harness, cold and warm times individually. Recheck ASTs, tokens and both APIs. Report if a simplified shared mechanism survives without a stand-alone speed claim.

## Implementation Summary

The closed Prepared WasmGC projection now uses a single identity comparison for two cases. A direct realm builtin proves that the right operand is a non-null object. A value from a property read, possibly via saved locals, needs a live object test. The provenance query only decides where to try the guard. On failure the original strict comparison receives the two original values in order. No property access, call, or conversion runs twice. The direct arm checks that the left operand can be compared by reference. Different objects stay distinct even if their values are alike.

The emitter accepts a proven or guarded rule. Future analysis may use the proven rule when it certifies the actual evaluated value, including any intervening effects. The [coordination agreement](https://github.com/loopdive/js2/pull/7526#issuecomment-7744210054) keeps that proof separate from the common implementation. Both helpers are emitted on demand. A local's read provenance is memoized per remaining search depth. The repeated-alias fixture now visits the originating call twice, once on the initial scan and once for the proof query. The unshared query visited it 46,656 times.

### Why share the guard

On ARM64 with Node 25.9.0, the first identity test in `isContextual` took 220 instructions, 63 loads and two calls along the reconstructed hit path on the base artifact. With [module fields](https://github.com/loopdive/js2/pull/8067) the corresponding path had 151 instructions, 44 loads and one call. The general strict comparison accounts for 93 instructions and 26 loads in that path. In the combined O4 module (SHA-256 prefix 5e56ad63955c), TurboFan inlined the shared guard into the Wasm caller. The path for an exact object on the right fell to 71 instructions, 22 loads and zero calls. A proper subtype takes 80 instructions, 25 loads and zero calls. Only guard failure reaches the general comparison. A separate untimed probe of the same O4 artifact confirmed the exact-object case for all 26,108 first comparisons per parse, of which 9,935 were true. Four parses agreed. The complete caller including the cold paths grew from 696 to 892 machine-code bytes. All 80 self-parses in the disassembly run had 422 top-level nodes. Native V8 inlined the test into `parseMaybeAssign` with 32 instructions, 10 loads and no call. These are selected path counts, not sample weights. The code targets the remaining comparison in all eligible functions.

An earlier inline prototype on e6a7249495d4 duplicated a guard at 192 sites across 61 functions. It redirected 284,869 of 577,197 generic comparisons on a self-parse. All 40 mutation controls passed. It added 5,785 optimized bytes on top of the field change. The per-group paired median warm reductions over fields alone were 0.35% and 0.07%. This prototype modified emitted code and had a different base. Its timings do not establish that either implementation is faster than the other. The compiler implementation adds 272 optimized bytes with or without module fields. It introduces no per-object state.

In the [combined raw module probe](https://github.com/loopdive/js2/pull/7526#issuecomment-7744340291) the shared helper ran 308,905 times per warm self-parse. The test selected reference equality 285,011 times (92.26%), including 52,603 true and 232,408 false. The 23,894 fallbacks are included in the 292,186 remaining general comparisons. Of the latter, 126,639 still compared two objects. The proven builtin helper separately ran 191,129 times. The probe added counters to three functions of the raw artifact (SHA-256 prefix c688fcfde01c). Three warm counts agreed and all self-parses had 422 top-level nodes. These counts describe the unoptimized instrumented module. Only the original uninstrumented O4 artifacts were timed.

### Complete self-parse

Measured on 2026-12-15 with Node 25.9.0, ARM64, unchanged Acorn 8.16.0 and the same ECMAScript 2025 module input in every lane. The base includes [helper layouts](https://github.com/loopdive/js2/pull/8063). The four builds used required whole-program Prepared standalone compilation and the same Binaryen O4 configuration, omitting the unsupported flatten pass for standardized try_table. A and B changed the starting order. Each used six process groups, alternating order, 20 warmups per lane and 15 paired blocks of two samples per lane. The duplicate base uses identical bytes. Values are milliseconds. Harness, module load or compilation, instantiation and initialization, and the first parse are the medians from A. Warm columns are the medians of process medians.

| Variant | Harness | Module | Init | Cold | Warm A | Warm B | Warm CPU A | Warm CPU B |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Base c44cbb9c4166 | 32.491 | 9.425 | 20.850 | 128.056 | 38.476 | 38.454 | 38.481 | 38.463 |
| Duplicate base | 31.608 | 9.443 | 20.890 | 128.099 | 38.692 | 38.365 | 38.703 | 38.374 |
| Guard only | 31.436 | 9.407 | 20.848 | 128.099 | 37.758 | 37.745 | 37.767 | 37.750 |
| Module fields only | 31.805 | 9.480 | 21.021 | 131.855 | 37.952 | 37.722 | 37.962 | 37.731 |
| Both | 31.790 | 9.506 | 21.176 | 129.669 | 37.520 | 37.425 | 37.505 | 37.432 |
| Historical direct Wasm | 31.303 | 6.883 | 24.033 | 261.603 | 71.362 | 69.532 | 71.106 | 69.216 |
| Native JS on V8 | 30.989 | 2.208 | 0.054 | 16.595 | 4.395 | 4.167 | 4.370 | 4.150 |

Against the average of both baseline lanes in each block, median paired wall time fell by 1.54% and 1.39% for the guard, 1.48% and 1.85% for module fields, and 2.91% and 2.60% together. The duplicate differed by +0.46% and −0.35%. The combination beat the original baseline in all 12 groups. Adding the guard to the field build saved 0.61% and 0.34% in paired blocks and won in 10 of 12 groups. That incremental effect is small compared with the spread. Neither superadditivity nor a large standalone improvement is established. The combined module reached about 0.11 times the native V8 throughput.

The compiler and optimizer times below are single observations in seconds. Neither is included in the warm parse time. The historical direct artifact was reused. No peak heap measurement was made.

| Variant | Prepared | Binaryen | Raw bytes | O4 bytes | O4 SHA-256 prefix |
| --- | ---: | ---: | ---: | ---: | --- |
| Base | 30.74 | 30.93 | 2,992,185 | 2,946,084 | 59f453251693 |
| Guard only | 34.86 | 31.93 | 2,992,458 | 2,946,356 | 72159a9816c0 |
| Module fields only | 31.12 | 31.25 | 3,008,104 | 2,961,451 | 50f04bcf4309 |
| Both | 31.16 | 31.70 | 3,008,377 | 2,961,723 | 5e56ad63955c |

### Verification

Seventeen tests passed across six files. The new fixture compares against Node across aliases, changes to values, a saved right side followed by a write, two shapes, getter reentry, exceptions, shadowing and deletion. It covers distinct objects and an aliased string wrapper, NaN, signed zeros, equal strings with different construction, symbols, BigInt, null and undefined. A separately instrumented copy of the emitted module exercised both reference outcomes and the primitive fallback. The independent re-review verified the shared lowering and the bounded lookup, including both query orders.

All four raw and optimized corpus builds passed 23 exact AST comparisons and two public API checks. No imports or raw abort bodies were present. The final implementation reproduced both measured raw artifacts byte for byte, guard alone (82b597d73916) and combined (c688fcfde01c). The latter was rebuilt from the field branch a2bc36fe709e with this branch's source and test diff applied. Separate parser and tokenizer drivers matched all 41,890 entries in each stream and rejected four deliberately corrupted results per stream for both configurations, raw and optimized.

On the isolated change, 15 targeted standalone test262 verdicts matched the base across ES3, ES5, ES2015, ES2022 and ES2025. All 13 passes had a confirmed Prepared execution report. Reflect.ownKeys and Set.prototype.union retained their existing compile errors. Seventeen of 18 emitted artifact hashes matched. The function-property-descriptor case grew from 311,503 to 311,569 bytes and still passed. Six ordinary host products and two admitted Prepared host products were byte-identical with four matching Prepared refusals. The queue runs the wider edition check.

Typecheck, formatting, lint, layering, budgets, oracle ratchet and boundary inventory passed. Inventory validity does not establish a closed graph. Dead-export preservation passed while the strict analysis still reports the two pre-existing nonliteral imports in optimize.ts and platform-capability-adapter.ts. No deletion relies on the result.
