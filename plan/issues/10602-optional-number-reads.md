---
id: 10602
title: Return small integers and doubles directly from optional number reads
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
reasoning_effort: high
feasibility: high
task_type: performance
goal: performance
area: compiler
---

## Implementation Plan

A native trace of a helper reading alternating arrays and typed arrays
on the numeric index branch showed one test for undefined and one
general conversion per access. A sealed numeric return can also carry
undefined. A small integer can be read directly, without either call.

- In src/backend/wasmgc/program/small-integers.ts share the existing
  optional read recognition and the emission of a guarded small integer
  use. Keep the existing integer operations ahead of an f64 result.
- Preserve the exact old code for every other value. Only rewrite a
  recognised conversion of the same local. Test undefined, holes,
  signed zero, NaN, fractions, and values beyond the small integer range
  on WasmGC and Linear. Check the emitted operations as well.
- Compare matching native drivers on main and the numeric index branch,
  with and without this pass. Measure warm loops separately from startup
  and check output against Node and compiled Bun. Keep changes only if
  the candidate benefits actual numeric reads.

The first integer-only experiment slowed down fractional reads by
2–4 percent. Extend the return to boxed doubles, sharing the carrier
emitter in number-bodies.ts with numericProjection and preserving the
original quieting addition on doubles. Check for any conflict with
the primitive guard and keep every non-number on the old path.

## Verification

A direct return now reads either number representation before the
primitive test. Other values take the original conversion. The double
path compares the raw bits with the undefined marker before quieting
NaNs. Removing that check broke both crafted marker cases. The new
tests also check a neighboring NaN and negative zero. Both direct returns
are absent in the original Wasm function. All 38 scoped tests passed
with allocation verification.

For each additional 1,000 reads alternating between Array and Uint8Array,
the instrumented native module avoided 1,000 undefined checks and
1,000 general unbox calls. The same holds with the numeric index change
on 8ae1e4f55c. In six preliminary rotating runs against 3700aada43, the
two-million-read loop took 7.41 instead of 9.15 ms for mixed integers
and 9.76 instead of 11.08 ms with Float64Array. Node 24.24.0 and compiled
Bun 1.5.0 remained faster. The two fast-deep-equal controls have identical
machine instructions before and after the return change.
