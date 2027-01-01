---
id: 10963
title: Size complete built-in argument lists at the call site
status: done
sprint: current
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: easy
task_type: optimization
area: ir
goal: npm-library-support
related: [10924]
---

## Problem

The kernel built a growable vector with eight slots to call a getter
with no arguments. A setter also used a scratch local and the general
append helper. A full TypeScript 5.9.3 check and emit on the archived
linear module at `9875beb1e2e5` reached the empty getter path 4,630
times. The same run used 6,969 growable vectors to create collections.
Changing the capacity of every vector would make some collections grow
more often.

## Implementation Plan

- Share the installed caller's fixed argument packing with the kernel.
  Keep the typed reference for the kernel and convert only when the
  installed caller needs an externref.
- Remove the argument scratch locals from both setter dispatchers.
  Keep method selection, receiver, home realm and source/proxy dispatch.
  Do not change the capacity or growth of mutable vectors.
- Check zero, one and several arguments. Exercise borrowed built-in
  getters, an incompatible receiver, prototype mutation and Map growth
  on linear memory and WasmGC.

## Verification

The native microbenchmark uses a two-entry Map with its own `count`
accessor bound to the getter from `Map.prototype.size`. The exported
function sums `table.count` 4,630 times and must return 9,260. Compile
the same typed entry with `compileMulti` and the required Prepared
program on `438557b20619` and the candidate. Pass the linear modules to
`buildNativeBenchmark` with `stableResult` and `takesNumber` enabled.
Use 24 alternating pairs of fresh processes, ten warmups and 21 samples
per process with a 1,200 µs batching target. Take the median per process,
then the median of those values and the median of the paired changes.

On Apple M4 with LLVM 22, no PGO, the warm median was 50.88 µs before
and 45.86 µs after. Paired time fell 7.99% with 18 of 24 pairs faster.
The executable went from 140,832 to 140,800 bytes. Linear Wasm grew
from 66,304 to 66,321 bytes as it now builds the argument record inline.
WasmGC went from 51,606 to 51,602 bytes. On Node 25.9.0, 24 alternating
instance pairs with ten warmups and 21 single-call samples gave 14/24
wins for linear and 20/24 for WasmGC. Concurrent work makes small timing
differences inconclusive.

A separate allocation probe changed only the getter's initial capacity
from eight to zero in two archived linear inputs. On the third check,
gross reservations went from 28,621,248 to 28,324,904 bytes on
`9875beb1e2e5` and from 28,843,168 to 28,546,848 on `6e7d1ec9a2f0`.
All three answers per module matched the archived 21,738 UTF-16 units
including emitted JS, diagnostic count and first and last diagnostics.
This isolates capacity. It does not measure retained heap, the newer
all-diagnostic verifier or end-to-end native speed on current main.
