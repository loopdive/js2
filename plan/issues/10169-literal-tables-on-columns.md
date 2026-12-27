---
id: 10169
title: "Tables of object literals and keys of live properties on Wasm code in columns"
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
depends_on: [10138]
related: [9375, 9732, 9963, 10005, 10138]
assignee: "ttraenkler/claude-wasm-columns"
---

# #10169 — Tables of object literals and keys of live properties on code in columns

Eleventh part of issue 9963, which keeps Wasm code in columns of numbers up to the binary.

## Problem

The program goes into columns behind the fused property reads. The two last steps in there still take instruction
objects: `populateLiteralTables` and, with a profile, `liveDataKeys`.

## Implementation Plan

- `fusePropertyReads` answers a module in columns. Its caller says how a module gets there (`pack`), with the reads of
  built-in objects before and the literal tables behind that.
- `liveDataKeys` first plans what becomes of each list and changes the code only once it is sure that it may.
- `populateLiteralTables` copies the lists of a function that change, since the new locals differ from function to function.
- The search for definitions (`fresh-literal-definitions.ts`) walks rows. What it shares with steps on objects stays
  one function: `stackEffect`, and `leaves`, which `escaped` asks as well.
- Acceptance: same bytes in both backends, no slower. Quality: no search index in the two steps.

## Result (2026-12-27)

Same bytes for Acorn, the 805 programs and 28 builds for linear memory and with host services. 104,000 random modules
give the same as with the old steps. A shared list is visited once, inner lists first, so deep nesting costs no stack here.

`tests/issue-7996-prepared-helper-layouts.test.ts` failed on main (since before 2026-12-26: it
encoded object operations, and types that only later steps make fit). It runs again. One of its counts was out of date:
a first scan now looks up two own cells by their key, and it still holds that a second scan looks up none.
