---
id: 10320
title: "Shorten dynamic string-key reads of ordinary tables"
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
related: [10313, 10316]
---

## Problem

The standalone-dynamic drivers for color-name and eslint-visitor-keys
select a string and use it to look up an array in an ordinary table.
Both still trail V8. The emitted code asks about several numeric cases
and calls the general property finder before reading a data entry.

## Implementation Plan

Separate the cost of selecting the key from the lookup. Measure the
ordinary table hint, its fallback and the order of the dispatch. Reuse
the existing guarded operations wherever possible. Validate against
Node for aliases, equal but distinct strings, misses, mutations,
proxies, accessors and numeric keys. Compare unchanged package drivers
on both backends with the parent revision and JS.

Control measurements isolate the second operation. The dynamic lookup
followed by a truthiness test takes about 14 ns on WasmGC, but even a
constant key followed by a read of element zero takes 31 ns. Freezing an
array exposes its dense elements to the descriptor table. Check the
current own array data entry after a dense miss, including the length.

For shared library builds pass the existing wholeRuntime flag from
native-realm.ts to fillNativeIndexKeys in native-realm-arrays.ts.
Do not collect application literals there. Exercise the same library
with and without digit keys in the existing image comparison.

## Implementation

After a dense miss the constant-index path now reuses the ordinary
own-data probe with the original canonical string key. Only the read
admits array tables. Absent entries, accessors, proxies and null values
keep the full Get. Writes retain the previous guards.

When an exposed element first needs a property key, the index cache
reuses a matching digit literal from the program. This makes identity
comparison possible even though the descriptor was created at runtime.
The search runs on cache misses only and has at most ten candidates.
Other keys use the same decimal formatting and cache as before.

A second length probe duplicated the existing array length read.
An additional slot hint did not reliably improve lookup, and moving
the data read ahead of numeric dispatch would add work to numeric
keys. None of those experiments are included.

## Results

Darwin arm64, Node 24.24.0, V8 13.6.233.17-node.66, prepared -O4.
Unchanged standalone-dynamic package drivers compared with 0aba8a6c30
and JS. Median thread CPU ns per iteration over five fresh processes
per driver, each taking the median of 61 batches after ten warmups.
Each batch rotated the five implementations, varied the seed and ran
24000 or 24001 iterations. Checksums matched JS throughout. Startup,
module initialization and compilation are excluded.

| Package | JS | WasmGC before → after | Linear before → after | Bytes Δ GC / Linear |
| --- | ---: | ---: | ---: | ---: |
| color-name 2.1.1 | 32.12 | 44.62 → 20.75 | 51.96 → 27.83 | −111 / −25 |
| eslint-visitor-keys 5.0.1 | 26.92 | 47.08 → 46.79 | 52.83 → 53.38 | −44 / −35 |

Both backends won all five color-name runs. The length workload
remains slower than JS and moved within 1.1% of its baseline.
The results describe these input selections and reads only.

## Checks

The emitted index key is identical to an existing literal in the
prepared cache test. Both backends agreed with JS on changing
descriptors, sealed writes, frozen arrays, proxies, getters, inherited
holes and computed strings. All four changed root suites passed
(49 tests), as did the focused computed-access, length and proxy
suites. TS7, staged lint, budgets, layering and dead exports passed.

## Compiled library correction

On 2026-12-28 the library check in merge group 52275071698 reported
a different body for native-realm:arrays:index-key in all 24 Temporal
and Intl cases. A new host image case with the key "7" reproduced the
same rejection on c2446d070c even though its output was correct. With
the whole-runtime guard the case uses the image without a diagnostic
and agrees with the independent build. The common formatter keeps
its numeric index cache. Only per-program code uses literal identity.
