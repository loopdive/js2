---
id: 10101
title: "Facts about references read and write Wasm code in columns"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: m
feasibility: hard
reasoning_effort: medium
task_type: refactor
area: codegen
goal: performance
parent: 9375
depends_on: [10061]
related: [7682, 9288, 9375, 9807, 9935, 9963, 10043, 10061]
assignee: "ttraenkler/claude-wasm-columns"
---

# #10101 — Facts about references read and write Wasm code in columns

Eighth part of issue 9963, which keeps Wasm code in columns of numbers up to the binary.

## Problem

`carryLocalReferenceFacts` proves what each function knows about references and drops the tests that this answers. It is
the longest of the last steps on Wasm code that still takes instruction objects, and it copies each list that it changes.
Its file has 1,362 lines, about 170 of them for `specializeContexts`, which no caller but tests sets. The measurements in
`plan/design/7682-prepared-optimization-roadmap.md` (MJ–MQ) found no gain in it.

## Implementation Plan

- The program goes into columns before this step instead of after it. The walk reads operation numbers and words, and
  writes a changed list with `PackedCode.rewrite`, which takes rows that there are and new instructions.
- `PackedCode` answers for each row, however it is held: `name`, `word`, `isMarked`, `nestedIn`.
- A list that several functions have is copied first: what holds in one does not hold in another.
- `specializeContexts` goes, with its three tests. The last commit with it is 5345451a0.
- One concern per file: `reference-proofs.ts` (what is known, and how two ways meet), `reference-types.ts` (what types
  say), `reference-calls.ts` (who calls whom), `reference-analysis.ts` (the module), `function-references.ts` (one
  function), `reference-operands.ts` (the top of the stack), `reference-transfer.ts` (rows that compute),
  `reference-walk.ts` (branches and tests), `local-reference-facts.ts` (the order of it all).
- The truthiness profile still takes objects. The program is unpacked for it only where one is set.
- Acceptance: same bytes in both backends, no slower. Quality: no file of the step above 400 lines, one walk that
  collects what three searches found before.

## Result (2026-12-27)

Acorn, Node 24, two pairs of builds in turn on a busy machine: this step together with writing the columns takes
2,028 and 1,956 ms instead of 2,448 and 2,349 ms.

All functions are analysed before the first one changes, and then each function changes only its own lists. So the second
half can run on several threads once columns can be written by more than one.

After a store through a value that is known to be an object, the step no longer writes that down again. One rare program
gets shorter by it: where the other way of an `if` casts the same value, the join now keeps the declared type. No program
of the byte comparison has this, and a test covers it.

`withOwnLists` (`packed-code.ts`) copies a list that an earlier function has too. `shareLocals` uses it instead of its own
count of owners.
