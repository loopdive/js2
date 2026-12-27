---
id: 10196
title: "Inlining of guarded and trained methods on Wasm code in columns"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: refactor
area: codegen
goal: performance
parent: 9375
depends_on: [10179]
related: [9375, 9448, 9963, 10173, 10179]
assignee: "ttraenkler/claude-wasm-columns"
---

# #10196 — Inlining of guarded and trained methods on code in columns

Thirteenth part of issue 9963, which keeps Wasm code in columns of numbers up to the binary.

## Problem

Between `lowerReads` and `outlineBuiltinArms` three steps copy code of methods to where they are called:
`forwardI32SwitchCalls`, `inlineGuardedMethods` and `inlineProfiledMethods`, with the outlining of guarded misses that the
last one asks for. They take instruction objects and know a call by its object.

## Implementation Plan

- The program goes into columns right behind `lowerReads`. The steps know a call by its row.
- Only the outlining of guarded misses gives rows of a method new numbers. It tells which row each one was (`origins`).
- A body that is copied is read from its own rows: `isFoldable` answers whether it can be a block elsewhere, and
  `foldedBody` writes the copy with its returns, locals and inner calls changed in one walk, instead of three copies.
- `profiled-method-inlining.ts` (749 lines) is split: `private-helpers.ts` finds the private functions that a copy
  brings along, `foldable-code.ts` copies bodies, `outline-inlined-guard-miss.ts` has the outlining.
- `packed-code.ts` gets `withReplacedRows`, `withLocals`, `openingBlock` and entries with another first operand.
- Acceptance: same bytes, no slower. Quality: one way to copy a body, no unused object versions.

## Result (2026-12-27)

Same bytes for Acorn, the 805 programs and 28 builds for linear memory and with host services.

139,000 random modules, half of them through `inlineGuardedMethods` first, give the same result in the old and the new
steps. One difference stays: where the list of an `else` is also nested in the `then` of the same instruction, the new
locals get other numbers. The code stays right, and none of the programs above has it.
