---
id: 8382
title: "IR: compute a proven element index in i32 and drop the checks its range makes redundant"
status: in-progress
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: performance
parent: 8366
depends_on: [8369]
related: [7683, 3741, 3758, 7106]
assignee: "ttraenkler/claude-ir-dependence"
---

# #8382 — integer element indices without redundant checks

## Problem

With #8369 the arrays of `mixed/matrix-multiply` are vectors, but the inner loop still computes each index
`i * N + k` in f64, truncates it, tests that it was integral, and tests it against the length, twice per iteration.
The compiler already knows the answer: `staticIntegerRange` gives [0, 2499], and `leastLengthBefore` (#8369) gives a
length of at least 2500. A JIT has to test at run time what is proven here before the program runs.

Thread CPU per call against the same function in V8 (Node 24.24.0, 2026-12-22, shared machine, so only the ratios are
used), on the branch of #8369: `mixed/matrix-multiply` 1.64×, `mixed/sieve` 1.97×.

## Implementation Plan

1. `src/ir/analysis/static-numeric-range.ts`: `int32ExactRange(expression)`, next to the range proof it rests
   on. i32 `+`, `-`, `*` compute the JS value when the value is an int32, no step leaves the safe integers (the range
   proof already answers `undefined` then) and every operand is an int32. The steps between may wrap.
   `staticRangeContextOf` replaces the copy of the same choice at the remainder operator.
2. `lowerElementIndex` in `src/ir/from-ast.ts` asks it first and lowers the key with the existing `emitI32PureExpr`.
   No new emitter. `isI32PureExprIR` is not reused: it proves "equal modulo 2^32", which an index must not rest on.
3. `SourceNumberVectors.hasElement` (`src/ir/dynamic/source-number-vectors.ts`) exposes the existing
   `isBelowLength(access, 1)`. The Prepared resolver passes it on as `elementExists`, and the access takes the
   unchecked path the counted-loop proof (`isProvenInBoundsIr`) already has.
4. `src/ir/passes/narrow-counters.ts`: a proven counter becomes an i32 slot whose reads are widened to f64. A user that
   truncates the widened value takes the i32 read itself. `renameInstrOperands` exists.

### Acceptance criteria

- The inner loop of `mixed/matrix-multiply` has no conversion between i32 and f64 and no bounds test.
- An index whose range is unknown, fractional, negative or past the proven length keeps its checks and its value.
- `mixed/matrix-multiply` is at most 1.2× V8.
- Quality: no second emitter, no second range proof, no new pass.

### Known limits

- `mixed/sieve` keeps `i` and `j` in f64: `j = j + i` has no constant step and `i * i < N` is no plain bound, so
  `countersOf` does not prove them.
- `push` still goes through the grow-store helper.
