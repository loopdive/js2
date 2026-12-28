---
id: 10313
title: "Read a dense element before dispatching on a dynamic receiver"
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
related: [8552, 9598, 10308]
---

## Problem

The read in `table[key][0]` can test six primitive and function kinds
before asking for an element. It does this even when the value actually
returned by the table is a dense array on every iteration.

## Implementation Plan

Use the existing dense element operation with a proven index. Reuse the
member probe's null-miss branch and isolate the constant element read from
the general constant property dispatch in dynamic-member-access.ts.
Require a possible array and retain the full original read on a miss.

Compare the runtime-dynamic color-name driver and ordinary nested arrays
against the previous revision. Test both targets against Node on mutations,
holes, inherited properties, getters, proxies, strings and nullish values.
Verify that reads on known primitives gain no array checks.

The dense probe alone helped nested arrays but missed on the frozen npm
table. Check whether ordinary data reads can admit integrity flags through
the shared object guard in ordinary-data-groups.ts. Keep writes and grouped
updates as restrictive as before. Require a live own data descriptor.

Two unchanged tests, 10168 and 8863, failed on the parent revision. The
first lost the specialized member read. The second sent a numeric loop
through the general entry when other callers supplied string keys.
Compare the typed variants and check both tests without adjusting them.

## Results

A single own-data read can now accept a sealed, frozen or non-extensible
ordinary object. Writes still need unmarked storage. A constant array index
on a dynamic value keeps the primitive string path first and tries dense
storage before the other kinds. Holes, null payloads, proxies, accessors
and inherited properties keep their ordinary semantics.

For a primitive string at index zero, return the string itself when it
contains exactly one UTF-16 code unit. The ordinary bounds check still
handles an empty string. Only the valid arm uses the substring end, so
the extra range selection for that end was redundant.

The numeric version accepts a raw f64. Account for unboxes removed on a
parameter already tested for a number. This picks the numeric key for
the loop in 8863 and keeps the helper in 10168 above the original cost
threshold. The entry guard and general version are unchanged.

### Measurement

Compare 266497c7d0 and this change on Darwin arm64, Node 24.24.0, using
compilePreparedBenchmark with numeric wrappers of arity two and level 4
without LLVM. Use the existing standalone-dynamic drivers for color-name
2.1.1 and eslint-visitor-keys 5.0.1. Rotate JS, the two baseline modules
and the two changed modules each round. Check every result against JS.
Separate Node runs with --trace-opt confirmed TurboFan optimization of
the JS loops.

The table reports foreground thread CPU ns per iteration, the median of
five process medians. Each has 10 warmup rounds and 61 measured rounds
alternating 24000 and 24001 iterations for packages, 48000 and 48001 for
the two small loops below. Set seed to (round + 15) * 31, starting at
round -10. Size changes are bytes for WasmGC and linear respectively.

| Workload | V8 JS | WasmGC before → after | Linear before → after | Bytes |
| --- | ---: | ---: | ---: | ---: |
| color-name | 32.04 | 56.54 → 42.58 | 59.00 → 48.75 | −3 / +43 |
| eslint-visitor-keys | 26.46 | 62.46 → 44.75 | 58.12 → 52.71 | +60 / +56 |
| Nested arrays | 1.48 | 10.15 → 7.29 | 11.75 → 8.10 | +196 / +320 |
| One-unit strings | 1.54 | 15.04 → 11.06 | 13.87 → 10.58 | same module |

```js
const data = [[1, 4], [2, 5], [3, 6], [4, 7]]
const text = ["a", "b", "c", "d"]
export function run(n, seed) {
  let s = 0
  for (let i = 0; i < n; i++) s += Number(data[(seed + i) & 3][0])
  return s
}
export function other(n, seed) {
  let s = 0
  for (let i = 0; i < n; i++) s += text[(seed + i) & 3][0].length
  return s
}
```

These cases still trail V8. The npm drivers time a particular read and
their input selection. They do not measure an entire application.

A mixed scanner counts stars in two 20-unit strings and a four-element
array in rotation, with 2400 or 2401 iterations per round. It shows no
clear gain across five runs. Medians were 257.08 → 254.06 ns on WasmGC
and 232.40 → 225.74 ns on linear, with V8 at 105.37 ns. The module grew
by 108 and 239 bytes respectively.

### Checks

The new tests exercise both backends, including forced fallback, mutation,
string code units, proxies and missing properties. The focused suites for
10308, 8954, 9865, 9569, 8863, 10168 and the own-key cases in 7693 passed.
