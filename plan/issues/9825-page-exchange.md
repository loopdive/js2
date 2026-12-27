---
id: 9825
title: "Decode each page request directly into its final argument list"
status: done
completed: 2026-12-26
created: 2026-12-26
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: runtime
language_feature: dom
goal: npm-library-support
related: [9449, 9817, 9822]
---

# Fewer copies when calling the page

The Lit benchmark updates an attribute and a text node. Each update
sends three requests in fifteen numbers. The page decodes the payload
into an array and spreads it into a second array. A method call copies
its arguments once more before converting them.

## Implementation Plan

Build the request tuple in the reader in src/runtime/page-line.ts using
the existing decoder for each value. Convert call arguments directly
from the request in src/runtime/page-host.ts. Preserve receiver lookup,
conversion order, writes to byte arguments and recursive calls. Keep
one decoder and one reply encoder shared by both backends. Do not retain
arguments across calls or add operations to the page protocol.

Test the exact reply for an absent byte write, a mixed argument list,
nested requests, and an interrupted request. Measure the two changes
alone and together with the same O4 binaries and real Lit DOM updates,
checking the mutated nodes, all attribute and text changes, and sums.

## Results on December 26

Node 25.9.0, lit-html 3.3.3, full jsdom document. The O4 modules built on
64ecbe033b5bd are unchanged (1,012,974 and 1,222,242 bytes). The benchmark
from PR #9586 alternated four page adapters across six processes per
comparison. Each process warmed up for 30 batches and timed 60 more,
rotating order with V8, 256 updates per batch. A separate observed batch
checked all 512 mutations. Each timed batch checked identity, markup
and sum afterwards. Other checks ran concurrently.

Median microseconds per warm update and median paired savings follow.
The first two rows use the PR parent 4e75a4ec54e2d. The last two also
include the local traversal change from PR #9586 in all four adapters.

| Target | Parent | Decode only | Arguments only | Both | V8 | Saved |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| WasmGC | 6.111 | 6.014 | 5.950 | 5.936 | 0.669 | 3.08% |
| Linear | 5.411 | 5.359 | 5.284 | 5.292 | 0.669 | 2.45% |
| WasmGC with #9586 | 4.918 | 4.831 | 4.762 | 4.751 | 0.680 | 3.66% |
| Linear with #9586 | 4.279 | 4.201 | 4.129 | 4.152 | 0.680 | 3.45% |

Both changes together improved all six process medians in each comparison.
The argument change accounts for most of the gain. On Linear the decoder
alone helps, but adds no clear gain on top of the argument change. It
removes the extra copy and catches a malformed name before dispatch.

With the PR alone the first render after initialization took 5.74 ms
on WasmGC, 6.06 on Linear and 3.24 on V8. Empty batch calls took 0.51,
0.72 and 0.46 µs respectively. See [the build measurements](9822-page-node-returns.md)
for compiler, O4, module construction and initialization of the same binaries.
The direct backend requires TreeWalker imports outside this adapter.

In a separate diagnostic, three processes checked all 3,840 numbers and
768 requests against a second identical batch before replay. With recorded
answers instead of any page work, WasmGC took 2.83 µs per update and
Linear 2.26. A real V8 update in the same processes took 0.74. Replay
includes calls across the boundary and the recording harness. It cannot
substitute for a rendering score. Investigate generated program work next.

The page tests cover nested calls, byte positions, interrupted input and
cached names with surrogate pairs. Keep the explicit empty writeback word
for calls even when the value itself is undefined. No change to the wire
format, reply writer, page permissions or generated code.
