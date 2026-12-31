---
id: 10515
title: Measure numeric field markers before choosing a storage strategy
status: done
completed: 2026-12-30
sprint: current
created: 2026-12-29
updated: 2026-12-30
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: hard
task_type: performance
area: ir
goal: performance
related: [10511, 10512, 9480]
---

## Problem

The [design for unproven fields](https://github.com/loopdive/js2/pull/8775#issuecomment-8191442932)
puts a reserved bit pattern in a moved slot. An earlier linked list test found outliers on
Node 22. We need to know what a marker hit check costs at real use sites, separately from
recovering the proofs lost in #10511. Unknown globals have a separate decision in step 5.

## Implementation Plan

- Compile the three real inputs of the speed guard from the same revision. Measure numeric
  slot coverage first. Keep uncovered controls, then label every proxy experiment separately.
- Test f64 and int32 markers alone and together on DeltaBlue. Compare WasmGC, Linear and
  the native program made from Linear, with Node 22 and 24 for the two Wasm targets.
- Compare generated ARM64 loops, vary engine loop transformations and check LLVM loop
  vectorization with and without a branch inside the loop.
- Keep the experiment out of the compiler. Guard an impossible input only for the measured
  workload. A production slow path needs the actual property, a valid continuation and
  collision handling. Stop before implementing it if the read cost is too high.

## Scope and verification on 30 December 2026

The checked-in script reproduces the linked-list experiment only. The
program and vectorization results below come from separate historical
experiments on `4336d63c7e`. No compiler switch, storage change or new
speed gate is included. These results cannot establish the cost of a
production slow path or predict performance on current main.

On `8a82cf9342ce` with Node 25.9.0, an untimed check used the same
module builder with three passes over 1,000 objects per kernel. All 16
sum and update results and 24 marker checks passed on the two backends.
Reanalysis of 72 archived Wasm process records and the native samples
reproduced the paired ratios. No new timings were collected.

## Measurements on 29 December 2026

Compared with main `4336d63c7e` on macOS ARM64. Node 22.24.0 and 24.24.0
run the Wasm modules. Native uses the same Linear module through js2 and
Clang 22.1.8 at O3. Measurements are for the untaken branch. The diagnostic
fails on a marker in the real inputs. No production code, write barrier or
side table is in this change.

### Why the linked list can mislead

Run `node --no-liftoff --expose-gc benchmarks/speed-guard/field-markers.mjs`
with each Node binary. Repeat without flags and with
`--no-liftoff --no-wasm-loop-unrolling`. All variants share the same 1,000
objects, initialization and oracle. The benchmark checks the two slots
independently after timing. It reports 15 paired samples in ns per object,
including sum and update. The two slot values are compared separately and with
one combined branch. This is a new reproduction of the setup in the design.

With `--expose-gc`, one additional control times the **same unguarded export**
over four of 32 independently allocated lists. In three fresh Node 22
processes the worst ratios after a minor collection were 2.98, 3.88 and
3.49 times the same list's prior median. For example, 0.949 ns became
3.686 ns, then 0.971 ns for a fresh list. Collection ran outside the timer.
The same effect occurred on Node 24. The control demonstrates a dependence
on heap layout and collection history. It cannot establish the exact cause
in the original, unavailable binary.

On a shared list, two checks on WasmGC took 0.71× the unguarded time on
Node 22 and 1.00× on Node 24 in both operations with default flags. With
loop unrolling disabled and the optimizing compiler selected, the respective
sum/update ratios were 0.98/0.94 and 1.00/1.01. ARM64 dumps of a separate
single-kernel control showed four nodes per unrolled iteration becoming
two on Node 22. This makes the list a poor predictor of real program speed.

### Program coverage and cost

The ordinary Octane driver and Acorn self-parse of the speed guard are
byte-identical to main on the guarded targets after #10512. For the cost
probe I compiled them again with temporary read checks in a separate
compiler bundle. No source was changed in the benchmark inputs.

- DeltaBlue has 21 f64 and 9 int32 read sites in `sealed-members.ts` before
  expansion. Test a single field name (`value`, 12 f64 sites) separately
  from all numeric reads. This is a stress test on **proven** slots. The
  production design exempts every proven field.
- NavierStokes has no covered numeric object field. The normal probe left
  both artifacts byte-identical. A separate stress test added f64 checks
  after 57 numeric array reads in the IR.
- Acorn has no covered numeric object field either. Its ordinary modules
  were also byte-identical. The proxy checks the two numeric returns in
  `__unbox_number`. Neither proxy estimates the number of expected fields.
- The diagnostic compared raw f64 bits against `0x7ff00000deadc03e` or
  an integer against INT_MIN. Production stores must handle collisions
  including arbitrary NaN payloads, and transfer control on a genuine miss
  without replaying a getter or another effect.

For each version, program and backend, six fresh Node processes warmed
up nine calls per build, then alternated variants in 12 timed groups and
reversed the initial order on alternate processes. Each figure uses the
median of the paired ratios per process, then the median across processes.
Native uses ten alternating groups of separate executions with 13 samples
each. DeltaBlue uses 100 iterations per Wasm call and 128 per native call,
NavierStokes 15 frames and Acorn one ES2025 module parse (422 statements).
Module setup, parsing the compiler input, process start and warmup stay
outside the timer.

Times are medians in ms for the uninstrumented call. Ratios compare
instrumented time with baseline time within the same group. A ratio above
1 means the check costs time.

| Target | DeltaBlue ms | value only | all numeric | NavierStokes ms | array proxy | Acorn ms | unbox proxy |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 22 GC | 12.83 | 1.067 | 1.117 | 47.66 | 1.242 | 11.70 | 0.987 |
| 22 Linear | 27.89 | 0.961 | 0.984 | 44.93 | 1.267 | 12.89 | 1.015 |
| 24 GC | 12.34 | 1.025 | 1.058 | 45.73 | 1.251 | 10.09 | 0.985 |
| 24 Linear | 17.03 | 1.039 | 1.013 | 42.38 | 1.240 | 10.30 | 0.998 |
| Native | 17.10 | 1.018 | 1.034 | 40.60 | 1.157 | 5.93 | 1.000 |

The array cost held in all 34 groups. The all-field cost on WasmGC held in
all 12. Smaller differences, including apparent gains, were sensitive to
run order. An earlier series in separate Node processes put the all-field
ratios at 1.227 (22 GC) and 1.119 (24 GC). Prefer the matched comparison
in the table. The different native batch size precludes a direct speed
comparison with the other DeltaBlue rows.

DeltaBlue's all-slot check added 2,866 bytes to WasmGC and 1,835 to Linear.
The array proxy changed code generation enough to shrink NavierStokes by
2,923 and 7,177 bytes, respectively. The Acorn proxy added 44 bytes to each.

### Vectorization

The first run gave Clang two separate `-Rpass` options, hiding the loop
vectorizer remarks. Rechecking the same Linear inputs with a combined filter
and LLVM 22 (`-S -emit-llvm`), successful loop vectorizations including module
initialization were 1 → 1 for DeltaBlue, 3 → 3 for NavierStokes and 5 → 5 for
Acorn, control → probe. The corresponding SLP counts at that stage were
48 → 48, 92 → 88 and 2,782 → 2,782. Static Wasm SIMD operation counts stayed at 4, 4
and 17 on Linear and zero on GC. These counts do not measure execution time.

A separate contiguous array control let Clang vectorize a map with width 2,
interleave 4. Checking each element with an early exit before the store
prevented vectorization. Clang cited an early exit with a store. A check on
an invariant field before the loop preserved the vector operations. Moving
a check is valid only when reads are effect-free, the loop is entered and
no possible writer intervenes.

### Compare the alternative storage before building a slow path

In a second six-group comparison, keep the same known layout but choose
the existing dynamic carrier at the same slot instead of its numeric type.
The data accesses keep their static keys. This isolates the cost of the
representation, excluding a general property search. Compare marker time
divided by dynamic time. The wins columns count groups in which the marker
was faster. Other properties were left alone in the single-name test.

| Target | value only | wins | all numeric | wins |
| --- | ---: | ---: | ---: | ---: |
| 22 GC | 1.028 | 1/6 | 0.937 | 6/6 |
| 22 Linear | 0.934 | 6/6 | 0.833 | 6/6 |
| 24 GC | 0.992 | 4/6 | 1.027 | 1/6 |
| 24 Linear | 0.974 | 6/6 | 0.930 | 6/6 |
| Native | 0.961 | 6/6 | 0.834 | 6/6 |

**Stop before step 4.** A mandatory check at every read does not consistently
pay for itself on WasmGC, even before writes, deoptimization of a property
and lookup of moved values. The test on every array load is particularly
costly and should stay a stress control. The narrower strategy remains
promising on Linear and native. The next comparison should use actual
expected slots, one guard for a proven stable region and invalidation on a
possible write. Keep proven slots check-free. The ordinary object operations
must see the instance before a layout can be admitted for outside use.

The diagnostics are intentionally separate from the speed gate. Both memory
models share one loop generator, kernel, timing order and answer check. There
is no production compiler switch. All four sums, updates and miss checks ran
on both engines with default flags, forced optimizing compilation and loop
unrolling disabled.
