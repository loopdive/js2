---
id: 10854
title: Reuse the proven Boolean payload across direct returns
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: medium
task_type: feature
area: compiler
goal: npm-library-support
related: [8036, 8080, 10101, 10844]
assignee: ttraenkler/codex
layer-budget-allow-output:
  count: 28
  reason: "2027-01-01: The existing return proof has no conversion consumer. The unique immutable physical layout check (including subtypes), registered helper identity and guarded projection are one safety boundary. Sharing the signature check and existing transfer walk avoids a new solver or backend copies. No old consumer can be removed for unproven operands."
---

## Problem

A closure that increments a counter and returns a comparison still
calls the general truth helper immediately after the closure returns.
Reproduced on main ff657ff22f3 on 2027-01-01. The comparison result
crosses the function boundary as a JavaScript value. A profile alone
cannot justify reading that value as a Boolean.

## Implementation Plan

Use the existing normal-return and local proofs of the packed reference
analysis shared by Linear and WasmGC. Identify the private conversion
by its registered handle and the immutable Boolean layout by its issuer.
Enable the existing emission walk for direct conversions. If all normal
paths prove the actual operand is a non-null Boolean, emit a cast and
read field zero in place of that conversion. Keep the producer, cleanup,
exceptions and all observable effects. Preserve unproven calls.

Quality criterion. Reuse the existing call graph, type index, fact joins
and operand tracking. Avoid a new graph walk, a parallel type solver,
and separate copies per backend. Keep the existing emission fast path
for functions with no relevant operation.

Compare standalone code on both layouts and exercise actual native
output. Test mixed and exceptional exits, nulls, shared code and
foreign helpers. Report helper counts separately from whole-program
performance.

## Verification

- `tests/issue-10854.test.ts` executes the same effectful program on
  linear memory and WasmGC. Six general conversions become three. The
  remaining mixed results include an object and null. A throwing call
  preserves the original thrown object and does not reach the consumer.
- Structural tests exercise a forwarded tail result, stable handles,
  nullable returns, unrelated helpers, a mismatched signature, shared
  lists, and missing, mutable, extensible or duplicate Boolean layouts.
- Four standalone programs passed on both backends and on native arm64
  with LLVM 22. In the three-site branch case, code in the native caller
  fell from 361 to 341 instructions. Text fell from 75,860 to 75,780
  bytes and the executable stayed at 141,360 bytes. The other three
  text sizes were unchanged. WasmGC grew by 5 to 15 bytes for direct
  casts and field reads. These checks do not measure checker speed.
