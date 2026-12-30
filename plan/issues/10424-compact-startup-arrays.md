---
id: 10424
title: Reduce startup work for constant arrays in large standalone programs
status: done
sprint: current
created: 2026-12-28
updated: 2026-12-29
completed: 2026-12-29
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
goal: npm-library-support
related: [10402, 10423]
---

## Problem

The TypeScript 5.9.3 runtime-dynamic module in the frame-size experiment
contains 24.2 MB of globals in 76.6 MB, including millions of constants
used to construct arrays. The one-time cost of loading a useful program
matters alongside the warm operation. Count layouts before choosing an
encoding. Check the real program and the other programs using that layout.

## Implementation Plan

- Check `src/backend/wasmgc/startup/constant-objects.ts`,
  `object-stream.ts` and `object-loader.ts` for the precise eligibility
  rules of the existing passive-data path.
- Reuse the representation for suitable values only where there is
  measured benefit. Preserve type, order, sharing, object identity and
  the meaning of initializers. Keep the decision independent of the
  package. Add controls for lengths, values and identity.
- Compare emitted size, startup phases and warm execution separately.
  Verify unchanged results, including the actual dynamic TypeScript
  driver where possible. If the experiment loses, explain why before
  proposing the next step.

On 2026-12-28 the #10402 TypeScript O0 image
(`fbd6f945737767c94912c44e4157539f4cd865285675f96f4ad6d84590c9e19e`)
had 31,317 constant mutable i16 arrays holding 8,344,004 code units.
Their operands and `array.new_fixed` instructions occupied 23,131,409
bytes. Of these units, 5,370,395 were inside immutable function
descriptors. Another 2,755,139 were in globals whose declared type is
the nullable base string but whose final constructor makes its hashed
subtype. Of all units, 7,691,956 fit in ASCII.

The startup loader already allocates mutable numeric arrays longer than
10,000 elements with `array.new_default` and fills them using
`array.new_data` and `array.copy` in the start function. Moving all
shorter arrays there would hide text from the existing string store,
which keeps ASCII in one byte per code unit and decodes each string on
first use. Investigate restoring that opportunity first.

- In `src/backend/wasmgc/startup/constant-objects.ts` preserve the
  source reference of pending function metadata through the snapshot,
  using the existing immutable field marker from
  `src/backend/wasmgc/startup/object-types.ts`. Preserve the reference
  of every shared object and keep closures, names and prototypes distinct.
- In `src/backend/wasmgc/texts/literal-texts.ts` check the actual string
  constructor before grouping compatible text representations. A
  reference needed by another constant initializer or an exported
  global still disqualifies a text. Keep existing use thresholds.
- Test the path through `tests/issue-10424-startup-arrays.test.ts`
  using repeated calls, separate instances, identity, mutation, shared
  text, NUL, non-ASCII and isolated UTF-16 surrogates. Check both
  materialization and storage. Measure module bytes on the same
  sources before and after the change. Label any isolated rewrite of
  the #10402 image as an experiment separate from compiler results.

A follow-up layout check on 2026-12-29 distinguished the mutable
`used` count of a rope's tail from a hash. Verify the full hashed
string form and i16 backing before storage. Test a tail, a record
starting with an inline name and a short source as negative controls.
Use the runtime string fixture in
`tests/issue-10008-shared-source-texts.test.ts` so its shared-source
checks also exercise a real type and constructor.

## Result

An evaluated startup may build a function name inline before the
source reference. The pass now checks the marked immutable last field
of the descriptor, scanning earlier operands for other uses as before.
A source large enough for storage gets its own immutable reference when
needed. Shared objects keep their existing global. The source stays
inline below 65 code units. The existing text store still decides
whether the decoder pays for itself across the whole module.

The selection uses the concrete constructor. It requires the runtime
hashed flat string form and a mutable i16 string-data array. A record
containing an inline string and a rope tail of capacity 640 with 17
used units both reproduced incorrect selection before the layout
check. Both now stay intact. The pass reuses the runtime field count
and the startup reader uses the field metadata directly. Grouping by
form serializes each candidate once. Numeric array loading is unchanged.

## Isolated TypeScript image experiment

On 29 December 2026 a diagnostic rewrite of the #10402 module packed
8,767 inline sources of at least 65 units with the existing text
encoder. Their 5,205,887 code units occupied 4,703,379 bytes. The
remaining 1,348 shorter inline sources held 55,625 units. This rewrite
kept the existing global indices and put each stored-text descriptor
directly in the owning initializer. The compiler retains a separate
reference and can also relocate eligible base-typed strings. Its output
can differ from this experiment.

| Node 25.9.0, median of three fresh processes | Original O0 | Image experiment |
| --- | ---: | ---: |
| Module bytes | 76,552,839 | 67,406,315 |
| WebAssembly.Module (ms) | 155.88 | 91.17 |
| Instance and initialization (ms) | 139.76 | 88.99 |
| First dynamic operation (ms) | 152.38 | 151.15 |

The image hash was
`034d7e8e0b430dc5dcc6cf80d79bb1ee8a0d3556cf7d30bf50911ac60af83808`.
Both modules instantiated with no imports and returned 47 on the first
operation and 48 for seed −6 in a fresh instance. Differences between
successive batch sums matched all 143 expected output lengths for
seeds −6 through 6 and positions 0 through 10. The experiment neither
rebuilt TypeScript nor measured a warm speedup.

## Prepared compiler check

At base `0a252281bbf48e`, a standalone factory built two closures at
one call site, compared their source texts, changed one property, checked
prototype identity and hashed all 624 source units. The same program
after the change held its marker once in the text store. In each of two
instances the first three calls matched Node (498120, 498121, 498122).
The regression suite additionally compares every source unit with Node,
including a NUL and lone surrogates, at one and at two call sites.

| Six fresh Node 25.9.0 processes per build | Base | Candidate |
| --- | ---: | ---: |
| Module bytes | 71,027 | 69,883 |
| WebAssembly.Module (ms) | 0.417 | 0.454 |
| Instantiate (ms) | 0.289 | 0.345 |
| First call with source read (ms) | 1.093 | 1.669 |
| Warm call (µs) | 9.746 | 10.678 |

Each process warmed up for 250 calls then timed seven batches of
300. The six warm pairs split three wins each, spanning 7.4–12.7 µs.
The first read now decodes the text and caches it. A program that reads
its source immediately pays that cost on first use.

Eight additional processes compared both binaries in the same process.
After 4,000 warmups per binary, each ran 30 groups of four batches
of 300 calls in ABBA and BAAB order. Medians across 240 groups
were 10.844 and 10.849 µs per call, respectively. The candidate won
124 groups. The median paired time ratio was 0.993 with the 10th and
90th percentiles at 0.659 and 1.444. There is no reliable difference
in warm time.

All 65 tests in eight focused suites passed with `IR_VERIFY_ALLOC=1`,
including source demand, shared metadata, stored error messages and
evaluated startup. TS7, Biome, LOC, function, flat directory, coercion,
oracle, dead export and compiler boundary inventory checks passed.
Test262 was not run locally.
