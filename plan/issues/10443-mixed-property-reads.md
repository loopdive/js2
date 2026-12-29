---
id: 10443
title: Keep wide constructor layouts when mixed receivers use direct Get
status: done
sprint: current
created: 2026-12-29
updated: 2026-12-29
completed: 2026-12-29
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: hard
task_type: performance
area: compiler
goal: npm-library-support
related: [7756, 9600, 10433]
---

## Problem

The [mixed-read investigation](https://github.com/loopdive/js2/pull/8775#issuecomment-8174914726)
identified repeated normalization in Acorn. TypeScript 5.9.3 takes a different
route. In the [checker benchmark](https://github.com/loopdive/js2/pull/10233)
the raw module had 1,271 shared named readers and no normalizer. The first
mapped CPU profile attributed 8.8% of its samples to Set and 7.3% to Get.
Those shares include work that has to remain.

On `eb25f229f05c`, the WasmGC pass skips wide records for the whole module
when no reads need fusion. That loses the layout of constructor objects even
where the code already supplies an ordinary base and the original receiver.
A prototype can still lead to an accessor or proxy. Keep the existing IR
dispatch and specialize the operations that reach Get and Set.

## Implementation Plan

1. Share admission and literal key placement between direct and fused
   reads in `src/backend/wasmgc/program/fused-property-read.ts` and
   `wide-records.ts`. Emit a reader only for an available target.
   Preserve the allocation prefix, table exposure and order of finalization.
2. Use the same key type for a wide shape as for an ordinary descriptor.
   In `wide-record-layout.ts` share the conversion for comparing keys
   read from general-purpose locals and arrays. The comparison must
   validate both with and without whole-module narrowing to `eqref`.
   The original typed array plus proxy control exposed an invalid
   `ref.eq` on an `anyref` parameter in the first prototype.
3. Keep the existing guard on the ordinary base and the same-receiver
   requirement at a literal site. Check changes of prototype, descriptor,
   alias, receiver and representation against Node. Count actual calls on
   a separate binary to prove the new path runs. Extend the existing
   prototype test so both forms use the same execution and counter code.
4. Compare identical TypeScript transpile workloads with current main and
   the existing checker variant. Record output equality, package build,
   module size, startup and warm throughput separately. Check the existing
   read suites, targeted Test262 verdicts and training fingerprints.

## Implementation and checks

Both kinds of read use the same wide-record builder. It now takes the
existing pair of read targets, where only Get is required, and places
literal keys before table population in the regular and profile builds.
The key field uses the descriptor key type. The cast is local, so a pair
of structurally identical types elsewhere in the program can still stop
whole-module reference narrowing.

One control exposed a write to the wrong object. After an append guard
failed, Set started at the prototype. With an inherited Uint8Array index
this could change the array itself. The miss now resumes ordinary Set
from the original record. This removes a second implementation of
the inherited write.

- The new test compares execution with Node before separately counting
  calls. At least 100 fixed reads hit after subtracting every wide-key
  read, including misses. The program changes a descriptor, calls
  proxy traps, revokes a proxy and writes an inherited typed-array index.
  The constructor appends fields. The later edit can still call Set.
- Across the prototype, layout, fixed-field, record and receiver suites
  85 tests passed. The compiler typecheck passed. On the same base
  `eb25f229f05c`, 16 selected Test262 files passed on each of WasmGC and
  Linear before and after the patch. Seven cover assignment and property
  definition, nine cover Proxy and Reflect. This is a focused run.
  After integrating `ebd63c0e7abd`, all 24 cases in the prototype, wide
  record and symbol control suites passed again.
- A separate zero-site training run on the direct fixture reproduced
  an existing Linear fingerprint discrepancy also present in the
  unmodified profiling suite. With the correction from
  [10447](https://js2wasm.loopdive.com/dashboard/issue.html?slug=10447-linear-profile-startup)
  applied alongside this patch on `576e5bb9678a`, training recorded the
  same hash as ordinary emission and reusing that profile produced the
  same binary on both targets.

## TypeScript 5.9.3 result, 2026-12-29

Both builds used `eb25f229f05c`, Node 25.9.0, the Prepared standalone
WasmGC path and the changing-comment `transpileModule` case from npm
compat. TypeScript source SHA-256 begins `3ae902c92cc4`. Two copies of
the raw binaries exposed the returned text before reading its length.
All 143 input combinations per build produced exactly the Node output.
Separate counters over 700 calls after warm-up found 4,634 → 1,184
generic Get calls, 1,241 → 252 Set calls and 2,984 → 1,521 own-key searches
per transpile. There are still 3,455 calls to the wide-key reader.
The 18 fixed readers and 18 fixed writers are static counts.

| Measure | Base | Direct wide records |
| --- | ---: | ---: |
| Compiler excluding wasm-opt, s | 1075.79 | 794.58 |
| wasm-opt -O1, s | 42.62 | 49.77 |
| Raw bytes | 66,385,389 | 66,701,652 |
| Optimized bytes | 55,863,502 | 56,110,623 |
| Wasm module compilation, ms | 46.59 | 48.36 |
| Instantiation, ms | 59.95 | 61.02 |
| Explicit initialization, ms | 0.001 | 0.001 |
| Process and harness remainder, ms | 61.18 | 62.32 |
| First transpile, ms | 138.68 | 142.82 |
| Process through first result, ms | 306.56 | 312.00 |
| Warm transpile, µs | 297.92 | 259.15 |

Cold entries are independent medians of three processes. Build times
are single observations under different loads. Timings use unmodified
modules, optimized hashes beginning `c8e41750eb04` and `7914fb9c987d`.
The seven rotating process groups each used 6,000 warm-up calls and
8,000 measured calls per lane. Median paired duration changed by
−6.97% at O1 (five wins) and −5.45% at O0. The independent warm medians
above are sensitive to load, which ranged from 7.27 to 12.55.
Interleaving the two optimized modules every 100 calls inside each of
two processes with reversed initial order gave −3.54% over 40 blocks
of eight pairs, 32 faster. The 0.44% module growth and the higher cold
median are costs.

Node V8 took 144.32 µs, Bun JS 65.68 µs and the Bun executable 35.53 µs
warm. Paired speed relative to Node and the executable was 0.509×
and 0.137×. These numbers cover the short dynamic case only. The comparison
predates the merge of the checker change. The earlier checker profile
guided selection. Its separate timing has a different base and cannot
be added to this result. The subsequent integration run checked behavior
only. Before committing, the only backend changes from the measured
source were an explicit array type and moving the getter body read
behind its signature check.
