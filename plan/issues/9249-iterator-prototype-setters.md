---
id: 9249
title: "Prepared path: the setters of Iterator.prototype, and freezing a built-in prototype"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
es_edition: ES2025
goal: ir-full-coverage
sprint: current
related: [7739, 8121, 8397, 8547, 8686, 9228, 9311]
---

# #9249 — The setters of Iterator.prototype

## Problem

`Iterator/prototype/{constructor,Symbol.toStringTag}/weird-setter.js` (ES2025) stop twice:

- The setters of %Iterator.prototype%'s two accessors had no algorithm (`SetterThatIgnoresPrototypeProperties`).
- `Object.freeze` of a built-in prototype aborted where the realm holds only a part of its keys.

## Implementation Plan

- Setters: `PROGRAM_ACCESSOR_HALVES` (now `src/runtime/contracts/program-accessors.ts`) lists them, so the realm calls the
  program's dispatcher, as for `stack`. The algorithm is `dynamic-iterator-setters.ts` over the existing
  `prototypeIgnoringSetter`, whose key may now be a symbol. A program without dispatchers traps at such a call, one rule
  for every accessor of the list.
- Freezing: SetIntegrityLevel needs only the stored keys, since every access of a key that the realm leaves out has a named
  stop. Its row of `PARTIAL_RECEIVER_ROWS` lists only the rows whose keys carry no attributes (`rowsWithoutAttributes`).
  A frozen object's left-out keys are read-only, so `js.object.unheld` counts all of them for an inherited write past an
  object that is not extensible (it cannot tell a frozen one from the others). TestIntegrityLevel still refuses every
  partial row, since a missing key can change its answer.

## Acceptance criteria

- Both files pass.
- One form of the setter algorithm; no program without `Iterator` or an integrity call changes.


## Result

- Both files pass on main `552b9ba5a` plus this change.
- 179 control files of `Iterator`, `Array.prototype`, `Error` and the integrity functions: same verdicts as main, all pass.
- 805 programs of `scripts/prepared-byte-identity.mts`: the same bytes as main.
- Four rows of #7580, #7739 and #8121 that expected an abort now compare with Node.
