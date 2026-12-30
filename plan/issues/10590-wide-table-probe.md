---
id: 10590
title: Keep the first literal property probe out of the wide reader's slow frame
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
sprint: current
goal: performance
related: [9496, 9683, 10353]
assignee: "ttraenkler/codex-astra-wide-table"
---

## Problem

The literal reader serves wide records and ordinary property tables. On the full
React and Zod programs its linear body uses 3,002 bytes. Its native prologue
saves seven register pairs even for an own data hit. Separate diagnostic counters
on the existing artifacts found 62,391,868 of 78,050,501 React reads and
61,588,597 of 86,813,838 Zod reads can return from the first bucket of a live
object table. Both programs produced both expected checksums. These are counts
of opportunities across the two invocations, not a time comparison.

## Implementation Plan

- In src/backend/wasmgc/program/wide-records.ts register a small reader with
  the same signature as the existing literal reader. Keep usePlaces and the
  fixed fields in charge of selection. In wide-record-key-reads.ts dispatch
  a miss by tail call with the original receiver, key and place. Keep the
  outlined body separate under the existing Binaryen cold chunk policy.
- Share the current map and hash calculation in wide-record-tables.ts.
  Reuse the exact-key and live-data guard from literal-field-tests.ts with
  the first hash position. Never retain a table or value across a callback.
  Keep all collision handling and wide shape behavior in one place. No key,
  program or layout constants belong in selection.
- Exercise ordinary tables, growth, deletion, accessors, throwing getters,
  mutations and wide records against Node. Count both the fast and slow
  routes on a diagnostic copy. Check the existing wide read suites.
- Compile the full React program once from the same Prepared IR for WasmGC,
  linear memory and native execution. Verify both checksums per target and
  inspect the emitted code before paired measurements.

## Implementation

- `usePlaces` still limits the reader to proven literal hashed keys. The new
  entry tests the object and its current table. A wide record has no table
  until `wideMaterializer` clears the shape and publishes it. Testing the
  concrete record type alone would miss materialized records.
- Both readers use the same hash and mask. `liveField` now accepts an explicit
  index, retaining the usual last-slot hint for existing callers. Key identity,
  descriptor flags and the current value are checked at the point of use.
- A failed first probe forwards all three unmodified inputs to the old reader.
  It can repeat a private table probe on a collision or miss. No getter,
  callback or receiver expression is evaluated by that first probe.

## Checks

The five tests in `tests/issue-10353-wide-prototype-reads.test.ts` passed,
including the two new cases for table growth, deletion, a getter replacing
itself, a throwing getter, a proxy and an object changing from a wide record
to a table. The diagnostic module counted at least 100 successful probes and
100 calls to the outlined reader. The uninstrumented WasmGC and linear builds
matched Node. TypeScript 7, Biome lint and the function and LOC budgets passed.
The existing `issue-9496-wide-record-key-reads.test.ts` (9/9) and
`issue-9683-array-keys.test.ts` (11/11) also passed with a single worker.

## Generated code on React

On a2237f4859 with this change, the full React program from runtimes.js.org
(SHA-256 `796d3284fb5fd5987282b87159f6a5b366ad11e24af62d153cd1f166dd7331a7`)
was built with `target: "wasi"`, `ir: true`, `besideLinear: true`,
`besideNative: true`, `skipSemanticDiagnostics: true`, `emitWat: false`,
`performanceReport: false` and `optimize: 3`. Both output fields for the
linear and native paths referred to the same binary.

The optimized linear reader (function 3393) has 7,448 incoming direct calls
and a 157-byte body including locals. Its sole call is a tail call to the
3,002-byte reader (3392). A separate diagnostic copy counted 78,050,518
entries and 15,658,645 continuations across both invocations. 62,391,873
reads (79.94%) returned from the small reader. Both result lines were
`74296 941156711`. This measures dynamic work, not runtime improvement.

All three uninstrumented targets printed `result 74296 941156711` twice.
The WasmGC module was 7,017,158 bytes, the linear module 11,350,413 bytes
and the native executable 19,011,648 bytes. The ARM64 disassembly of
`_fn_.3393` shows no stack accesses or register spills. A hit ends in
`ldr x0, [x8, #0x8]` and `ret`. A regular miss branches to `_fn_.3392`.

## Timing

Use the [unchanged upstream bundle](https://github.com/js-runtimes/js-runtimes.github.io/tree/3e3bab3d575dad4dfdfb649b2f6feac3ee8ead06/fork/bench)
on Apple M5 Max, Node 25.7.0 (also WASI) and Bun AOT 1.5.0. Rotate the first
process every two rounds and reverse alternate rounds. Verify both results
of each process. Time the warm second invocation, 150 renders. Six pairs
per series, including byte-identical copies of the baseline.

The first run had heavy background load and a 1,799 ms native baseline
outlier. Native 881 → 830.5 ms, Linear 965 → 903 ms and WasmGC 1,293 →
1,258.5 ms. Median paired ratios were 0.939, 0.944 and 1.017 respectively.
The native control ratio was 0.957. The following repeat had a falling
one-minute load from 8.4 to 5.2. Median ± median absolute deviation in ms.

| Target | a2237f4859 | With first probe | Paired time ratio | Wins | Control / base |
| --- | ---: | ---: | ---: | ---: | ---: |
| Native | 725 ± 13 | 713 ± 21.5 | 0.971 | 5/6 | 1.015 |
| Linear | 803.5 ± 32.5 | 789 ± 18.5 | 0.961 | 5/6 | 1.006 |
| WasmGC | 1,123 ± 37.5 | 1,129 ± 35 | 1.001 | 3/6 | 0.983 |

Node took 81 ± 1 ms and Bun took 81 ± 2 ms. Native still needed 8.85 times
as long as Bun in paired runs. The 80% first-hit rate translates to a
small end-to-end benefit at most. WasmGC was neutral. A review prompted
an additional collision and deletion case that passed on both backends.
