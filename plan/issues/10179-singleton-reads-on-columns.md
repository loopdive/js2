---
id: 10179
title: "Reads of built-in objects, places of keys and array reads on Wasm code in columns"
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
depends_on: [10169]
related: [9375, 9448, 9496, 9525, 9593, 9963, 10169]
assignee: "ttraenkler/claude-wasm-columns"
---

# #10179 — Reads of built-in objects, places of keys and array reads on code in columns

Twelfth part of issue 9963, which keeps Wasm code in columns of numbers up to the binary.

## Problem

Behind `outlineBuiltinArms` three steps still take instruction objects: `specializeArrayReads`, the places of keys in
wide records (`placeKeys`) and the reads of built-in objects in place (`planBuiltinSingletonReads`).

## Implementation Plan

- The program goes into columns right behind `outlineBuiltinArms`; the three steps read and write rows.
- What the program's own code reads was known by the identity of call objects. It becomes a mark on the call
  (`readsBuiltin`), set before other steps copy calls into native functions.
- `withChangedLists` (`packed-code.ts`) changes lists that functions can share, inner lists first; `literalKeyRows`,
  `rowCallMatcher` and `operandStart` by position replace the versions for objects where nothing on objects needs them.
- The walk of the built-in reads stays in the order of the code: it numbers the locals and counts up to the limit.
- Acceptance: same bytes in both backends, no slower. Quality: no search index in the three steps, one matcher for keys.

## Result (2026-12-27)

Same bytes for Acorn, the 805 programs and 28 builds for linear memory and with host services.

A review compared about 100,000 random modules, old against new. It found one fault: a list that a function uses twice was
only changed at its first use (repaired, with a test). Three differences stay. None occurs in the programs above, and
the code stays right in each:

- A copy of a marked call in an outlined arm keeps the mark, so the helper reads the object in place too.
- Two equal arms, one in the program's code and one in native code, are no longer one group for outlining if they hold
  such a call.
- Where a function uses a list twice, globals for places of keys and array readers can get other numbers.
