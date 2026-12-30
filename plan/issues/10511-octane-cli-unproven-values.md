---
id: 10511
title: Reproduce loss of type proofs in the ordinary Octane CLI build
status: done
sprint: current
created: 2026-12-29
updated: 2026-12-30
completed: 2026-12-30
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: medium
task_type: performance
area: ir
goal: performance
related: [9115, 10198]
---

## Problem

The [ordinary CLI results](https://github.com/loopdive/js2/pull/8775#issuecomment-8162181019)
show a large performance loss when one function becomes visible on the
global object or a call supplies its receiver explicitly. The existing
Octane driver does not exercise those edits. Session B owns
[the reproduction](https://github.com/loopdive/js2/pull/8775#issuecomment-8196119592).

## Implementation Plan

Use the existing pinned Octane manifest and cache in `benchmarks/octane`.
Generate two pairs of classic scripts. Keep the same work and validation
within each pair. The sole difference must be a named global write in
DeltaBlue or a change to the receiver of the checksum call in NavierStokes.
Exercise the regular CLI with its normal optimizations. Read the proof
counts from the performance report and keep build time, emitted bytes,
startup and execution separate. Validate every measured run.

The tests should share the pair generator and the manifest verification
with the benchmark. Keep the pinned source out of git and avoid network
access in unit tests. Do not copy the compiler driver or add compiler
options for either benchmark.

## Acceptance

- Record the input, revision, tool versions, proof counts, size, build and
  run times. Show the spread across paired trials. Explain any differences
  from the historical cases and keep the baseline when a loss is absent.
- Check that checksum failures cannot be scored and that only one source
  edit separates each pair. Avoid timing assertions in ordinary unit tests.
- No changes to type inference, runtime representation or published scores.
  Changes to the analysis belong to the next PR.

## Reproduction on main

29 December 2026, 4336d63c7e, js2 0.73.0, Apple M4. The inputs come
from Octane 570ad1ccfe86. The earlier external harness was not supplied.
These scripts remove suite registration, run 2,000 DeltaBlue iterations
or 100 NavierStokes frames, and retain the original checks. DeltaBlue
publishes a function that calls the benchmark without calling the wrapper.
NavierStokes supplies an empty object as the checksum receiver at frame 15.

The following numbers are control → changed. The CLI ran under Node
24.24.0 with `--target wasi -O`. Build is one fresh invocation per
program. Time is the median of six WASI commands, each in a fresh
process, after module compilation and instantiation. The factor is
the median of the six paired ratios with alternating order.

| Case | Proven operations | Share | Bytes | Build, s | Run, ms | Factor |
| --- | --- | --- | --- | --- | --- | --- |
| DeltaBlue | 277/582 → 46/640 | 47.59% → 7.19% | 128,774 → 642,564 | 2.99 → 10.90 | 401.61 → 3,629.85 | 9.32× |
| NavierStokes | 325/451 → 203/456 | 72.06% → 44.52% | 152,173 → 123,940 | 3.51 → 3.13 | 392.82 → 2,455.92 | 6.24× |

The first run gave 8.80× and 5.57×. The final six ratios ranged from
7.90 to 10.13 and from 5.89 to 6.63. V8 running the same classic scripts
gave 1.03× and 1.00×. All four WasmGC hashes and all four proof counts
matched across both runs and both combined builds below.

### Independent builds with `--beside-linear`

Build time includes both outputs. Numbers in this table are from those
separate trials. The four Linear binaries were identical on both hosts.

| Node | Case | Combined build, s | Linear bytes | Linear run, ms | Linear factor | WasmGC factor | JS factor |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 24.24.0 | DeltaBlue | 4.07 → 15.06 | 198,632 → 838,181 | 337.89 → 2,262.05 | 6.84× | 9.20× | 0.99× |
| 24.24.0 | NavierStokes | 6.80 → 5.95 | 221,301 → 190,459 | 385.68 → 1,826.85 | 4.67× | 5.95× | 0.99× |
| 22.24.0 | DeltaBlue | 5.57 → 22.06 | 198,632 → 838,181 | 448.44 → 3,010.38 | 6.61× | 8.78× | 0.97× |
| 22.24.0 | NavierStokes | 7.79 → 6.77 | 221,301 → 190,459 | 361.65 → 2,833.03 | 7.44× | 7.16× | 0.98× |

### Where the proof disappears

- After publishing the wrapper, object flow marks the reads of
  `Planner`, `Variable`, `chainTest` and `projectionTest` as open global
  properties. The global store in `program-flow.ts` hands the stored
  value to outside code. Investigate what can actually re-enter the
  program and when. A real external write must still be observable.
- The flow sees the original `Function.prototype.call` and the same
  argument objects in both NavierStokes versions. The later
  `ArrayUses.#runsOwnCode` rejects a built-in as a local function.
  `provenArrays` keeps six numeric arrays with the direct call and none
  in the changed program. A diagnostic control passed the solver through
  `.call` and passed its density array directly from that wrapper to the
  checker. All six were recognized again. Keep this hypothesis separate
  from proof that the target and receiver are safe.
- No field markers or global version flags are present in these trials.
