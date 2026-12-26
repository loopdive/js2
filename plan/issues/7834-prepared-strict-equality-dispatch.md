---
id: 7834
title: "Dispatch Prepared strict equality by operand family"
status: done
completed: 2026-12-25
created: 2026-12-06
updated: 2026-12-25
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
goal: ir-full-coverage
related: [7354]
sprint: current
---

# Dispatch Prepared strict equality by operand family

The Prepared Standalone strict-equality provider walks paired type tests before comparing the operands. A native string, number, Boolean or BigInt on the left already determines which family can compare equal. The provider can test the right operand just once for that family. Native strings with identical references can return before flattening and comparing code units.

## Implementation plan

- Select the family dispatch through the existing strict number rule in the shared WasmGC equality builder. Leave operand evaluation at the call site and reuse the numeric, Boolean, BigInt, string and reference comparisons.
- Preserve strict NaN and signed-zero behavior, exact BigInt payloads and UTF-16 values, including distinct equal strings. Keep historical SameValue output and replay receipts intact.
- Check the Prepared runtime, exact Acorn and Deno trees, and the warmed same-input benchmark. Accept only if the byte-compatible SameValue paths and focused semantic checks pass.

## Verification

- The isolated Wasm diagnostic agreed with the original strict helper on 552,174 Acorn comparisons and 96,553 Deno comparisons. It matched V8 on 1,225 synthetic pairs. Both complete AST checks passed.
- In the two matched orders, the diagnostic reduced Acorn self-parse elapsed time by 0.91% and 1.36%. Deno reductions were 3.62% and 2.94%.
- The source build emitted required Prepared Standalone Wasm with zero imports and zero abort bodies. Against the matched raw control, exactly one of 1,388 function bodies changed: the Prepared strict-equality provider. Every other body and non-code section matched byte for byte.
- Twenty-two focused tests passed, including strict and SameValue NaN payloads, signed zero, historical replay and corruption rejection, wide BigInt, dynamic comparison and invocation context. TypeScript, formatting and diff checks passed.
- After review, the reference comparison arms emit independent instructions. A fresh required Prepared build matched the measured raw candidate byte for byte.
- The optimized source build matched all 23 reference ASTs and the Deno AST. Both full token traces matched, covering 41,890 Acorn and 5,174 Deno tokens.
- The four in-process Acorn comparisons changed elapsed time by +0.43%, −2.82%, −1.23% and −2.75%, each relative to its faster matched control.
- The independent-process comparisons measured 2.03% lower Acorn elapsed time across the four blocks. All four were faster, with reductions from 1.37% to 2.61%. Deno elapsed time fell 3.90%, with reductions from 3.42% to 4.85%.
- On the current main base, all 161 tests in the four focused suites passed. An independent review approved the operand and reference semantics, the immutable history fixture, and the negative replay tests.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with `f9fab4bf8e` (2026-12-06).
