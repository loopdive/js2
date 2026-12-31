---
id: 10548
title: "IR: probe string keys before receiver dispatch"
status: done
completed: 2026-12-30
sprint: current
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
goal: npm-library-support
related: [8863, 10457, 10539]
assignee: ttraenkler/codex
---

# Probe string keys before receiver dispatch

When the receiver may have several kinds, the IR for a computed read by
a known string dispatches on the receiver before trying an own data field.
The shared read already has a probe before dispatch. A preliminary trial
with that probe and a shared slow path reduced the time of an isolated
TypeScript 5.9.3 object comparison by 12% on native LLVM. Always adding the
helper grew a separate copy test by 6,399 bytes. The language service uses
the comparison for unchanged compiler options. The short npm transpilation
workload does not exercise that function.

## Implementation Plan

- Separate probe placement from helper sharing in
  `src/ir/program/dynamic-member-access.ts`. Use the current data field
  and preserve ordinary lookup on a miss. Keep key guards, symbols, writes
  and accesses with a distinct receiver unchanged.
- Compare the two changes separately on an unmodified TypeScript function
  and a copying loop. Measure native time and the size of both Wasm targets.
  Preserve source locations, abort sites and the normal emission order.
- Test getters, proxies, deletion and prototype changes during a loop, and
  check the emitted reads. Verify native results against Node and run
  targeted test262 controls on both representations.
- Quality criterion. Keep a single policy for string probes, reuse the
  existing checked read and shrink the receiver dispatch module. No
  delayed code generation, deferred closures or renumbering pass.

## Result

The new policy in `dynamic-read-probes.ts` moves the own-data probe to
the front for an ordinary read by a proven string on a mixed receiver.
`dynamic-member-access.ts` uses that policy for local and shared reads.
A miss uses the existing code with the caller's narrowed receiver kinds.
It skips the duplicate probe in the object arm. Each read checks the
current key and descriptor. A forced miss keeps the original dispatch.

On `0fd80518` the isolated TypeScript comparison used 8.96% less elapsed
time at the median of 384 alternating pairs (314 wins, median improvement
in all six processes). Each call compares two nested objects 60 times
plus one proxy control. LLVM 22.1.8 on Apple M4, five calls per side,
eight warmup pairs per process. The copy loop changed by −0.77% amid
substantial load variation. Its timing is inconclusive.

| Input | Linear bytes before → after | WasmGC bytes before → after |
| --- | ---: | ---: |
| Comparison | 338,352 → 338,352 | 220,200 → 220,203 |
| Copy | 285,679 → 285,679 | 183,074 → 183,080 |
| Combined controls | 423,262 → 423,262 | 273,479 → 273,488 |

The WasmGC size differences come with the change in instruction and local
order. All 20 controls matched Node on both targets and the list of 301
diagnostic sites was identical, including their order and owners. The 33
selected for-in and proxy test262 files passed on each backend.

A separate string-only miss helper cut 11.27% in its own comparison and
reduced that Linear module by 2,567 bytes. It also reassigned diagnostics
to the helper, losing source locations under the throwing policy. This
variant stays experimental until it can preserve those locations. The two
experiments used separate baselines. Their percentages are not additive.

The direct comparison between these two variants used the same
inputs and 12 new processes, each alternating the order for 64 pairs.
The shared helper took another 0.93% off the median time per pair
on the comparison (524/768 wins, 11/12 process medians). The median
ratio was 1.00 on the copy test. That saves 2,567 bytes on the comparison
and costs 79 bytes on the copy test.

With `unsupportedCode` set to `throw`, the Linear control program had
36 report entries, 15 with positions. The local miss kept all 36 in order.
The shared helper had 29 entries, eight with positions. In a separate
script an unsupported read of a function's own arguments property
reached the catch block without the original `(test.js:2:1)` suffix on
both backends. The regression test exercises this read and a successful
own read. Share the slow arm only when it can retain the original
messages and diagnostic IDs.
