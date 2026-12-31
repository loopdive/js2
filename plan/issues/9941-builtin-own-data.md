---
id: 9941
title: "Read live own data on authenticated builtin functions"
status: done
completed: 2026-12-27
updated: 2026-12-27
created: 2026-12-27
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: ir
goal: npm-library-support
related: [9471, 9593]
---

# Read live own data on authenticated builtin functions

Redux 5 uses repeated static method reads to check prototype chains. On
69bdfd2016d41 a scratch build found four sites in isPlainObject. In 40
paired batches of 3,200 dynamic store creations and dispatches, reading
live own data reduced time by 11.7% on Linear and 15.7% on WasmGC.
Verify on the current main base, including mutation and miss behavior.

## Implementation Plan

- In src/backend/wasmgc/program/builtin-singleton-reads.ts reuse the
  existing validated getter and its actual singleton type. Restrict the
  optimization to an adjacent save and reload of the exact result in
  source functions. Do not infer identity from spelling, a name or a cast.
- In src/backend/wasmgc/program/native-realm.ts supply the registered
  ordinary Get. Share the own-data probe and scratch remapping with
  profile-guided reads in src/backend/wasmgc/program/inline-own-data-read.ts.
  Keep site matching separate in src/backend/wasmgc/program/builtin-own-data.ts.
  Read the current property bag. Keep the original call and receiver on
  every miss. Keep bootstrap, reentry and mutations observable.
- Exercise both Prepared targets with changed methods, accessors, deletes,
  inheritance and shadowing. Check for actual optimization and rejected
  near matches. Compare dynamic Redux with native JS and legacy direct,
  separating module size, startup and warm execution.

## Results on 831b997850dec, 2026-12-27

The singleton proof establishes the function, not the method. Get reads
the current bag on every invocation. It does not cache a target, a
descriptor or a value. The matching instructions must save the builtin
and reload the same local for both operands around an immutable key.
A missing slot, collision, tombstone or accessor goes through the original
Get, with the original function as receiver. A folded save without a
separate reload stays generic. Code with no registered function types does
too. The existing limit of 24 singleton sites per function still applies.

The profiled reader and this path share the scratch allocator, hit block
and miss continuation. Both use the same ordinary-base check as
src/backend/wasmgc/program/fused-property-read.ts. A copied probe may
not read scratch before assigning it. The next invocation could otherwise
see a previous local instead of the zero a fresh call would get.

### Redux 5.0.1

Node 25.9.0, arm64, O4 with names. Use the redux standalone-dynamic
driver in tests/dogfood/npm-compat-perf-specs.mjs. Resolve it with
resolvedDriverProgram and build the same inputs with compilePreparedBenchmark
for both targets and compileMulti with ir false for direct. Each iteration
creates a store, dispatches an action and reads back the new state.
Six fresh processes alternate the load order. Check 12 seeds at 1, 3 and
45 iterations before timing. Rotate and reverse engine order in 60 warmup
and 40 measured batches of 3,200 stores per process. Check each timed
sum against 3,200 times one plus the seed remainder modulo 7, with seeds
starting at 4,381. Times are medians, savings and speed ratios are medians
of paired ratios.

| Engine | Warm ns/store | Time saved | Wins | Speed vs V8 | Module bytes |
| --- | ---: | ---: | ---: | ---: | ---: |
| V8 | 119.62 | | | 1.000× | |
| WasmGC main | 319.09 | | | 0.373× | 692,943 |
| WasmGC changed | 270.70 | 15.03% | 240/240 | 0.441× | 693,483 |
| Linear main | 281.10 | | | 0.425× | 1,024,236 |
| Linear changed | 250.92 | 11.01% | 239/240 | 0.476× | 1,025,469 |
| Direct | first call trapped | | | | 992,576 |

Identical-binary controls gave −0.39% and −0.15% savings respectively.
Instrumented copies on 256 more stores returned 768. On each backend
the number of generic Get calls per store dropped from eight to zero.
All eight get-prototype-of calls remained. The legacy direct binary was
byte-identical and trapped on a null dereference in all six processes.

| Phase (ms) | GC main | GC changed | Linear main | Linear changed | Direct | V8 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Compiler | 5,386 | 6,110 | 6,183 | 9,058 | | |
| Optimizer | 1,861 | 2,080 | 2,086 | 2,491 | | |
| Total build | 7,250 | 8,194 | 8,273 | 11,554 | 3,249 | |
| Module compilation or JS import | 2.282 | 2.190 | 1.799 | 1.706 | 3.753 | 1.075 |
| Instantiation including start | 1.771 | 1.861 | 0.141 | 0.142 | 5.349 | |
| First store | 1.329 | 1.238 | 1.271 | 1.305 | trap | 0.121 |

Build times are individual observations under varying load. They cannot
establish a compile-time trend. No separate initialization export was
present. Lazy initialization belongs to first use. The harness took
14.59 ms to start, 1.89 ms for controls, 251.38 ms for warmup and
0.19 ms of overhead in the 159.97 ms timed loop, across engines.

### Validation

The four suites for builtin singletons, hinted own reads, profiled reads
and this change passed all 18 tests. The new tests check both the code
and its results against V8, including deletion, replacement, shadowing,
a non-callable value, getter identity, throws and an inherited getter.
The independent review also exercised colliding keys and replaced
name and length methods. It prompted the shared guard and scratch check.

Standalone IR with the honest oracle passed 190/190 on each revision.
The input hashes matched. 189 files ran on Prepared WasmGC. One negative
syntax test was rejected by the frontend as required. Nine binaries
changed length. The sample takes the immediate JS files under Object
getPrototypeOf, setPrototypeOf, keys and is, Array.isArray, Number.isInteger
and language/expressions/property-accessors. It is not a full edition run.

### Other dynamic drivers

Cookie and clsx were byte-identical on each backend. For Hono 4.12.16
route registration and marked 18.0.2 Markdown rendering, use the same
driver generator and order rotation with six processes and 24 warmup
and 24 measured batches each. Batches held 220 routes or 110 documents.
All sums agreed. These short drivers check route and output lengths.

| Workload | V8 ns | Direct ns | GC ns | Linear ns | Paired GC / Linear savings |
| --- | ---: | ---: | ---: | ---: | ---: |
| Hono | 863 | 2,404 | 1,535 → 1,510 | 1,574 → 1,549 | 1.90% / 1.28% |
| marked | 2,843 | 2,881,585 | 19,111 → 18,983 | 18,615 → 18,491 | 0.65% / 0.25% |

The Hono gains had the same sign in all six processes. The marked
measurements changed direction across processes. Count those as
inconclusive. GC and Linear grew 5,270 and 6,191 bytes on Hono and
116 and 138 bytes on marked. Cold costs were mixed. The timed loop
overhead across engines was 0.21 ms for Hono and 0.73 ms for marked.

| Workload | Compiler + optimizer ms | Module or import ms | Instantiate ms | First operation ms |
| --- | ---: | ---: | ---: | ---: |
| Hono GC | 25,223 + 7,628 → 19,963 + 6,636 | 5.20 → 7.11 | 3.50 → 3.72 | 4.13 → 4.32 |
| Hono Linear | 23,382 + 5,447 → 23,071 + 4,650 | 3.16 → 3.25 | 0.25 → 0.25 | 3.31 → 3.06 |
| Hono direct | 5,804 total | 4.01 | 1.80 | 7.32 |
| Hono V8 | | 5.36 | | 0.17 |
| marked GC | 6,754 + 1,534 → 6,231 + 1,284 | 2.89 → 2.77 | 1.99 → 1.93 | 13.55 → 14.74 |
| marked Linear | 6,553 + 1,858 → 5,758 + 1,431 | 1.41 → 1.97 | 0.19 → 0.21 | 9.60 → 10.70 |
| marked direct | 6,832 total | 4.35 | 27.50 | 19.66 |
| marked V8 | | 4.53 | | 5.04 |
