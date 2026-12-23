---
id: 8196
title: "Index operand types once per IR verification"
status: done
completed: 2026-12-20
created: 2026-12-20
updated: 2026-12-20
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
sprint: current
goal: ir-full-coverage
related: [1844, 1924]
assignee: "ttraenkler/codex"
---

# Operand lookup in structural verification

Profiling the original Int8Array constructor prototype test with its full
harness attributed about 773 ms to repeated deep instruction walks from
operandIrType. These checks occur during both preparation and validation.

## Implementation Plan

- In src/ir/runtime/verify.ts build structural operand types in the existing
  definition walk. Keep the first typed definition in depth-first order,
  parameter precedence and the current block argument fallback.
- Pass that index to structural and return checks for one verification only.
  Retain the distinct branch checking map and every dominance check.
- Check nested returns, malformed duplicate definitions, repeated verification
  after edits and block arguments. Compare original-harness output and compiler
  cost for ES2015 TypedArray, with ES5 controls.

## Verification

On 27f35009acf0 the three unchanged TypedArray inputs (Int8Array/proto,
reduce/name and of/prop-desc) compiled in a combined 44.99 and 40.73 s
on the base, versus 37.58 and 36.98 s with the index in reverse-order
pairs. Local load varied. Summed process CPU was 56.08 and 52.85 s on the
base versus 49.73 and 48.41 s indexed. These are compiler measurements,
not parser throughput. All five binaries (including ES5 cos and tan
controls) matched by SHA-256 across all four runs.

Typecheck and 93 verifier tests passed. The two #6920 allocation
preservation suites had the same 15 failing cases on the base and candidate.
With the original harness, 1 GiB worker heap and 30 s limit, 22/23
controls passed. TypedArray/of/prop-desc still reaches the unmodelled
TypedArray runtime path, also reproduced on the base.
