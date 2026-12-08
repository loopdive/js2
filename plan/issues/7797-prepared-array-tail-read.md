---
id: 7797
title: "Read a proved Array tail directly in Prepared standalone"
status: done
created: 2026-12-05
updated: 2026-12-08
completed: 2026-12-08
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
goal: ir-full-coverage
related: [7352, 7754, 7796]
sprint: current
---

# Read a proved Array tail directly in Prepared standalone

Acorn reads the last element of its context and scope stacks through a repeated receiver property and a computed index. Each lookup must still respect accessors, array holes and the prototype chain.

## Implementation plan

- Recognize the repeated receiver and ambient-free index expression in the Prepared dynamic lane. Keep shape selection and symbolic lowering outside the AST driver.
- Confirm the receiver's current own data property, an Array brand, the live length and an own data element at `length - 1`. Reuse the realm's index formatter, object lookup and descriptor check.
- Keep the ordinary source continuation for getters, holes, inherited properties, unchecked lengths and a null result. Exercise it with mutations and borrowed data. Pass the existing compiler boundaries and size limits.

## Verification

- Against the final identifier build, two dedicated 60-block orders reduced paired Acorn 8.16.0 warm self-parse CPU time by 2.01% and 1.30%. The elapsed medians were 58.84 to 57.87 ms and 58.93 to 58.41 ms, with 3.41 and 3.39 ms on V8. The reverse-order elapsed interval included zero.
- Deno core parse took 3.29% and 2.87% less elapsed time in the two 80-block orders. An instrumented Acorn self-parse completed 45,282 of 45,282 attempts natively, at a maximum successful length of 11.
- Raw and O4 matched the 23 Acorn AST cases and Deno. O4 matched all 41,889 Acorn token labels and spans plus EOF. All 42 compatibility pairs across the three existing routes are byte-identical.
- A separate fixed-cache Wasm diagnostic passed the AST comparisons but did not make Acorn self-parse reliably faster.
