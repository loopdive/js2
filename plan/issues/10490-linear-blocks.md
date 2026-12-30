---
id: 10490
title: Reserve adjacent fixed-size blocks together on linear memory
status: done
created: 2026-12-29
updated: 2026-12-29
completed: 2026-12-29
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
goal: performance
area: compiler
---

## Implementation Plan

A dynamic two-property object literal on ARM64 checks the available bytes
four times in its hot loop. Inspect the straight-line output of the linear
backend. Group small fixed-size allocations where the constructor and every
intervening instruction are known. Preserve payload addresses, all headers,
alignment and the order of field writes. Never cross a call with unknown
effects, a branch, a release or a read of memory size. Check changes to growth
and fallback for dynamic lengths, temporary records and exceptional cases.
Compare the same unmodified clsx callers with the previous native build, V8
and Bun. Check the emitted code and runtime behavior on both backends.

Keep sizing and placement in a single linear backend pass. Share the
field and type initialization between ordinary constructors and those
given an address, with one registration path for records and sequences.
Require a single allocator call with the original four initializers,
no duplicated layout or alignment rules, and unchanged memory growth.

## Verification


242 tests in ten files including the allocator, neutral programs on both backends, object reuse, large records, realm behavior, call memory, optimized linear modules, joined keys and key text. IR_VERIFY_ALLOC=1. TypeScript 7, Prettier, Biome, size budgets, coercion, oracle and dead export checks. No full Test262 run.

## Measurements

Apple Silicon, 2026-12-29. Untrained JS2 --native, Node 24.24.0 with default V8 settings and Bun 1.5.0 build --compile. Times are medians in milliseconds per million iterations or 200,000 for fast-deep-equal 3.1.3. Each program ran in 24 fresh processes after 1,000 warm-up calls per process. Two series in reverse initial order with position rotation in each. Warm and timed checksums checked against independent expectations. Startup and build time excluded. Background load varies.

The first table compares this patch with b600a52af5. The second uses a separate integration copy on top of #10277. That branch contains earlier string and key optimizations and is not included in this PR.

| Workload | Previous | JS2 | V8 | Bun | JS2 wins vs previous / V8 / Bun |
|---|---:|---:|---:|---:|---:|
| clsx false + object | 17.769 | 16.834 | 16.519 | 19.609 | 23 / 13 / 23 |
| clsx string + object | 18.788 | 18.058 | 33.789 | 22.755 | 21 / 24 / 24 |
| clsx number or array | 30.322 | 30.221 | 46.615 | 40.020 | 14 / 24 / 24 |
| clsx all units | 39.686 | 38.600 | 37.819 | 42.556 | 16 / 7 / 23 |
| clsx last unit | 37.240 | 36.335 | 27.365 | 43.369 | 14 / 1 / 23 |
| clsx Unicode suffix | 35.643 | 34.207 | 52.160 | 38.127 | 16 / 24 / 22 |
| Three keys | 19.711 | 18.822 | 44.438 | 35.901 | 19 / 24 / 24 |
| Five pieces | 16.082 | 16.334 | 28.062 | 21.856 | 14 / 24 / 23 |
| Two pieces | 11.285 | 11.413 | 15.759 | 16.125 | 14 / 16 / 24 |
| fast-deep-equal existing | 65.069 | 65.314 | 9.603 | 7.132 | 10 / 0 / 0 |
| fast-deep-equal fresh | 66.132 | 66.711 | 9.960 | 8.108 | 7 / 0 / 0 |

Integration check on top of 3ca8132d8a from #10277

| Workload | Previous | JS2 | V8 | Bun | JS2 wins vs previous / V8 / Bun |
|---|---:|---:|---:|---:|---:|
| clsx false + object | 17.014 | 16.405 | 16.277 | 18.687 | 19 / 12 / 23 |
| clsx all units | 36.248 | 36.019 | 38.264 | 43.537 | 13 / 23 / 23 |
| clsx last unit | 27.848 | 28.046 | 29.397 | 48.034 | 17 / 22 / 24 |

The two-field object case wins 23/24 pairs against the base, 23/24 against Bun and 13/24 against V8. The V8 result is inconclusive. The string and object case wins 21/24 against the base and 24/24 against each engine. Reading the last code unit still trails V8 on this branch. With the earlier string changes included, it wins 22/24 against V8 and 24/24 against Bun. Most of that gain already exists in #10277.

Fast-deep-equal remains well behind both engines. With a fresh object the paired median is 2.37% slower than the base and only 7/24 pairs win. Both orders show a slowdown (+0.79% and +2.69% paired medians). The native code for this case shrinks by 532 bytes. A follow-up at 600,000 iterations confirms the direction with a smaller effect (+0.60% paired median, 8/32 wins). The byte-identical control is within 0.03% at 8/16. Existing-object equality and the two- and five-piece controls have unchanged machine code. A separate attempt at packing both header fields into one write lost 27/32 pairs in the target case and was dropped.

Five zero-iteration launch controls won all 120 pairs against each engine. The baseline already had this startup advantage.
