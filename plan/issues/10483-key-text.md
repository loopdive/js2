---
id: 10483
title: Precompute selected key text for guarded literal layouts
status: done
completed: 2026-12-29
created: 2026-12-29
updated: 2026-12-29
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
goal: performance
area: compiler
---

## Implementation Plan

Measure complete text and length-only calls independently against the same
source on Node and Bun. Isolate the enumeration and concatenation costs with
a separate label builder. Reuse joined-keys.ts and project-key-joins.ts to
prove that the loop selects truthy entries into a private accumulator.
Use the literal layout checks in literal-key-lists.ts to supply precomputed
text only for small, bounded, ordered sets of own enumerable string data.
Keep the original traversal for unsupported shapes, effects, mutations and
missing proofs. Never use a profile as a proof of key identity or order.

Test observable text on both standalone backends against Node, including
symbols, accessors, inherited properties, deletion, empty names, indices
and forced misses. Share the existing receiver and enumeration guards and
keep the common length projection independent of the text optimization.

## Implementation result

For a private string accumulator in a for-in loop such as `o[k] && (s && (s += "|"), s += k)`, retain the separator until we know the object layouts. Prepare at most one two-key and one three-key table per program for a single separator. These tables contain at most 12 immutable strings. Values remain dynamic. A checked truth mask selects the text.

The existing loop handles every miss. Check the prefix and separator, ordinary receiver and prototype chain, table existence and capacity, count, insertion order, key identities and descriptors. Decline accessors before reading any value that could invoke user code. Preserve observable loop bindings. Builders with a length specialization retain their original code to avoid paying for tables on cold full-text calls.

### Refactor and review

Share the receiver test, key-list walk, accumulator analysis and literal layout guard with the existing reductions. Separate layout discovery from native realm assembly. Reuse the ordinary name vector and UTF-16 literal initializer.

The independent static review identified a mutation fixture with competing layouts, insufficient coverage of forced misses, and redundant traversal when no layout qualifies. Split the fixtures, verify table installation in emitted Wasm, execute forced misses on both backends, and leave a null result without scanning prototypes in the packed helper when no table qualifies. Check the separator before traversing the chain. Review found no outstanding correctness blocker.

### Verification

- 350 distinct tests across 11 files passed with IR_VERIFY_ALLOC=1. The 30 new cases cover emitted tables, mutations, proxies, compact records, overriding descriptors and getters, throwing, changed key order, mixed truth values, live keys, UTF-16, competing layouts, and forced misses.
- Rechecked all 70 key text and length cases after ensuring only matched joins advance the forced-miss counter. The native instructions in all six final builds match the measured programs byte for byte.
- Typecheck, lint, compiler boundary inventory, size and function budgets, coercion and oracle checks, and dead exports passed. No full Test262 run locally.

### Measurements

Apple Silicon, 2026-12-29. Median warm loop time in ms for one million calls. Each cell covers 32 fresh processes in two series with reversed starting order. Rotate all four programs each round. Each process runs 1,000 warm-up calls. Verify the warm and measured checksums independently. JS2 uses --native without training. V8 uses stock Node 24.24.0 and Bun 1.5.0 uses build --compile. Times exclude process startup and compilation.

| Driver | 7564534544 | This PR | V8 | Bun | Wins vs prior / V8 / Bun |
|---|---:|---:|---:|---:|---:|
| Three keys, two-unit delimiter | 49.337 | 18.611 | 42.667 | 33.721 | 32 / 32 / 32 |
| clsx, all code units | 49.960 | 37.397 | 35.023 | 38.799 | 32 / 3 / 26 |
| clsx, last code unit | 49.427 | 36.013 | 26.218 | 40.612 | 32 / 0 / 32 |
| clsx, string and object, length | 18.429 | 18.512 | 32.689 | 21.045 | 12 / 32 / 31 |
| clsx, number or array and object, length | 30.367 | 31.216 | 47.642 | 40.382 | 12 / 32 / 32 |
| clsx, false and object, length | 16.637 | 16.708 | 15.820 | 17.879 | 14 / 8 / 30 |

The three-key case selects two or three names with a double colon separator. The clsx 2.1.1 driver passes a fresh two-field literal with one changing flag. The full-text driver sums every UTF-16 code unit. The last-character driver reads just the final unit. The new text specialization adds 824 bytes of native instructions for these two clsx drivers and 1,696 bytes for the three-key case. All three length-only controls have byte-identical native instructions.
