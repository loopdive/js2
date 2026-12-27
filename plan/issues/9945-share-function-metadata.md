---
id: 9945
title: "Share immutable source function metadata across closure allocations"
status: done
created: 2026-12-27
updated: 2026-12-27
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: ir
goal: npm-library-support
related: [9471, 8327]
---

# Share immutable source function metadata across closure allocations

On main 960bd6c1e1b53 the dynamic Redux 5.0.1 benchmark creates nine
pending metadata records per store. The Linear binary makes about 50
allocations per store in all. A prototype that shares those records
reduced paired median time by 15.49% on Linear and 9.78% on WasmGC.
Each of the 240 pairs per target exercised 3,200 stores with a dispatch
and state read per store. Recheck the production change separately.

## Implementation Plan

- In src/backend/wasmgc/program/pending-function-objects.ts keep the
  registered initializer, type of its immutable arguments and existing
  materialization routine together. Share only the pending arguments.
  Every new closure keeps its own bag slot and captures. The first
  property read must still create that closure's own object and prototype.
- In src/backend/wasmgc/program/function-metadata.ts accept a direct
  initializer call only if the entire argument suffix after the closure
  consists of literal numbers and reads of immutable defined globals.
  Use one immutable global per eligible site. Leave dynamic initializers
  untouched. Keep one traversal of the affected function bodies for
  both storage backends, without a second classification of JS functions.
- Check fresh identities, prototypes, mutations, captures and text against
  native JS on both targets. Include positive and negative structural
  controls for the transform. Exercise the existing lazy object suite and
  compare focused Test262 verdicts on the same base. Measure allocation
  counts, size, startup and warm throughput separately. Compare the same
  inputs with V8 and legacy direct including any traps. Check more packages
  to distinguish reuse in hot loops from one-time initialization.


## Verification on 960bd6c1e1b53

Redux 5.0.1, Node 25.9.0 arm64, unchanged dynamic fresh stores,
dispatch and state read. Eight processes each ran 48 interleaved timed
groups of 3,200 stores after warmup. Native JS took 126.45 ns per store.
The old direct module trapped on the first call in all eight processes.

| O4 IR target | ns/store before and after | paired median time saved | winning groups | bytes before and after |
| --- | --- | --- | --- | --- |
| Linear Memory | 248.25 to 209.66 | 15.56% | 373/384 | 384710 to 385047 |
| WasmGC | 266.05 to 240.65 | 9.17% | 349/384 | 257732 to 257694 |

Linear allocation counts went from 50.02 to 41.02 per store. The new
Linear build reached 0.595 times native speed, WasmGC 0.522. The single
candidate builds took 1587 and 1980 ms in the compiler and 548 and
493 ms in Binaryen respectively. Median module compilation took
0.94 and 0.94 ms, instantiation 0.10 and 1.02 ms, first call 1.39 and
1.00 ms. No separate initialization export was used. Median process start
was 16.21 ms, controls 1.54 ms, warmup 330.02 ms and timed harness
overhead 0.54 ms per process.

Focused compiler tests passed 14/14. All 180 selected Test262 cases
retained their verdicts, including 18 negative syntax cases. The 162
executed cases changed generated size. Additional Hono, marked, cookie
and clsx checks passed 864/864. Hono Linear allocated about 17 fewer
objects, with a 4.09% median time reduction but only 127/216 paired wins
and 16,546 additional bytes. No consistent speed gain for the other three.
