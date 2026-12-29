---
id: 10414
title: Reuse the properties considered by reads of an unknown key
status: done
completed: 2026-12-28
sprint: current
created: 2026-12-28
updated: 2026-12-28
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
goal: npm-library-support
related: [8944, 9523, 10411]
---

## Problem

The jsdom 30.0.1 profile on d06378f3 includes 9,764 of 102,635 samples
under type inference during IR presentation. The measurements of the page
check in issue 10411 do not cover this caller. A separate local experiment
with 512 getter and setter pairs from CSSStyleProperties found 4,189,786
property lookups. The compiler repeatedly enumerates the same names to
answer reads whose key is unknown. A single property can gain more values
later in the analysis, even when the set of names stays fixed.

## Implementation Plan

- On d94b360f on 2026-12-28, measure the file-local flow used by declaration
  queries on the generated jsdom class. Compare CPU time, changes, values,
  rounds and type results, including the original file when feasible.
- In `src/ir/analysis/object-flow/objects.ts`, keep `AbstractObject.#held`
  responsible for choosing current or lifetime values. Move the key
  predicates and symbols needed by `PropertyValues` into its module to
  avoid a circular import. Retain the existing `spells` rules for
  ordinary, numbered, private, symbol and index names. Leave accessors,
  prototypes, late writes and objects passed to other code in place.
- In `property-values.ts`, replace enumeration followed by a second lookup
  of every matching key with a single traversal of the map. For repeated
  unknown-key reads, measure whether the result can be reused. Preserve
  insertion order, each contribution to `Cell.add` and the first reason
  for an open value. Use the existing reader notification in `facts.ts`
  if a derived result needs invalidation, without adding growth events.
- In `tests/issue-10414-unknown-property-reads.test.ts`, check dependency
  updates for new keys and later stores to known keys, unchanged reads,
  private and symbol names, accessors and existing analysis budgets.
  Compare against explicit per-property accumulation and Node where
  applicable. Run the existing focused object-flow tests.
- Accept a measured reduction with equivalent results and no new growth,
  a single selection rule and no package-specific cases or duplicated
  logic for combining types.

## Baseline

With Node 25.9.0 arm64 on d94b360f on 2026-12-28, the declaration query
on the generated jsdom class without the A/B load hook took 39,650.80 ms
of thread CPU for all 1,632 accessor pairs. A smaller in-memory case with
the first 512 pairs took 5,401.76 ms. A separate count on this case found 4,189,786 calls to
`PropertyValues.get` and 18,707,881 calls to `Fact.read`.

## Implementation Summary

`PropertyValues.matching` selects properties in map order, without the
former names array and lookup per name. The key definitions now live with
the selection rule. Existing callers retain the same imports from
`objects.ts`. Reads of a known name still use the clock. Numbered keys
and indices use the matching cells without a summary.

For `ANY` with more than one matching cell, keep a cell if it contributes
a type or widens the open source flags. A later copy of a type cannot add
it again. If an open destination has already removed an escaped object,
it will still filter that object at the next addition. Replay the original
cells in order so that the first reason for an open value, the filtering
at each addition and the growth counters are preserved.

Readers of the summary depend on the names and a shared fact. Changes to
a matching value, a new moment or a change to the certainty of a store
invalidate that fact. `Fact.invalidate` shares the notification code with
`changed` without counting the invalidation as another analysis step.
The original cell for a repeated value can still gain a different type.

## Measurements

On the same revision and date, each run used a fresh Node 25.9.0 process
with a 3,200 MiB old space limit. A local load hook supplied either the
three original TypeScript files or their replacements. Each pair used the
same hook. The second pair reversed the order.

The full input was jsdom 30.0.1's unchanged 2,365,036-byte generated
`lib/generated/idl/CSSStyleProperties.js` (SHA-256 prefix
`5b3b5ebf079b431d`). The 512-pair variant removed trailing accessors and
their corresponding enumerable entries in memory, retaining the symbol
keys. Both used the CommonJS loader with the literal dependencies linked,
then `analyzeMultiSource` with the compiler's checker and `declaredFlow`
with `hasLibrary`. The timer covers the queries for module declarations
in presentation order. Parsing, preparing the loader and building the
checker are outside the timer.

| Pairs | Order | Original CPU ms | Changed CPU ms | Original wall ms | Changed wall ms |
| ---: | --- | ---: | ---: | ---: | ---: |
| 512 | Original first | 3,368.32 | 1,688.43 | 4,883.66 | 2,445.74 |
| 512 | Changed first | 3,035.61 | 1,603.65 | 3,436.08 | 1,939.09 |
| 1,632 | Original first | 21,966.18 | 4,398.15 | 22,605.24 | 4,513.94 |
| 1,632 | Changed first | 18,923.88 | 5,264.16 | 19,749.15 | 6,504.04 |

The machine was shared. The initial runs and paired runs differed in
absolute times and peak resident memory. There is no general memory
claim. The hashes of the loading code, declaration flags and growth trace
matched in each pair. The full file reached 295,014 changes and 126,725
values in 21 rounds. The reduced file reached 94,534 changes and 40,485
values in 21 rounds. These are isolated compiler measurements. No full
jsdom compilation, package run or Test262 run was used in this comparison.

## Verification

- A read of 64 fields holding the same number passed that type into the
  destination 64 times on the original revision and once on this change.
- Across the nine type-view fixture groups of the walk tests, 218 programs
  gave the same 10,714 expression answers in order. The digest includes
  open sources, origins and counters (SHA-256 prefix `6761dd9cbbb5ab71`).
- The accessor and late-write control produced the same bytes before and
  after on both standalone backends. WasmGC emitted 56,022 bytes and
  Linear emitted 66,535 bytes, both without imports or abort bodies.
  Both agreed with Node and threw on an intentionally wrong expectation.
- An independent differential check made 4,111 reads across 12,375
  operations. Types and their order, open reasons and both growth counters
  matched. For readers that kept their key category, notifications also
  matched. Where a reader switched from any key to narrower keys, 238
  notification bits differed over the course of the run. The old code
  sometimes woke the reader again for a property it had stopped reading.
  The shared subscription expires when its summary is invalidated. The
  tests cover live dependencies after a switch, new moments of existing
  values and later changes in certainty.
- All 53 checks in the four suites for issues 10414, 9523, 8944 and 8869
  passed with one Vitest worker. The initial local Linear test specified
  the wrong target. Both execution checks now use the shared backend
  options. TypeScript 7, Prettier, Biome lint, the line and function
  budgets, coercion, oracle, dead-export and IR layering checks passed.
