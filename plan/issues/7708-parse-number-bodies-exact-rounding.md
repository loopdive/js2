---
id: 7708
title: "Native parseInt / parseFloat bodies round inexactly (19+ digit integers, the smallest subnormals)"
status: ready
sprint: current
created: 2026-12-03
updated: 2026-12-03
priority: medium
horizon: m
feasibility: medium
reasoning_effort: high
task_type: implementation
area: runtime, compiler
goal: ir-full-coverage
depends_on: [7697]
related: [7697, 7350, 2654]
---

# #7708 — Native `parseInt` / `parseFloat` bodies round inexactly

Found by the adversarial review of #7697 (2026-12-02, probes against node on the strict Prepared entry). The bodies
are shared (`src/runtime/wasmgc/values/parse-number-bodies.ts`, `string-number-bodies.ts`,
`decimal-scale-bodies.ts`), so the ordinary standalone pipeline has the same answers.

## Problem (measured 2026-12-02, #7697 head `217adbc5`)

- `parseInt` accumulates `value = value * radix + digit` in f64, rounding at every step:
  `parseInt("9223372036854775807")` is not 9223372036854775808, `parseInt("999999999999999999999")` is not 1e21,
  `parseInt("123456789012345678901234567890")` is not 1.2345678901234568e29. Agreeing: `"9007199254740993"`,
  `"18446744073709551616"`, a 68-digit radix-2 string, a 20-digit radix-16 string. §19.2.5 allows an approximation
  only after the 20th significant digit and only in radix 10; the 19-digit cases are errors.
- `parseFloat("2.5e-324")` and `"2.6e-324"` are 0 where node gives 5e-324 (`"5e-324"`, `"2.4e-324"`, `"1e-400"`,
  `"1e400"` and 17+ digit mantissas agree).

## Implementation Plan

To be written before code (measure first): the correct algorithm for each body (exact accumulation while it fits in
i64, then one correctly rounded scale; for decimal → double an exact method such as Eisel-Lemire with a big-digit
fallback), the size impact on a module that holds the bodies, and the byte effect on the ordinary pipeline (every
program that calls `parseInt`, `parseFloat` or converts a string to a number changes).

## Acceptance

- The cases above agree with node on the Prepared path and on the ordinary standalone pipeline.
- No regression in the existing number-parsing tests; size impact measured and stated.
