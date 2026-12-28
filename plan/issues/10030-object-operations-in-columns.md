---
id: 10030
title: "Columns of code hold object operations, and locals are shared on them"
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
depends_on: [10019]
related: [9375, 9963, 9986, 10007, 10019]
assignee: "ttraenkler/claude-wasm-columns"
---

# #10030 — Columns of code hold object operations, and locals are shared on them

Fifth part of issue 9963, which keeps Wasm code in columns of numbers up to the binary.

## Problem

`PackedCode` ([10007](10007-code-in-columns-for-the-encoder.md)) only names GC instructions, so it starts behind the last
step that both backends share. `shareLocals` is that step, and it copies every body with a changed local as objects.

## Implementation Plan

- A row can name an object operation (`record.get`), which says nothing about how a backend stores it. So the same rows
  serve WasmGC, linear memory and any other backend. `src/wasm/model/neutral-operands.ts` lists the operands of these
  operations and what the program knows about an instruction (`inBounds`, `properTail`). The type checker refuses an
  additional field of a neutral instruction that the table forgets.
- `PackedCode.toGcForm` renames the operations in place; only the few whose operands decide are written again.
- `shareLocals` reads rows and changes the numbers of locals in place. Only a function that has a list in common with
  another one gets a copy.
- `toGcModule` writes out scans and rare arms as objects, for the few functions that have one: 8 of Acorn's 2,579.
- Acceptance: same bytes in both backends. Quality: the version of `shareLocals` for objects goes away.

## Result (2026-12-27)

Acorn, Node 24, two pairs of builds in turn, in ms:

| Part | Before | After |
| --- | --- | --- |
| WasmGC: sharing locals, writing the columns, GC form | 224, 236 | 195, 204 |
| Linear memory: sharing locals, to columns and back | 95 | 211 |

The build for linear memory (24.5 s) is 0.1 s slower until its next step reads columns, too: `lowerToLinearMemory` still
takes objects. The steps before this one come next and pay that back in both backends.

Same bytes: Acorn, the 805 programs of `scripts/prepared-byte-identity.mts`, and 28 builds for linear memory and with
host services, with and without a source map.
