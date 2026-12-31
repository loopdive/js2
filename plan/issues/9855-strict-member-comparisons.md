---
id: 9855
title: "Keep direct string and array operations across strict member comparisons"
status: done
completed: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
priority: high
feasibility: medium
task_type: performance
area: ir
goal: npm-library-support
related: [8624, 9843]
---

# Keep direct string and array operations across strict member comparisons

An unknown key may expose a prototype or constructor. A strict equality
test consumes the result without invoking a conversion or passing that
value to any code. The comparison of a computed property to undefined
in cookie is the only computed read that prevents the existing proof.
The compiled valueSlice function accounts for about 24–25% of CPU
samples on both targets at 611d14cef17fc.

## Implementation Plan

In src/ir/analysis/condition-position.ts use the existing strict equality
operator predicate. Check the use of the computed read in the prototype
walk in src/ir/realm/pristine-prototypes.ts. Follow
parentheses. Limit the exemption to the immediate operand of strict
equality or inequality. Preserve traversal of both operands and the key,
including getters, calls and nested reads. A destructuring key is not
such an operand. Reuse computedReadKey directly. The walk should need no callback or
mutable state and leave the general realm write analysis unchanged.
Reuse the existing direct string and array paths, with no package test,
new runtime guard or separate backend lowering.

Check both backends against JavaScript with effectful keys, getters,
replacements and indirect escapes. Test the prototype decision and the
generated path. Check targeted Test262 verdicts against main. Measure
the pinned dynamic cookie driver with V8, direct Wasm and both Prepared
targets. Check other npm workloads for changed code and the independent
computed-read patch for overlap.

## Results

On 2026-12-26 the dynamic cookie 2.0.1 driver in
scripts/generate-npm-compat-report.mjs generated an eight-pair header
per iteration and checked the first and last values. Node 25.9.0,
O4 with names, main 611d14cef17fc. Two processes per target rotated
and reversed the four lanes. Each discarded eight batches and kept
32. A batch ran 18,000 iterations, or 64 for the old direct compiler.
Warm columns give median nanoseconds per iteration. The last column
compares paired times.

| Prepared target | Main | Change | V8 | Direct | Time saved |
| --- | ---: | ---: | ---: | ---: | ---: |
| WasmGC | 1,004.0 | 836.1 | 325.2 | 3,397.8 | 17.0% |
| Linear | 1,128.8 | 929.5 | 334.8 | 3,244.1 | 17.8% |

Compiler and O4 times are individual builds in ms. Module construction,
initialization and first call are medians of two observations in ms.
The last column times an empty driver call in µs per batch. These
setup samples are too few to establish a startup speed change.

| Target | Compile | O4 | Module | Init | First | Empty |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| WasmGC | 797.9 | 305.0 | 0.3648 | 0.2421 | 1.8180 | 0.7500 |
| Linear | 550.7 | 260.3 | 0.2798 | 0.0482 | 1.0533 | 0.8330 |

Separate instrumented copies counted 79 calls per header to
`js.object.try-read-string-prototype-data` on main and zero with this
change on both targets over 1,000 headers. Both still called valueSlice
16 times. The WasmGC module shrank from 73,030 to 71,813 bytes and
Linear from 98,824 to 96,337. Hono and Redux produced byte-identical
O4 modules against main on both targets.

The 42 new checks include an emitted helper check that fails on main,
a throwing getter, key evaluation order and replaced string and array
methods. Twelve more headers including duplicate names, whitespace and
malformed escapes matched the selected JS fields on both targets.
The existing string tests passed 153 of 155 checks. The two assertions
about comparison helpers in the direct call suite already failed on
main with correct JS answers.

The targeted standalone IR Test262 comparison covered 207 files in
strict equality and inequality, property accessors, charAt, charCodeAt,
indexOf and push. Both runs reported 206 passes including one negative
syntax test with no executed module. Both failed on
`Array/prototype/push/throws-with-string-receiver.js`. No verdict or
reported execution path changed.
