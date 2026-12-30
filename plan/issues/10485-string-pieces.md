---
id: 10485
title: Reduce short string piece copying in native concatenation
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

Measure how the small-copy and flatten paths affect full string consumers.
Compare shorter copies and static knowledge of string layout with the current
batched concatenation. Share existing lowering and keep the original paths
where there is no evidence for a change. Verify exact UTF-16 units, offsets,
empty and missing parts, long strings and non-flat inputs on both backends.
Measure whole results and partial reads against stock V8 and compiled Bun.

Use the existing checked range in backend/linear/heap.ts. Keep the two
loads in short-unit-copy.ts before both stores and compare each destination
unit with copyWithin for overlapping ranges. Share flatOr between flatten
and concat in runtime/wasmgc/values and reuse nativeStringLiteralInstrs in
native-string-output.ts. Keep the linear variant with the existing binary
replacement in compiler/linear-concat.ts. Verify original WasmGC output
tests and require the length-only native controls to retain their code.

## Implementation result

For a checked i16 sequence copy, load both ends of a short range before either store. For two or three units the words are 32 bits wide. Four through eight units fit two 64-bit loads. Preserve the existing bounds checks even for zero length, use one 16-bit copy for a single element and use memory.copy beyond eight. This also handles copies within one array in both directions.

Install linear batch bodies through the same function mapping as the binary concat body. For a one-unit piece use a single read and write in both binary and batched joins. Binary joins keep the existing call to flatten. In batches, flat strings bypass that call, with the original conversion still available for encoded strings and ropes. The null-sentinel substitution runs before the lengths are read. WasmGC retains its existing short scalar loop.

### Refactor and review

Share the representation test in flatOr, the undefined-literal materialization in nativeStringLiteralInstrs, and the instructions for a single unit in both copy strategies. Extract the overlapping moves from heap allocation and keep the parameter and range checks in one place. The independent static review found no blocking issue. Added full surrogate and embedded-zero comparisons, a missing argument and a function-position test with an import and reordered batches in response to review.

### Verification

310 tests in eight files passed with IR_VERIFY_ALLOC=1 and one worker. These cover both backends, overlapping moves and traps, keyed joins, string output and flattening, and import and function positions. A separate native program checked lengths and every UTF-16 unit for 8,712 joins of shifted slices from zero through 65 units, with embedded zeroes and unpaired surrogates. JS2, Node and compiled Bun each reported zero mismatches. Type checking, Prettier, lint, the compiler boundary inventory, LOC and function budgets, coercion and oracle checks, and dead export checks passed.

### Measurements

Apple Silicon, 2026-12-29. Median warm loop times in milliseconds per million calls, 36 fresh processes per program in two series with reversed starting order. Rotate six programs each round, including two intermediate JS2 variants. Each process runs 1,000 warm-up calls. Verify the warm and measured checksums independently. JS2 uses --native without training, V8 uses stock Node 24.24.0 and Bun 1.5.0 uses build --compile. Times exclude process startup and compilation.

| Driver | 4f6e39d7c6 | This PR | V8 | Bun | Wins vs prior / V8 / Bun |
|---|---:|---:|---:|---:|---:|
| Two pieces, varying slice lengths | 13.700 | 9.720 | 22.711 | 19.116 | 36 / 30 / 36 |
| Five pieces, varying slice lengths | 20.258 | 13.484 | 39.039 | 26.515 | 36 / 36 / 36 |
| Three keys, two-unit delimiter | 26.366 | 25.796 | 58.550 | 51.440 | 16 / 36 / 36 |
| clsx, all code units | 49.570 | 43.377 | 46.546 | 54.850 | 33 / 27 / 35 |
| clsx, last code unit | 43.502 | 38.998 | 32.462 | 52.478 | 35 / 3 / 36 |
| clsx, string and object, length | 21.969 | 21.316 | 40.271 | 27.633 | 28 / 36 / 36 |
| clsx, number or array and object, length | 35.148 | 35.763 | 58.432 | 51.778 | 12 / 36 / 36 |
| clsx, false and object, length | 21.878 | 22.611 | 27.608 | 32.523 | 15 / 26 / 36 |

The binary variant with a second inline representation test reduced two-piece time further, but lost 4.1% and 3.0% on two length consumers. Keeping the original flatten call there reduces generated code and avoids the larger slowdowns. The planned byte identity check for length consumers failed. They share the copy helpers with reachable fallback code. Native text changed by +264, +256 and +380 bytes for the string, mixed and false cases respectively.

Background load varied substantially. In a separate check with only the four reported programs and 32 fresh processes per program, the two-piece and five-piece joins beat the prior build in 32/32 pairs each. Full clsx text took 39.412 ms versus 44.307 previously, 41.655 for V8 and 49.126 for Bun, faster in 32, 29 and 32 pairs respectively. Reading the last code unit still lost to V8 in all 32. The false-argument length test was close to V8, with 20/32 wins. The mixed length case showed a small cost against the prior build in both runs. Median paired changes were +2.05% and +1.36%. The three-key scan was +0.61% and +0.77%. These paired percentages compare times within each round and can differ from ratios of marginal medians. These results concern the stated inputs and do not establish a general engine lead.

The slice drivers vary two slice lengths by seed and alternate runtime pieces inside a two-part or five-part join. They sum the length, second and final code units. The clsx 2.1.1 driver passes a fresh two-field literal with one changing flag. The full-text driver sums every UTF-16 code unit. The last-character driver reads just the final unit. The three-key driver selects two or three names with a double colon separator.
