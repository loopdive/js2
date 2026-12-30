---
id: 10588
title: "Preserve the live builtin property probe across record specialization"
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
reasoning_effort: high
feasibility: high
task_type: performance
area: ir
goal: performance
related: [9941, 10179]
assignee: ttraenkler/codex
---

# Preserve builtin reads across record specialization

On a2237f4859 the npm Acorn AST walk calls the full property getter 165,775
times per parse to retrieve an array method. Record specialization adds its
own entry checks to Get. The singleton pass then fails to recognize the
ordinary data-property check at the start of Get.

## Implementation Plan

Use the registered Get from the closed module before record specialization
in src/backend/wasmgc/program/internal-gc-carriers.ts. Carry that getter to
builtin-singleton-reads.ts and builtin-own-data.ts. Keep the existing type,
receiver, local, and live descriptor checks and the final Get on a miss.
Only the validated builtin function's own bag is eligible. Exercise this
alongside record layouts and changed methods in tests and compare all three
targets from one preparation per variant on verified npm programs.

## Implementation and measurements

The registered Get in the closed module supplies the existing checked
own-data probe. This removes unpacking of the rewritten getter. The
singleton pass accepts intervening local copies, replays them unchanged
and declines a write to the saved receiver. The miss path uses the
original function as receiver and the final module's full Get.

Measured the [upstream npm Acorn workload](https://github.com/js-runtimes/js-runtimes.github.io/tree/3e3bab3d575dad4dfdfb649b2f6feac3ee8ead06/fork/bench)
on Apple M5 Max, Node 25.7.0 and Bun AOT 1.5.0. The input is the unmodified
bundle, with 20 parses of Acorn 8.19.2 and recursive AST walks per call.
This is separate from the external 8.16.0 parser-only benchmark. No PGO.
For each revision, call compileProject on the bundle with target wasi,
ir, skipSemanticDiagnostics, besideLinear, besideNative, optimize 3,
emitWat and performanceReport false. Assert the native and linear binary
are the same object. Use buildCommand with optimize true. Run both Wasm
files under Node WASI preview 1, plus the executables and original JS.
All cold and warm results were 5 48669557. Rotate the first process every
other round and reverse alternate rounds. Six paired fresh processes per
variant, uninstrumented, timing the second call in each. The two React
builds finished during this series. Medians ± MAD in ms.

| Target | a2237f4859 | Live reads | Time / base paired | Wins | Identical control / base |
| --- | ---: | ---: | ---: | ---: | ---: |
| Native | 243.5 ± 5.5 | 230 ± 3.5 | 0.948 | 6/6 | 1.002 |
| Linear | 283 ± 1.5 | 264 ± 3.5 | 0.939 | 6/6 | 1.012 |
| WasmGC | 401 ± 15.5 | 371.5 ± 4 | 0.953 | 5/6 | 0.991 |

Node took 162.5 ± 9.5 ms, Bun 135.5 ± 3.5 ms. The native paired ratio to
Bun was 1.721. WasmGC grew from 2,320,325 to 2,322,915 bytes, Linear
from 2,586,344 to 2,589,422 bytes, native from 4,108,912 to 4,108,944.

Separate WAT copies with counters before individual calls in the walk
(function 426) showed 165,775 full Get calls (1043) per parse at the
array method site before the change and zero after. The brand check
(1047) still ran 165,775 times. ARM64 disassembly of _fn_.426 retains
the miss calls, with the same 368-byte stack frame and 2,100 rather
than 2,058 instructions. No method is assumed immutable.

## Correctness

The ten singleton tests pass. The program test keeps the mutable calls
live behind a host entry and counts calls through finally, including the
throwing accessor. It checks both the ordinary and compact-record cases
on WasmGC and Linear. A shadowing object may read an ordinary field, so
the linear instruction check distinguishes the entry key from the field
payload. The copy matcher also rejects a replaced local or a call in the
middle of a copy sequence. TypeScript 7 and Biome lint passed.
