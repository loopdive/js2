---
id: 7800
title: "Complete a proved native single-element Array.push in Prepared standalone"
status: done
pr: 7850
created: 2026-12-05
updated: 2026-12-08
completed: 2026-12-08
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
goal: ir-full-coverage
related: [7352, 7694, 7799]
sprint: current
---

# Complete a proved native single-element Array.push in Prepared standalone

Acorn appends single elements to parser lists and stacks. The general builtin reads and converts length, sets an index through ordinary Set and writes length through the Array define path.

## Implementation plan

- Select the native operation in the Prepared Array builtin after the existing method identity check. Reuse the tail path's live Array and writable own length proof. Other arities and dynamic argument vectors use the existing algorithm.
- Prove that the current Array and Object prototypes have no descriptor at the next index. Reuse the ordinary data-descriptor writer, refresh the length entry after a table grow and write the new length in the checked representation.
- Retain the existing algorithm on a miss before mutation. Test the live inherited setter and read-only descriptors, table growth and the signed i31 boundary. Preserve the existing compiler boundaries and compatibility routes.

## Verification

- With unchanged Acorn 8.16.0 and resident input, the patched compiler took 53.92 and 54.57 ms versus 55.66 and 56.20 ms on its direct predecessor. The paired elapsed reductions were 3.16% and 3.15%. Native V8 took 3.28 and 3.31 ms.
- The same paired runs reduced Deno Core parse time by 4.40% and 1.60%. A separately counted Acorn run took the native branch on all 16,433 attempts, including 359 property table replacements.
- Raw and O4 matched 23 exact Acorn AST cases and Deno. O4 matched all 41,889 token labels and spans plus EOF. The three historical compatibility routes yielded 42 byte-identical artifact pairs. All 19 focused Array tests and the independent source review passed.

With the separate whitespace and comment scanner included, the local combined build ran self-parse in 51.31 and 52.15 ms versus 52.90 and 52.91 ms on the same compiler without this Array patch. V8 took 3.35 ms in both orders. The combined raw and optimized builds matched the exact Acorn and Deno ASTs, and optimized Wasm matched the complete Acorn token trace.
