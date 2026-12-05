---
id: 7800
title: "Complete a proved native single-element Array.push in Prepared standalone"
status: in-review
created: 2026-12-05
updated: 2026-12-05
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
