---
id: 7984
title: "Carry live receiver layouts across Prepared operand and call boundaries"
status: in-progress
created: 2026-12-15
updated: 2026-12-15
priority: critical
horizon: l
feasibility: hard
task_type: performance
area: compiler
sprint: current
goal: performance
parent: 7682
related: [7683, 7791, 7981, 7983]
assignee: "ttraenkler/codex"
---

# Receiver paths across the scanner, grammar and object constructors

On 2026-12-15 main `e631b1700b22` plus the receiver-layout change at `998486363604` used 37.706 ms of warm thread CPU on the pinned Prepared Standalone self-parse, compared with 4.399 ms for native JS and 70.386 ms for historical direct Wasm in the same six rotations. Each layout applies only to the saved method receiver. Measured origins of 1,598,875 other literal reads include 422,984 reads from copies of a global catalogue, 349,661 from an options read and 185,335 from a token type read. These counts describe the ceiling for coverage. They do not predict elapsed time.

## Implementation Plan

1. In `src/backend/wasmgc/program/receiver-paths.ts`, collect stable sources of literal reads and their uses. Recover aliases and actual definition sites, including stored arguments, without treating a global name or a key profile as a proof of identity. Bound the analysis and fall back on ambiguous writes, control flow and calls. The real scanner bypasses the generic readToken body in the self-parse. Use the actual token region and recursive grammar call graph.
2. In `src/backend/wasmgc/program/receiver-layout.ts` and `src/backend/wasmgc/program/receiver-layout-bodies.ts`, specialize eligible ordinary record sources and resolve a live view once per stable operand. Reuse the same key-to-slot plan, mutation invalidation and original diagnostic continuation. Guard the evaluated object, never reload an assignable binding. No cached value, getter or method crosses an effect without a separate type or target proof.
3. In `tests/issue-7984-receiver-paths.test.ts`, verify the generic and specialized paths on unrelated names and inputs. Exercise recursion, mutable aliases, global replacement, getter reentry, shadowing, deletion and insertion, table growth and profiled reads. Verify a real hit, continued use after mutations and the JS environment boundary.
4. Use the full paired protocol with historical direct, V8 and duplicate controls. Check the actual machine code and inclusive CPU across call chains, memory, module size, 23 ASTs, the token stream, APIs, mutations and affected editions. Retain the change only if the evidence supports it. Session C owns common type and callee proofs as [agreed](https://github.com/loopdive/js2/pull/7526#issuecomment-7738602879).
