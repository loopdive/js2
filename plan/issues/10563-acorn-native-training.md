---
id: 10563
title: Train Native and Linear Acorn builds on independent sample projects
status: in-review
sprint: Backlog
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: benchmarks, compiler
goal: performance
related: [7682, 9235, 10425]
---

## Implementation Plan

Use one startup-record validator for Linear and WasmGC. Preserve the existing
object identity and the ordinary path when the data evidence is incomplete.
Reuse the checked character view in the ASCII scanner. Respect the separate
general and SIMD argument banks for Apple ARM64 tail calls. Keep the overflow
slots local to a thread, even for an embedder that does not use WASI threads.

Use the same runtime UTF-16 input driver for the untrained and trained Native
lanes. Reuse the benchmark harness, profile generation and validation for the
other lanes. Train on esbuild and Axios. Compile the final executable without
instrumentation. Require a consistent result on every measured call. Preserve
support for published results from before the additional lanes.

For integration, keep main's WASI instance variables and thread flags for both
passes. Exclude training from the ordinary LLVM object cache. Avoid a second
implementation of worker state or property layout validation.

## Measurement on the original branch

Commit e333e5f5b986f32258f651feeaa02755c7e3da6d on fe7b22281b, macOS ARM64,
Node 25.7.0, Apple Clang 21 and Bun AOT 1.5.0. Acorn 8.16.0 read the full
self-parse input at runtime. The input did not appear as a complete UTF-8 or
UTF-16 string in the parser artifact. No published results were replaced.

Twenty processes per variant, 100 warmups and 51 timed parses per process.
The median times were 3.151 ms Native trained, 4.435 ms Native plain,
3.438 ms V8 and 4.200 ms Bun AOT. Trained Native used 6.49% less wall time
than V8 in the paired comparison of ten alternating blocks and 8.40% less
thread CPU time in a separate six-block run. These figures apply to the
original branch only. They do not measure main, Node WasmGC or the integrated
revision. The executable grew from 2,810,528 to 3,619,184 bytes.

Separate correctness checks covered 23 exact ASTs, 41,890 tokens including
EOF, two API cases, 370 scanner cases, 78 boundaries and 24 mutations.
The timed executable also handled 48 other inputs. No full local Test262 run.

## Reproduction

Build with `pnpm run build:compiler-bundle`, then use
`node scripts/generate-acorn-benchmark.mjs --keep-builds` on a machine with
Clang, matching llvm-profdata, Binaryen and the Wasmtime host prerequisites.
The generator produces the website series. The longer comparison above used
the retained executable and separate Stock-V8 and Bun AOT drivers.
