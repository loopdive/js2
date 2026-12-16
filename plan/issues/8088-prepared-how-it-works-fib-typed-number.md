---
id: 8088
title: "Landing how-it-works fib on the Prepared path: a typed number for the untyped snippet, or compile it with its annotations"
status: ready
created: 2026-12-16
updated: 2026-12-16
priority: low
horizon: m
feasibility: medium
reasoning_effort: high
task_type: fix
area: benchmarks, website
sprint: current
goal: ir-full-coverage
parent: 8046
depends_on: [8054]
---

# How-it-works fib on the Prepared path

Split out of #8054 slice 2 (review finding 2, 2026-12-16). The landing page's "how it works" section shows a typed
`fibonacci(n: number): number` next to WAT whose copy says "number → f64 throughout. No boxing, no anyref", and fills
`#how-fib-wasm-size` from `size-benchmarks.json` (`howItWorks.fib`).

`scripts/generate-size-benchmarks.ts` compiles every module through `compileCheckedKernel`
(`scripts/lib/playground-benchmark-wasm.mjs`), which runs `stripTypes` first and wraps the JS module in a typed
entry (`typedEntryProgram`). The snippet's `n` is then untyped, so the Prepared path keeps the dynamic runtime:
20,010 B gzip (measured on the #8054 slice 2 branch, Node 22, 2026-12-16) against the 447 B the ordinary pipeline
published from the typed source. The figure would contradict the copy, so the row is paused until this issue
(`pausedUntil: "#8088"`); the page shows "(size paused until #8088)".

## Implementation Plan

Pick one, measured on current main before choosing:

1. **Compile the snippet with its annotations.** The snippet is TypeScript; `compilePreparedBenchmark` accepts a TS
   entry. Give the size generator a typed-source variant of the playground helper (no `stripTypes`, the snippet's own
   `run(): number` as the entry), keeping the Wasm = JS check. Smallest change; the playground kernels keep measuring
   the JS workload.
2. **Infer a typed number on the Prepared path** for an untyped numeric recursion like `fibonacci(n)` whose only
   callers pass numbers. Wider yield (the playground fib kernel is 20,018 B for the same reason), but a front-end
   change in `src/ir/` under the IR quality rule.

Acceptance: `howItWorks.fib` is a measured `prepared-ir` row again; its Wasm is the f64 shape the page's WAT shows
(no dynamic runtime; gzip within a few hundred bytes); the paused row and the page's paused rendering for fib go;
`tests/benchmark-lifecycle.test.ts` and `tests/issue-8054-loadtime-host-free.test.ts` stay green.
