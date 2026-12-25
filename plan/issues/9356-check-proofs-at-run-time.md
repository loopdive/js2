---
id: 9356
title: "A test build that checks at run time what the compiler has proven"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
complexity: M
feasibility: medium
reasoning_effort: medium
task_type: test
area: ir
language_feature: compiler-internals
goal: ir-full-coverage
sprint: current
related: [8665, 8891, 9022]
---

# #9356 — a test build that checks at run time what the compiler has proven

## Problem

The IR path drops a check where it has proven the outcome: a number is an integer between 0 and 63, an index names an
element. #9022 breaks the compiler's guesses, which keep a run-time check. Nothing tests a proof. A wrong one shows only
where a test program happens to answer wrongly. On linear memory a read behind an array answers what lies there, and
often that is a zero, which is the right answer by luck.

## Implementation Plan

1. **One pass** (`src/ir/passes/check-proofs.ts`), in the place of `narrowIntegers` and with the same `ProgramRanges`. A
   number computed as an i32 always is one, whatever the proof said, so a checked program keeps its numbers as f64.
   Behind each instruction with a proven range it tests the range, for an f64 also that it is an integer and no negative
   zero. In front of an access that does not test its index it tests that the index names an element, and that it was an
   integer before it became an i32. A wrong proof ends in a trap. `narrowIntegers` and the new pass share the walk over a
   program (`mapWithRanges`) and what emits new numbers (`new-values.ts`).
2. **One switch**, `JS2WASM_IR_CHECK_PROOFS=1`, read where the other controls of the middle end are read. No public
   option. Without it the pass does not run and the output does not change.
3. No new IR operation and no backend change: the checks are ordinary comparisons and an `if`, on both backends.

Not tested: the narrowed code itself, which the ordinary build runs; an index the front end computes as an i32 from the
start; async functions, which `narrowIntegers` leaves alone, too; proofs of other kinds (effects, escapes, types of
values, unrolled loops). The traps are opaque to the passes behind this one, which therefore do less in a checked program.

### Acceptance

- A program whose proofs hold answers what the JS engine does.
- A planted wrong proof ends the program, on both backends.
- Quality: one module of one concern, no copy of a proof or of its rules, nothing in the backends.

## Result

- `tests/issue-9356-check-proofs.test.ts` makes the compiler believe twelve wrong things: a range too low or too high, of
  an f64 and an i32, a range of a fraction and of a negative zero, and an index behind, in front of and between the
  elements. Each ends in a trap, on both backends.
- No proof was found wrong by 312 random programs and 67 existing test files run with the checks on. The tests that fail
  there expect the fast form of the code, or fail without the checks as well.
- One finding: `pop` shortened the array first and then read the element behind its new length. The answer was right,
  because the element was still there, but `IrVecAccess` promises an index below the length. `pop` now reads first.
