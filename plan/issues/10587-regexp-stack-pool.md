---
id: 10587
title: Reuse backtracking stacks across recursive RegExp assertions
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: high
reasoning_effort: high
task_type: feature
area: runtime
goal: performance
assignee: ttraenkler/codex-astra-regexp-stack
---

## Reproduction

A recursive assertion can return its backtracking array to the pool while
its parent is still using a separate array. The parent then replaces the
child's array. In a separate counted linear build of the runtimes.js.org
marked workload with #10583, 2 × 40 rounds allocated 422,401 initial stacks
of 64 references each and grew a stack only once.

## Implementation Plan

Reserve a second nullable frame-array global in `native-regexp-vm.ts` when
the recursive VM is emitted. Pass its handle through `RegExpRunOperands`
in `regexp-vm-arms.ts`. In `regexp-vm-bodies.ts` let `stackCheckout`
take the spare when the primary slot is empty. Share one return operation
between success, failure and the linear search handoff. Keep at most two
idle arrays and never expose an active stack to a child. Both references
must participate in linear root relocation.

Compare nested capture rollback, growth, deeper nesting and repeated
searches to Node, check allocation counts and exercise collection between
calls. Build the unchanged marked workload once for WasmGC, linear and
native from shared IR and verify both result lines on every target.

## Implementation and tests

The VM takes the primary stack first, falling back to the spare and then
a new 64-element array. Taking an array clears its slot. A common return
helper retains the previous primary as the spare on success, failure and
handoff to the linear matcher. A deeper call can displace an idle spare,
but no active caller's array is reachable from either slot. The maximum
retained memory is now two arrays and their frames, including grown arrays.
Closed direct matchers still omit both globals.

On Node 25.7.0 the tests for #10587 matched Node on both backends, including
four simultaneous VM invocations, rollback and stack growth. The emitted
module test checks that success and failure reuse the same two distinct
arrays. On linear it sets the collection threshold to zero and checks that
both addresses move, collection actually ran, and a later call reuses both.
The four tests passed on rerun after comparing opaque WasmGC references by
identity. The 60 existing tests for #9140, #9736, #9737, #9965 and #10355
also passed. TS7, Biome and the LOC and function budgets passed.

## Isolated result on a2237f4859

Build the pinned runtimes.js.org marked bundle (source SHA-256
`48dddde578e8df06b10767083dc9c78fa69b0c2a864fccdb83c7312832b950b6`)
for WASI at optimization level 3, with both linear and native beside
WasmGC in the same IR compilation. Native consumed the identical linear
module. Both the control and the candidate exclude #10583, so these counts
differ from the preliminary diagnosis. Each of the three uninstrumented
candidate outputs returned `81910 1656209508` twice, once per 40-round block.

Count in separate in-memory copies of the final linear modules. In function
422 (body 418, four imports), count calls to the stack allocator (1241)
separately at entry and when growing, frame allocation (1242) at both sites
and snapshot allocation (1163) separately for frames and for assertions.
The function numbers apply only to this build pair. Both counted runs
reproduced both results.

| Counter, 2 × 40 rounds | Main | With #10587 |
| --- | ---: | ---: |
| Initial backtracking arrays | 451,201 | 2 |
| Array growth | 1 | 1 |
| New frames | 67,276 | 78 |
| New capture buffers for frames | 48,039 | 43 |
| New capture buffers for assertions | 1,663,200 | 1,663,200 |
| Matcher entries | 4,324,160 | 4,324,160 |
| Recursive entries | 2,058,560 | 2,058,560 |
| WasmGC bytes, original modules | 2,552,727 | 2,552,795 |
| Linear bytes, original modules | 4,405,981 | 4,406,115 |

At 64 four-byte slots plus the eight-byte header, the initial arrays alone
account for 119,116,536 fewer allocated bytes over the run. This counts cumulative
allocations. Peak memory and wall time require separate measurements.

SHA-256 of the original linear modules

- Main `6933deccf6b6959c2b52740c59c6808735ad341be1da96bc5db3e72d35d1f85d`
- With #10587 `63855ce51a210e5370e5275eb2583fc5676ec1c21de41348429e56e39f3dd1dc`

## Timing on the unchanged npm program

Six pairs on Apple M5 Max, Node 25.7.0 WASI and Bun AOT 1.5.0. Use the
[upstream runner and bundle](https://github.com/js-runtimes/js-runtimes.github.io/tree/3e3bab3d575dad4dfdfb649b2f6feac3ee8ead06/fork/bench)
and the three outputs above, each in a fresh process. Rotate and reverse
the order, check both results and time the second invocation (40 rounds).
All counters were absent. Median and median absolute deviation in ms.

| Target | a2237f4859 | Two slots | Paired time ratio | Wins | Identical control / base |
| --- | ---: | ---: | ---: | ---: | ---: |
| Native | 428 ± 11 | 415.5 ± 6 | 0.980 | 4/6 | 0.974 |
| Linear | 566.5 ± 15 | 553.5 ± 16 | 0.968 | 5/6 | 1.014 |
| WasmGC | 558.5 ± 14.5 | 534 ± 5.5 | 0.972 | 6/6 | 1.025 |

Bun took 87 ± 1.5 ms, Node 88.5 ± 3.5 ms. Native still took 4.71 times
as long as Bun in paired runs. The native time change is within control
variation. The deterministic gain is less allocation. The moving collector
test also counts fresh checkouts and checks that the count stays at two.
