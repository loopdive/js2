---
id: 9223
title: "Prepared IR path: a chain of conditionals doubles the compile time with every link"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: performance
area: ir
goal: performance
sprint: current
related: [1058, 5092, 8538, 9174]
assignee: "ttraenkler/typescript-compile"
loc-budget-allow:
  # 2026-12-25 (#9223) The answers of one question, beside the claim they belong to; it needs from-ast's own context.
  - src/ir/from-ast.ts
---
# #9223 — a chain of conditionals doubles the compile time with every link

## Problem

`x === 1 ? "a" : x === 2 ? "b" : … : undefined` in a function of the Prepared path. TypeScript 5.9.3 has one with 17
links in `src/compiler/debug.ts` (lowered in 132 of 152 seconds for the first 2,500 lines of its compiler).

Whether a conditional lowers to the dynamic value depends on `mixedPrimitiveConditionalClaim` (#5092). The claim asks
`mayYieldCarrier` of both arms. That walk goes down the arms, and then asks for the claim of each conditional in them,
whose walk goes down the same arms again.

## Implementation Plan

- `src/ir/from-ast.ts`: one question keeps the claims it has answered in a map, which `dynamicLeaves` hands on. The map
  lives for one question only, because the answer depends on the bindings lowered so far.
- `requireMixedPrimitiveConditionalProof` asked for the claim twice where there is none: once is enough.

Acceptance: a chain of 40 links compiles, and gives Node's answers. Emitted modules stay byte-identical. Code quality:
one definition of the claim stays, and the answers are held beside it, without state in the lowering context.

## Result

The compiler of TypeScript 5.9.3 up to and including its scanner (12,400 lines, WasmGC, Node 22, 4-core cloud machine,
main `41d010ca3`): 498 to 144 seconds, the same bytes. Up to and including `debug.ts` (2,500 lines): 167 to 24 seconds.
