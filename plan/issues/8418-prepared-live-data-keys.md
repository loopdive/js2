---
id: 8418
title: "Check property identity and live data status with a single field load"
status: done
completed: 2026-12-23
sprint: current
created: 2026-12-22
priority: high
horizon: m
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [8409, 8396, 7682]
assignee: "ttraenkler/codex"
---

## Evidence

On 76281a562014, a diagnostic rewrite after O4 fused 66 pairs of checks on the same descriptor with a common miss destination. It removed 405,234 dynamic flag loads per warm Acorn self-parse. The entire warm parse improved by 2.39% and 2.26% in two series of six paired process groups. The binary shrank by 731 bytes and the retained heap grew by 65,935 bytes per AST. Packing accessors into a separate pair avoided the heap increase but added 21,583 calls. These results describe the post-link prototype only.

## Implementation Plan

- In the WasmGC program backend, add a final live-data-key projection in `live-data-keys.ts` at the end of `fusePropertyReads` in `fused-property-read.ts`. Use the resolved native property entry type. Authenticate the representation, initializers, all descriptor constructors and flag stores. Preserve the original key, getter, setter and payload. Make invalid keys distinct from every property name and reject unsafe type aliases.
- Combine an adjacent key identity check and the accessor or tombstone mask only for the same entry and miss target. All later value, writability, owner and receiver checks still apply. Keep the same projection during training and emission.
- Verify collisions, symbols, null data, redefinition, deletion, reinsertion, inheritance, reentrancy, array pop and missing setters. Compare entry transitions, emitted operations, exact parser output, time, size and heap against the parent. Verify Test262 and mutation behavior before release. Retain the change only with evidence from the integrated compiler.

- Quality criterion. Share the scalar export check across all three closed projections and the bottom-up instruction traversal with the eqref pass in `closed-projection.ts`. Reuse the canonical descriptor declaration and type identity checks without duplicating their layout or introducing profile-specific JS semantics.

## Compiler results on 22 December 2026

The final projection is limited to closed WasmGC programs with guarded call profile evidence. It shares the scalar interface check and the bottom-up traversal of shared instruction arrays with the existing eqref projection. It uses the runtime property declaration, the descriptor bits and the canonical type identity check. The cursor writes its result after the descriptor guard passes. A miss already writes the ordinary lookup result.

Acorn 8.16.0 parsed its unchanged source as an ES2025 module on Node 25.9.0, ARM64. Training used esbuild and Axios. The standalone IR parser took its input at runtime. The historical direct Wasm embeds the same source. Six fresh groups alternated direction, with 48 warmup parses and 35 rotating blocks of two full parses per lane. Times below are medians of group medians in milliseconds. Compiler and O4 times are single observations under differing loads. All IR builds omit the unsupported Binaryen flatten pass.

| Build | Source compile | O4 | Module load or compile | Init | Input | Harness | Cold | Warm | Bytes |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Parent 76281a562014 | 53487 | 44088 | 6.744 | 16.253 | 8.391 | 25.291 | 75.243 | 8.223 | 2193208 |
| Same binary | same | same | 6.731 | 15.380 | 9.148 | 25.157 | 77.908 | 8.220 | 2193208 |
| Key projection alone | 42772 | 43961 | 6.728 | 15.992 | 8.708 | 25.494 | 71.814 | 8.305 | 2192785 |
| Including cursor guards | 41344 | 44000 | 6.714 | 15.672 | 9.148 | 25.299 | 76.531 | 8.132 | 2192513 |
| Direct Wasm archive | — | — | 7.422 | 26.952 | embedded | 25.144 | 277.569 | 74.464 | 2925509 |
| Native JS on V8 | — | — | 2.280 | included | — | 25.401 | 18.427 | 4.067 | 230975 JS |

Compared within each block against the midpoint of the two parent copies, the full change took 1.67% less time across the six groups. Individual deltas were −1.90%, −1.80%, −1.79%, −1.55%, −0.43% and −0.90%. Paired speed was 0.496 times native V8. The projection alone had no clear advantage. The optimized module shrank by 695 bytes. The extra identity field costs memory. In a separate heap run, allocation rose from 7.63 to 7.72 MB per parse and retained heap from 5.412 to 5.478 MB per AST.

The optimized SHA-256 is `db379f3d035f50c20297ef77013c5c424957beb950c3e9d9b18197bb34b007c8`. A separate instrumented copy executed 423,677 fewer descriptor flag loads and the same number of fewer conditional branches per warm parse. Raw and optimized builds have zero imports, matched 23 ASTs, 41,890 tokens, two API cases and three input switches. The raw report lists no aborted bodies.

All 47 pinned push and pop Test262 cases reached standalone IR and matched the parent in source hash, binary size and verdict. The existing failure is `push/throws-with-string-receiver.js`. This is a scoped test, without profile training. The emitted Wasm transition controls cover all 65,536 pairs of byte-sized flags in both guard orders, distinct keys with identical hashes, null, invalidated proofs and different miss labels.

Covered by `tests/prepared-live-data-keys.test.ts`. Landed with the combined Acorn stack of #7682.
