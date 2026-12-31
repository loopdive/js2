---
id: 9965
title: "Fill RegExp result storage directly from capture slots"
status: done
created: 2026-12-27
completed: 2026-12-27
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: runtime
language_feature: regexp
goal: performance
related: [9152, 9736, 9953]
---

# Fill RegExp result storage directly from capture slots

In six profiles per target of the 676 TypeScript 5.9.3 version-range
cases, the realm's exec helper itself accounted for 7.94% of 27,879
WasmGC samples and 6.71% of 20,174 linear-memory samples. These shares
exclude the matcher and other callees. They are no estimate of savings.
The helper knows the number of array elements, yet it appends each one
through the path for a growing array.

## Implementation Plan

- In `regExpExecResult` in
  [realm-regexp-result.ts](../../src/runtime/wasmgc/values/realm-regexp-result.ts),
  create one dense sequence with exactly one slot per group, including
  group zero. Fill it once from the existing capture pairs. Absent groups
  are own properties holding undefined. Exclude the matcher's scratch slots.
- Pass that sequence through
  [native-realm-regexp.ts](../../src/backend/wasmgc/resources/native-realm-regexp.ts)
  to the existing `newArray` in
  [dense-array-bodies.ts](../../src/runtime/wasmgc/values/dense-array-bodies.ts).
  Derive length and size from the storage. Keep normal sparse arrays on
  their original allocation path. Use the same neutral instructions for
  WasmGC and linear memory.
- Compare both targets with Node for exact-capacity boundaries, named and
  unmatched groups, indices, lastIndex, custom exec and subsequent writes.
  Run [the new controls](../../tests/issue-9965-regexp-capture-storage.test.ts)
  and [the existing RegExp suite](../../tests/issue-9152-around-a-regexp-search.test.ts).
  Validate the 676 dynamic cases and report timings separately from bytes.

## Results on 2026-12-27

Both targets now fill one exact-size sequence before publishing the array.
The matcher's existing sequence already covers twice the group count plus
scratch space. The new allocation is bounded by that count. This avoids
the 16-element starting capacity and the append, growth and copy logic
during construction. It does not remove the observable array, deduplicate
captured strings, or change the search, named-group and indices algorithms.
Later writes still use ordinary array operations.

Both suites passed (12/12) and `pnpm run typecheck` passed. The dynamic
[TypeScript semver workload](../../tests/dogfood/typescript-upstream-suite.mjs)
used 676 upstream VersionRange triples from TypeScript 5.9.3. Every batch
matched all 311 positive and 365 negative expectations, including on native
Node 25.9.0. SHA-256 of the JSON input triples was
`a2c9ac54fdc70014c505a16de2611b2edc040312947fa85904e55f6e2f6ba2d3`.

Compare Prepared O4 against `eb07acfabd11e`. Each of 12 fresh processes per
target evaluated native JS and both Wasm modules in rotating order, after
loading the inputs once. Each row gives the median of process medians in
ms per 676 cases, excluding compilation, instantiation and input transfer.
The paired change uses within-round ratios, 48 warmups and 96 measured
rounds per process. Its 96% sign interval uses the third and tenth of the
12 ordered process medians.

| Target | Before | After | Native V8 | Paired change (96% interval) | Module bytes before → after |
| --- | ---: | ---: | ---: | ---: | ---: |
| WasmGC | 2.075 | 1.988 | 0.587 | −1.38% (−7.07% to +1.69%) | 252,746 → 252,726 |
| Linear | 2.370 | 2.233 | 0.603 | −0.56% (−6.92% to +5.21%) | 356,166 → 356,209 |

Neither interval establishes a speedup. Single compiler observations
(before → after, seconds) were 7.23 → 14.94 for GC and 5.82 → 5.71 for
linear, plus 0.93 → 1.61 and 1.11 → 1.05 respectively for wasm-opt.
Concurrent test runs and single builds prevent a compile-time conclusion.
These measurements cover the version-range workload only. Full package
compilation, full test262 and heap savings were not measured here.
