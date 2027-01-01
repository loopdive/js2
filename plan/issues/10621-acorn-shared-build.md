---
id: 10621
title: Share the prepared Acorn program across website runtime targets
status: in-review
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: medium
task_type: performance
area: ir
sprint: Backlog
goal: performance
related: [10576, 9235, 10056]
assignee: "ttraenkler/codex-astra-web-ir"
---

## Implementation Plan

Use one final Prepared IR per training mode for the Acorn website measurements.
Emit WasmGC and Linear together. Give the same optimized Linear bytes to Native.
Keep the parser input external. Collect profiles only on separate esbuild and
axios inputs. Compare checksums and test switching input on a single instance.
Keep compile-time comparisons on separately timed builds.

Work in src/benchmarks/prepared-compile.ts, src/compiler/prepared-lowering.ts,
src/backend/wasmgc/program/internal-gc-carriers.ts and scripts/generate-acorn-benchmark.mjs.

## Implementation Result

The benchmark now owns one shared pair per mode. It feeds identical optimized
Linear bytes to the Node and Wasmtime hosts and to the native compiler. The
existing separate diagnostic tools use the same training helpers. A missing
host leaves the other measured lanes available. Records include hashes, input
paths, training coverage and any omitted Linear steps.

The source of the Linear failure in the initial experiment was a type-indexed
block from profiled method inlining. Limit that optimization at its consumer.
Keep callback targets and truthiness available in both emissions, and attach
the property-read profile only to the binary it fingerprints. A stale profile
leaves the WasmGC result usable. The initialization check still applies.

TypeScript 7, 111 tests across eight files and the five source checks passed.
The full generator produced all 33 rows. A separate corpus driver matched 23
ASTs, 41,890 self tokens and two API cases on each Wasm target. In two builds
all four Wasm files matched byte for byte. The untrained native text sections
matched. The trained native instructions varied between builds.

The timing runs use external Acorn 8.16.0 module input and check 422 statements.
The separate npm driver also visits every AST node. Its results cannot be
inferred from this comparison. The website snapshots remain CI-generated.
