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
depends_on: [9155]
related: [7739, 8121, 8397, 8547, 8686, 9155, 9228]
---

# #9249 — The setters of Iterator.prototype

## Problem

`Iterator/prototype/{constructor,Symbol.toStringTag}/weird-setter.js` (ES2025) stop twice:

- The setters of %Iterator.prototype%'s two accessors had no algorithm (`SetterThatIgnoresPrototypeProperties`).
- `Object.freeze` of a built-in prototype aborted where the realm holds only a part of its keys.

## Implementation Plan

- Setters: `PROGRAM_ACCESSOR_HALVES` lists them, so the realm calls the program's dispatcher, as for `stack` and
  `__proto__` (#9155). The algorithm is `iteratorSetter` (`dynamic-iterator-constructor.ts`) over the existing
  `prototypeIgnoringSetter`, whose key may now be a symbol. A program without dispatchers traps at such a call, one rule
  for every accessor of the list.
- Freezing: a key that the realm leaves out is one no access of the program reaches, so SetIntegrityLevel needs only the
  stored keys. It refuses the rows whose keys carry no attributes (`rowsWithoutAttributes`). TestIntegrityLevel still
  refuses every partial row, since a missing key can change its answer.

## Acceptance criteria

- Both files pass (`constructor` needs the realm's `Iterator` in the test assembly, #9228, too).
- One form of the setter algorithm; no program without `Iterator` or an integrity call changes.

## Result

- `Symbol.toStringTag/weird-setter.js` passes; `constructor/weird-setter.js` passes with #9228 merged in.
- 35 control files that freeze a prototype or belong to `Iterator`: the failures left are one cross-realm file and three
  that need #9228.
- Three rows of #7739 and #8121 that expected an abort now compare with Node.
- 805 programs of `scripts/prepared-byte-identity.mts`: the same bytes as the branch of #9155.
