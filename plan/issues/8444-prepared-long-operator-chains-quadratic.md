---
id: 8444
title: "Prepared IR path: long operator chains compile in quadratic time and stop in an invariant error"
status: ready
created: 2026-12-22
updated: 2026-12-22
priority: low
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: bug
area: ir
goal: ir-full-coverage
sprint: Backlog
related: [7526, 8377, 8378]
---

# #8444 — long operator chains on the Prepared path

## Problem (measured)

One function that returns `a + a + … + a` (or `|`, `*`), compiled with `wholeProgram: prepared-program-required`,
target standalone. CPU seconds of one `compile` call, 2026-12-22, branch of #8378 on a loaded machine; the shapes
marked = were also run at its base 94521f010d with the same times to within 3 %.

| chain | 200 terms | 400 terms | 800 terms |
| --- | --- | --- | --- |
| `a + a`, untyped, no BigInt = | 1.97 | 4.72 | 16.9 |
| `a \| a`, untyped, a BigInt in the program | 1.76 | 3.90 | 10.8 |
| `a * a`, untyped, a BigInt in the program | 1.31 | 2.83 | 9.42 |
| `(a << kn) \| …`, typed BigInt = | 1.01 | 1.96 | 8.70 |

So the growth is not specific to BigInt. Two more symptoms at the same lengths, at the base too:

- `a | a | …` over Numbers and `a + a + …` over a typed BigInt stop at 400 terms with
  `PreparedIrProgramInvariantError: program emission: wasmgc:st…`.
- `a + a + …` over untyped operands with a BigInt in the program overflows the call stack at 800 terms.

A CPU profile at 500 terms (inclusive time) names no single function: `prepareIrProgramPresentation`,
`planPhysicalSetup` / `nativeStringSetup`, `forEachNestedBuffer` and the provenance walk
(`source-dynamic-provenance.ts`) all appear. The profile does not establish which of them is the quadratic one.

## Acceptance criteria

- The four chains above grow about linearly from 200 to 800 terms, or the remaining cost is named.
- 400 terms compile for every shape, or stop by name instead of in an invariant error.
