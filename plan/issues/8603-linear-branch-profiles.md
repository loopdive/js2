---
id: 8603
title: "Train standalone branch and call profiles with linear memory and SIMD"
status: done
completed: 2026-12-22
sprint: current
created: 2026-12-22
priority: high
horizon: m
feasibility: medium
task_type: performance
area: ir
goal: performance
related: [8428, 8430, 8461, 8479]
assignee: "ttraenkler/codex"
---

# Train standalone branch and call profiles with linear memory and SIMD

## Implementation Plan

On the Linear Memory branch at `eab8e6d9cd`, the Acorn O4 module uses
its own heap and eight SIMD operations. The decoder rejects the first
vector instruction. The training harness also assumes memory zero is free.

- Teach `codeImmediates` in `src/wasm/code-immediates.ts` the exact operand shapes
  emitted by the vector scanner. Reuse its allowlist in `validateProfile` in
  `src/emit/branch-hints.ts`. Reject unknown instructions before remapping.
- Give `recordEdges` in `tests/dogfood/wasmgc-cold-if.ts` a private trailing
  memory in the training copy. Address it from all probes. Preserve the heap,
  data segments, original memory indices and the zero-memory encoding.
- Exercise heap growth, nonzero data, SIMD immediates, call and branch training
  and unsupported instructions. Check that the output has no probes. Compare
  both backends with identical external training, runtime input and O4 settings,
  and validate complete parses against native Acorn.

## Result

The trainer appends its own memory to a temporary module. The final binary
retains the original memory definitions. Training an application with a
heap needs an engine with multi-memory support. The decoder and saved
profile validator share a closed set of eight SIMD operations. No default
optimization level or backend selection changed.

On 2026-12-22, ARM64, Node 25.9.0, unchanged Acorn 8.16.0 parsed its own
source as an ES2025 module. Both inputs to the profiler were built at
`eab8e6d9cd` using the same Prepared runtime UTF-16 driver and O4
(Binaryen omitted flatten for try_table). Train on esbuild and axios
with the external branch profiler, then apply the profile to the untouched
binary. No typed-branch specialization in this comparison. Six process
groups, 32 warmups per lane and 26 balanced blocks of two parses per lane.
Times in ms are medians of group medians.

| O4 + profile options | Linear memory | WasmGC |
| --- | ---: | ---: |
| No profile | 22.79 | 22.63 |
| Hints | 17.61 | 18.32 |
| Hints and cold outlining | 17.89 | 18.55 |
| Hints and hot calls | 14.94 | 17.41 |
| Hints, hot calls and cold outlining | 14.79 | 17.21 |

| Full profile | Compiler | O4 | Profile training | Module compile | Init | Input | Process/harness | First parse | Bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Linear | 30800 | 28952 | 843 | 2.23 | 10.23 | 10.25 | 26.23 | 56.23 | 2,971,137 |
| GC | 31033 | 28639 | 914 | 7.21 | 19.47 | 10.31 | 25.98 | 80.33 | 2,322,513 |

Build and training times are individual observations. The Linear module grew
by 212,015 bytes and took less warm time than matched GC in all six groups.
This does not isolate a SIMD gain. A separate local GC integration with
additional compiler changes took 7.63 ms, native JS on V8 took 4.35 ms
and the historical direct Wasm build took 76.59 ms. The two profiled modules
are experimental comparisons on the Linear branch, not main scores.

Both combined outputs had zero imports, matched 23 ASTs, 41,890 tokens,
two public API cases and three replacement cases. Both separately built
mutation drivers passed all seven cases. Rebuilding with the final profiler
reproduced all four binaries byte for byte. The full-profile SHA-256 values
are `157da33d71a11b884725197ef9f147ac70b717dec12aff08a6c678b2121e81d1`
and `823b4c6ea848b023b4aef1c1355652ed1955ad720e3b37e5edf26e65afa63cb5`
respectively.
