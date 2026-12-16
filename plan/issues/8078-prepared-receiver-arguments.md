---
id: 8078
title: "Forward the verified receiver layout across guarded method calls"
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
related: [7981, 8044, 8069]
assignee: "ttraenkler/codex"
---

# Forward the verified receiver layout across guarded method calls

## Evidence

In the standalone Prepared compiler each method verifies the receiver and extracts its private layout vector. A guarded call on the same receiver can reuse the vector. A separate instrumented Acorn 8.16.0 self-parse on main `6ee39994c5b67` with the prototype reached the shared bodies 733,475 times. In 731,373 calls the caller already had the right vector. These include all 41,890 calls from `next` to `nextToken`. Forcing all entries through the original ABI preserved the body invocation count.

## Implementation Plan

- Have `specializeReceiverReads` in `receiver-layout.ts` carry the exact receiver type, field, miss vector, normalizer and map identifiers to the final physical module. Verify the immutable bindings and identity normalizer before sharing them.
- In `receiver-arguments.ts`, identify methods with the canonical prologue and a stable receiver. Use only a direct edge whose receiver is the same local at the caller and bridge. Preserve the tag check, argument evaluation, original fallback and all mutable cell reads. Reject ambiguous operand producers, reassignment, tail calls and imports.
- Keep the original entry for untyped, exported and indirect callers. Both entries share one method body. Run the transformation in `fused-property-read.ts` after layout specialization and before the profile fingerprint. Track the new owner of each moved body. Leave JS-environment output unchanged.
- Compare executable WasmGC fixtures with the pass enabled and disabled, including alias mutation, reentrancy, conditional arguments, wrong targets, reassignment and traps. Check the full Acorn AST, API and token corpus and compare mutation outcomes with the baseline. Compare scoped test262 results and JS-environment hashes. Measure complete warm parses against two identical main controls, native V8 and direct Wasm. Track bytes, allocation and startup independently.

## Result

The new pass recognizes the receiver prologue and the method bridge in the final Standalone WasmGC representation. It verifies both the link from the caller to the bridge and the link from the bridge to the method. The additional parameter carries the live layout vector. Its reference is immutable. Cells, property flags, accessors and prototype targets can change during argument evaluation or reentry. All original checks on those values still run. The hit takes the new entry. A miss reaches the original fallback with the already evaluated arguments. The ordinary entry extracts the vector and calls the same body.

Instruction lists are rewritten iteratively and memoized per function. This preserves shared arms and handles deeply nested blocks without relying on the JavaScript stack. An unrecognized edge retains its original call. The pass is independent of Acorn names, property names and call counts.

## Measurements on 16 December 2026

Acorn 8.16.0 parsed its unchanged 230,975 bytes as an ECMAScript 2025 module on ARM64, Node 25.9.0. The comparison used main `6ee39994c5b67` and an isolated prototype. After integration on `5980b8bad8a9e`, both source trees were compiled again. They produced byte-identical raw Wasm to their respective measured builds. The exact O4 binaries from the measurement were replayed against the corpus. Binaryen omitted the unsupported flatten pass for try_table.

| Build | Warm ms | First parse ms | O4 bytes | Allocated bytes per parse | Retained bytes per AST |
| --- | ---: | ---: | ---: | ---: | ---: |
| main | 25.481 | 106.15 | 2,872,774 | 10,960,127 | 6,283,931 |
| identical main control | 25.525 | 109.14 | 2,872,774 | — | — |
| receiver argument | 25.360 | 117.92 | 2,883,843 | 10,956,573 | 6,283,932 |
| old direct Wasm | 73.124 | 275.00 | 2,925,509 | 23,660,014 | — |
| native V8 | 4.090 | 17.11 | — | 6,176,502 | 3,726,377 |

Ten groups rotated and reversed process order. Each process warmed up 20 times and ran 15 blocks of two full parses. The paired median against the midpoint of the controls was 0.86% faster, winning 9 of 10 groups. Individual differences ranged from 3.45% faster to 2.58% slower. Identical controls varied by up to 2.04%. Treat the isolated timing as a small signal. Cold parse was slower and the module grew by 11,069 bytes. Retained memory was unchanged within measurement precision.

The reason to keep the shared entry is composition. In a separate experimental stack with a wider receiver struct, forwarding the verified view reduced the paired median by 3.62% in a comparison that won all ten groups (25.283 to 24.193 ms). That stack contains additional changes and stays outside this PR.

| Build | Compiler s | Binaryen s | Process and harness ms | Read and hash ms | Load or compile ms | Init ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| main | 30.44 | 30.41 | 33.06 | 1.52 | 9.94 | 22.68 |
| receiver argument | 31.33 | 29.15 | 32.37 | 5.15 | 9.78 | 21.73 |
| old direct Wasm | — | — | 32.54 | 3.39 | 7.09 | 24.60 |
| native V8 | — | — | 32.31 | 1.04 | 2.29 | 0.06 |

Compiler and Binaryen timings are single measurements. Memory and counters were recorded separately from timed runs. The O4 SHA-256 values were `c503ca53aaac7a2d8d2108224e279f4ff47f1a76ad60aedb247c47ad2b6c34a3` and `c1767c6733550a21d15ed78df99097716ed4434fa76ae71f1e08f22b712703f4`.

## Verification

- 32 targeted tests cover executable modules, rejection without modification, late writes to the receiver, a loop and two shared arms under 8,192 nested blocks. The abrupt argument test uses a Wasm trap. A separate source-level probe exercises caught exceptions.
- Both main and this branch produced all 23 exact ASTs and both public API results before and after O4 with no host imports or aborted bodies. In the 46 mutation cases, each agreed with native V8 in 44 cases. Both trap when changing an existing receiver's prototype via `Object.setPrototypeOf` or `__proto__`. This remains an open runtime limitation.
- In the initial filtered test262 run on `6ee39994c5b67`, both the reference and the prototype recorded 405 passes, 48 runtime failures and 113 compile errors in 566 files. There were no changes in outcomes, paths, errors or aborted bodies. The JS-environment comparison preserved 15 hashes and 11 refusals.
- Before the fix, the training build skipped the new pass and fingerprinted another module. Training and ordinary emission now share the transformation and the profile owner follows the method body. All 41 tests in the receiver layout, argument and profiled-read rerun passed, including profile reuse. Six other receiver, scanner and predicate files passed all 11 tests. The compiler boundary suite passed all 135 tests.
- A separate 320-file manifest on `5980b8bad8a9e` covered calls, property accessors, optional chaining, super, this, Function.prototype.call and class methods. Both main and the candidate recorded 102 passes, 42 runtime failures and 176 compile errors. The comparison after the profiling fix found identical verdicts, paths, errors and abort information and all 26 JS-environment controls matched. Both filtered test262 runs exit 1 due to existing failures. They are scoped comparisons, not complete edition scores.
- The standalone tokenizer and parser each reproduced all 41,890 tokens including EOF before and after O4. Both rejected four deliberately corrupted expectations per stream. The token driver had no host imports.
