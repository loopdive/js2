---
id: 7803
title: "Lower dense Prepared Number switches through one exact table key"
status: in-review
created: 2026-12-05
updated: 2026-12-05
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
goal: ir-full-coverage
related: [7354, 7802]
sprint: current
---

# Lower dense Prepared Number switches through one exact table key

The Prepared carrier switch evaluates the discriminant once and resolves the matching case with a chain of strict comparisons. Acorn's character dispatcher has 38 numeric case selectors spanning codes 33 through 126. Its existing lowering checks and extracts the same Number in each comparison.

## Implementation plan

- Derive the case tests once. Reuse the existing case-ladder IR and share its signed dense range check with selection.
- Check the carrier's Number type once and extract an exact i32 key. Route every other value to a sentinel outside the selected range. Preserve the existing case bodies, first duplicate, default and fallthrough.
- Keep the existing lazy comparisons for effectful and mixed case tests. Keep already typed dispatch and the historical compilation paths.
- Verify signed limits, holes, non-Numbers, an effectful selector that must be skipped on an earlier match, and table admission at spans of 128 and 129. Inspect the emitted Wasm and compare the full original Acorn input and Deno.

## Verification

- Against the Acorn integration based on #7860, separate compiler builds changed paired warm elapsed by −2.83% and +0.83% in the two orders. The O4 module was 2,123 bytes smaller. The changes on Deno were −2.46% and +0.15%.
- In the same Wasm instance, switching the 38 case comparisons to the table key reduced Acorn self-parse by 1.11% and 0.94% and Deno by 0.64% and 0.35%. Each order used 120 paired blocks. Both diagnostic modes matched the reference ASTs.
- On the compiler composition with the trivia scanner and token copies, Acorn self-parse fell from 52.03 to 50.95 ms and from 51.69 to 51.03 ms. The paired reductions were 1.99% and 1.33%. Both intervals exclude zero. V8 took 3.31 and 3.24 ms.
- The counted Acorn build entered the character-code table 25,705 times and the escape table 1,107 times. Deno reached the tables 3,116 and 4 times. Raw and O4 matched 23 exact AST cases and Deno. The optimized compiler composition matched the full 41,889-token trace and EOF.
- The identical source changes apply directly to main. All 51 historical compilation artifacts, including dense, sparse and mixed switches, matched their exact controls on both main and the Acorn integration. All 14 focused tests passed. The independent review found no blocking correctness issue and its targeted coverage gaps were addressed.
