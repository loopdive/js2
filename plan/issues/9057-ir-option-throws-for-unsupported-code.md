---
id: 9057
title: "The IR option throws a clear Error for code it cannot compile, at its place in the user's source"
status: done
completed: 2026-12-24
assignee: ttraenkler/claude-clear-errors
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: implementation
area: compiler
language_feature: errors
goal: ir-full-coverage
sprint: current
parent: 8980
related: [9021]
---

# #9057 — the IR option throws for unsupported code

## Problem

`compile(source, { ir: true })` (#8980) stops the program with a trap where the IR path cannot compile a function. The
Prepared entry can throw a catchable `Error` with the reason and its place instead (#9021), but nobody can ask for it.

## Implementation Plan

1. `src/ir-option/compile.ts` asks for `unsupportedCode: "throw"`. The warnings come from
   `requiredPreparedUnsupportedCode`, which has the places, so the search for a declaration by name goes.
2. The path compiles the JavaScript form of a TypeScript file. `compileMulti` of the entry takes `located`, which maps a
   place back to the user's source, for the thrown message as well as for the list. It is a parameter because the
   entry's options are data only. `JavaScriptProgram.locate` takes any row with a place.
3. Only refused code is a warning. An operation that throws for some values has a row in nearly every program (printing a
   value of unknown kind, for example), so a warning would say nothing.

Acceptance: both targets throw the same message with the TypeScript line and column; a caught one is an ordinary `Error`;
the default path is unchanged; no second way to map a place.

## Result

Measured 2026-12-24. Module size with the option `ir: true`, before and after:

| Program | Before | After | With `optimize: 3` |
|---|---:|---:|---:|
| a number loop | 26,178 | 28,671 | 13,134 → 15,646 |
| `map` and `join` over strings | 158,308 | 167,078 | 122,892 → 130,893 |
| a small class | 50,603 | 54,041 | 38,541 → 40,850 |

An independent review found that the gaps that still trap had lost their message and that the generated bridge file
appeared in one; both are fixed. The warning no longer has a `code`: the report has a reason, not a code.

## Left out

- An `Error`, also the program's own, that leaves an exported function of numbers only reaches JavaScript as a
  `WebAssembly.Exception`: those exports are callable without the bridge, so nothing there reads the error. Before, the
  refused code was a `RuntimeError` without a reason. The same holds for the top level of a module, and for a getter that
  throws while a result is copied out.
- The column is that of the rewritten line where `export default` gets a name or `define` replaces one.

## Tests

`tests/issue-8980-ir-option.test.ts`: the rows marked #9057.
