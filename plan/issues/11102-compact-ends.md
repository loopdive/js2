---
id: 11102
title: Reuse the end of each block during heap compaction
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: high
horizon: s
feasibility: high
task_type: performance
area: runtime
goal: performance
related: [10191, 10554, 10598, 10783, 10927]
assignee: ttraenkler/codex-astra-compact-ends
---

## Implementation Plan

Following a block already gives the address just beyond its padded
payload. The compactor discarded that address and dispatched on the
same type a second time to compute its size. Use the end in both the
marking and moving passes. Keep the copying collector's size calculation,
which needs the length before making its first copy.

A block has its first bit set before being put on the mark stack.
Following references first is safe even with cycles. Other marks can
set neighbouring bits in the same word, so the scan still combines its
bits with the current word. If the stack filled up, keep the next address
across a drain of pending marks before continuing the bitmap walk.

## Verification

A five MiB heap leaves room for two stack segments and 50,000 reachable
wrappers. Each wrapper points back to its own box. The test checks the
stack capacity and the entries around the segment boundaries. In a local
negative control without the second marking pass, entry 32,768 was the
first wrong result. With the pass, all 50,000 entries matched.

The literal split test also failed on the unchanged base. With four-byte
elements, the memo first moved on call nine. The test now leaves room
for 16 calls and retains both address and value checks.

In a separate instrumented copy of the full formatter on its second call,
size lookups fell from 11,417,264 to 4,789,626. Both versions followed
24,387,483 blocks. Instrumentation was absent from the timed processes.

The same program was timed on arm64 without profiling. The original
and changed modules each came from a common preparation of the three
targets. Sixteen rounds rotated and reversed the order of fresh processes.
Both calls in each process had the expected length and checksum.

| Output | Second call before, ms | After, ms | Median paired change | Faster pairs |
| --- | ---: | ---: | ---: | ---: |
| Native | 981.5 | 963.5 | -1.29% | 14/16 |
| Linear | 1226 | 1210.5 | -1.02% | 13/16 |
| GC, identical bytes | 1481 | 1504 | +0.17% | 7/16 |

The differences are small. The first call including startup showed
no clear gain. All 104 local tests in 14 files passed.
