---
id: 10347
title: "Reduce repeated work in dynamic scans of dense arrays"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: high
reasoning_effort: medium
feasibility: medium
task_type: performance
area: compiler
goal: performance
related: [10329]
---

## Problem

A dynamic loop comparing indexed values to single-unit strings is still
much slower than V8 on arrays. Each comparison group handles the receiver,
a dynamic element and the general string indexing protocol again.

## Implementation Plan

Reuse the unit scan proof and existing dense array or private table proofs.
Remove repeated checks where ownership or representation is established.
Preserve the exact ordinary path on a miss. Test both standalone backends,
including mutable arrays, observable reads and unusual string values.
Measure the unchanged mixed, string and array cases against V8 and the parent.

Keep the source proof in projected-scans.ts and projected-cell-writes.ts,
the guarded read and post-store update in projected-scan-lowering.ts,
and the general loop in guarded-string-scans.ts. Reuse the column builder
in projected-tables.ts. The scan should add no second implementation of
the exact index guard, dense capacity test or single-statement matcher.

## Implementation

- Share private table ownership and numeric column construction with
  projected-tables.ts. In projected-scans.ts accept a closed, unary count
  over strict comparisons only. Bound compile-time work by the existing
  table limit. Reject escapes, effects, holes and prototype routes.
- In projected-scan-lowering.ts check initialization before evaluating
  the key. An exact index reads the column, other keys use the original
  call with their already evaluated value. Forced misses disable this.
- For mutable arrays, guarded-string-scans.ts retains dense storage over
  the proven scalar loop. The new dense-unit operation shares capacity
  checks with dense-number and flat reads with string-char-code-at.
  Unsupported values resume the ordinary loop at the unvisited index.
  Only completed dense scans omit the final ordinary length read.

## First measurement before tracking writes

Use the two source modules and measurement procedure from
[Specialize dynamic scans of strings and dense arrays](10329-guarded-string-scans.md).
For the fourth row, insert the following at the beginning of the second
driver, before initializing count, and use kind 2.

```js
entries[2][0]=(seed&1)?";":"a";
entries[3][2]=(seed&2)?":":"b";
```

Parent c2446d070c, Darwin arm64, Node 24.24.0, V8 13.6.233.17-node.66.
Same source for all engines. Prepared WasmGC and linear at -O4 without
LLVM. Nine fresh processes per case, rotating order, ten warmup batches,
61 measured batches of 2,400 or 2,401 iterations. Median thread CPU ns per
outer iteration. Startup and compilation excluded. All checksums matched.

| Case | Node JS | WasmGC parent → new | Linear parent → new |
| --- | ---: | ---: | ---: |
| Private mixed rows | 104.96 | 42.90 → 4.17 | 41.65 → 6.66 |
| Private strings | 96.67 | 65.00 → 4.17 | 66.22 → 6.66 |
| Private arrays | 15.00 | 94.54 → 4.17 | 88.71 → 6.66 |
| Mutable arrays | 14.99 | 90.38 → 46.25 | 87.88 → 43.73 |

Both targets beat JS in all nine processes on each private table.
Those cases measure a guarded column lookup, since the compiler has
already counted each literal row. JS won 9/9 on the mutable control,
which still reads the actual cells. Binary growth was 27–53 bytes.
The microbenchmarks do not measure npm package throughput.

## Mutable row follow-up plan

The first measurement still trails V8 for mutable arrays. Extend the
projection to bounded writes to existing string cells. Reuse the private
table proof, update the numeric column after an ordinary store succeeds
and compare the complete assigned value without coercion. Exercise repeated
updates, multiple cells, throws, holes, aliases and forced misses. Measure
the same control again and keep an escaping case as a generic control.

## Maintained counts

For direct, numeric writes to existing cells, projected-cell-writes.ts
records which cells can change. One byte per such cell stores whether
it contributed to its row's count. The successful ordinary assignment
updates both buffers by the difference in contributions. A throwing RHS
leaves both untouched. All stores to a cell share the same byte.
The proof also accepts a private constant for a single row if every
reference to it passes the same check. Untracked aliases and calls
that receive the row retain actual element reads.

For the private alias variant, add `const selected=entries[3];` after
the table declaration and replace `entries[3][2]` in the store with
`selected[2]`. For the escaping control, pass that row to a helper
`function change(row,key,value){row[key]=value;}` and replace the second
assignment with `change(selected,2,(seed&2)?":":"b");`.

## Direct executable comparison

Use the same driver for Node, Bun 1.5.0 with `bun compile app.mjs --outfile bun`
and js2 with `--native -o .`. The entry imports run from each workload.

```js
import { run } from "./workload.mjs";
const n = +process.argv[2], seed = +process.argv[3], kind = +process.argv[4];
const warm = run(n > 0 ? 1000 : 0, seed, kind);
const start = performance.now();
const result = run(n, seed, kind);
const end = performance.now();
console.log(warm, result, end - start);
```

Rotate the three executables for ten rounds and discard the first.
Pass n=0 for startup (external wall time including process exit), then
n=1000000 for work (internal elapsed ms). Use seed 31 * (round + 15)
with rounds starting at zero. Verify warmup and timed results each round.
These are separate measurements from Wasm thread CPU time.

## Results before following the closed writer

Median milliseconds per million iterations. Each native executable ran
the same source as Node. Warmup and timed checksums agreed throughout.

| Workload | Node V8 | Bun AOT | js2 native | Faster than both, rounds |
| --- | ---: | ---: | ---: | ---: |
| Private mixed rows | 106.937 | 9.471 | 2.388 | 9/9 |
| Private strings | 95.797 | 23.630 | 2.726 | 9/9 |
| Private arrays | 17.851 | 32.713 | 2.820 | 9/9 |
| Fixed writes | 16.312 | 30.421 | 2.826 | 9/9 |
| Private row alias | 17.655 | 29.702 | 2.791 | 9/9 |
| Row passed to a helper | 17.929 | 30.405 | 150.237 | 0/9 |

Range of median startup times across the six cases in milliseconds.

- Node 49.92–52.80
- Bun AOT 17.02–18.61
- js2 native 6.21–7.71

Separate Prepared comparison against the same parent using the initial
Wasm protocol above, in nanoseconds per scan.

| Case | Node JS | WasmGC parent → new | Linear parent → new |
| --- | ---: | ---: | ---: |
| Private mixed rows | 104.17 | 42.50 → 4.17 | 41.67 → 6.66 |
| Private strings | 87.08 | 67.89 → 5.00 | 74.17 → 6.66 |
| Private arrays | 15.83 | 90.83 → 5.00 | 91.67 → 6.25 |
| Fixed writes | 15.41 | 92.92 → 5.00 | 91.21 → 6.66 |
| Private row alias | 15.41 | 90.42 → 4.58 | 89.58 → 6.66 |
| Row passed to a helper | 14.99 | 94.17 → 45.42 | 89.58 → 47.90 |

The helper case remains slower than both engines. In this example the
compiler cannot attribute the write through a parameter to the table.
The executable sizes were 506,176–523,968 bytes for js2 and
53,617,762–53,683,810 bytes for Bun. Compilation time was not timed.

## Checks

Node parity on both standalone backends, including invalid keys with
side effects, UTF-16, multiple writes to the same cell, throwing stores,
private and escaping row aliases, proxy traps, inherited getters, length
changes and early exits. Forced misses leave the original scan path.
The numeric loop tests still pass after sharing the storage checks.

## Closed writer follow-up plan

For the remaining helper case, use calls-in-sight to prove a single caller
of a plain store function. Trace the row and numeric key back to that call.
Reject additional calls, escaping parameters, nonliteral positions and
suspension. Share the existing post-store update. Exercise both targets
and a second control in which the helper really leaks a reference.

The store function above has exactly one call site and performs one
assignment. Recover its actual arguments in both directions. The row
identified by the store must match the one established by the table
proof. The call stays in place. A second call site, a nonliteral key,
an unknown receiver or an additional statement rejects the proof.

Repeat the comparison with the same helper and add a conservative
control by returning the row after the write. The caller discards the
result, but the helper no longer satisfies the single-store proof.

## Closed writer results

Median milliseconds per million iterations. Each native executable ran
the same source as Node. Warmup and timed checksums agreed throughout.

| Workload | Node V8 | Bun AOT | js2 native | Faster than both, rounds |
| --- | ---: | ---: | ---: | ---: |
| Closed single-store writer | 21.166 | 33.968 | 2.505 | 9/9 |
| Writer returning the row | 18.067 | 34.416 | 172.387 | 0/9 |

Range of median startup times across the two cases in milliseconds.

- Node 74.44–78.95
- Bun AOT 28.56–49.66
- js2 native 11.56–11.71

Separate Prepared comparison against the same parent using the initial
Wasm protocol above, in nanoseconds per scan.

| Case | Node JS | WasmGC parent → new | Linear parent → new |
| --- | ---: | ---: | ---: |
| Closed single-store writer | 17.08 | 97.50 → 5.41 | 93.29 → 6.25 |
| Writer returning the row | 15.83 | 95.79 → 48.73 | 93.71 → 54.17 |

The follow-up had competing builds on the machine. Interpret the elapsed
times within each rotation only. The closed writer won every measured
round. Returning the row kept the ordinary scan, where V8 and Bun AOT
both remain faster. These results concern short table scans only.

## Discarded results

The last control exposed a conservative rejection. Allow a single
trailing return of a plain parameter only when the only call is an
expression statement. Keep the actual call and return in the emitted
program. A consumer of the returned reference, an expression that
could change a second cell, or another call site must keep ordinary
reads. Verify the projection and all three rejections on both backends.
Compare the same driver against the preceding native binary, Node and
Bun AOT, rotating all four programs and checking both results.

### Paired native comparison

Use the preceding writer returning the row, with the result discarded.
One million iterations, 1,000 warmups. Rotate four fresh processes per
round. Discard round zero and keep twelve rounds so that every program
runs three times in each position. The parent here is 2a4a1cfafc.
The candidate adds the discarded-result proof, before sharing the index
and statement helpers. All warmup and timed checksums agreed. A separate
validation build may have overlapped the measurement.

| Median ms | Node V8 | Bun AOT | Parent native | Candidate native |
| --- | ---: | ---: | ---: | ---: |
| Process with zero iterations | 49.225 | 17.015 | 6.125 | 7.141 |
| Timed loop | 16.986 | 29.106 | 148.664 | 2.660 |

The candidate finished the loop first in 12 of 12 rounds. Its zero-work
process median was 1.016 ms higher than the parent. This comparison
covers one private table and makes no prediction about calls where the
returned array is used.

### After review

Shared the exact-index guard with array element lowering and the
single-statement matcher across three loop analyses. Rebuilt and repeated
the four-way comparison on this revision using the same protocol.

| Median ms | Node V8 | Bun AOT | 2a4a1cfafc native | Final native |
| --- | ---: | ---: | ---: | ---: |
| Process with zero iterations | 50.522 | 17.720 | 6.570 | 6.554 |
| Million iterations | 17.078 | 31.123 | 148.725 | 2.321 |

The final native loop won 12/12 rounds. The earlier startup difference
did not repeat. This result relies on proving the returned row is unused.

### Dynamic npm controls

Use the unchanged standalone-dynamic drivers in
`tests/dogfood/npm-compat-perf-specs.mjs` with the same native harness.
Rotate the three engines for nine measured rounds after one discarded
round. Use seed `31 * (round + 15)`, starting with round zero. The same
seed applies to 1,000 warmups and one million timed calls. Warmup and
timed checksums agreed throughout. These controls compare engines on
the branch, without attributing differences to the new projection.

| Package | Node V8 ms | Bun AOT ms | js2 native ms | js2 faster than Node | js2 faster than Bun |
| --- | ---: | ---: | ---: | ---: | ---: |
| color-name 2.1.1 | 32.503 | 7.870 | 30.970 | 6/9 | 0/9 |
| eslint-visitor-keys 5.0.1 | 27.341 | 7.747 | 13.477 | 9/9 | 0/9 |
| clsx 2.1.1 | 39.952 | 12.611 | 20.145 | 9/9 | 0/9 |

Median zero-work elapsed times across these drivers ranged from 49.945 to
50.999 ms for Node, 16.640 to 17.254 ms for Bun and 6.593 to 6.788 ms for
js2. Bun led on warm calls for each package. The small lead over Node
on color-name varied by round.

## Integration follow-up, 2026-12-29

The [queue run](https://github.com/loopdive/js2/actions/runs/52366753236/job/161972277708)
counted three excess lines in from-ast.ts. Move the successful store,
lazy boxing and result propagation into storeWithScan. Keep the driver
at the size of main without an allowance. The ordinary store still runs
once and a throwing store cannot change the count.
