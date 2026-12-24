---
id: 8345
title: "RegExp VM: word boundary inside a lookbehind reads the wrong unit"
status: done
completed: 2026-12-22
sprint: current
created: 2026-12-21
updated: 2026-12-22
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: bug
area: runtime
language_feature: RegExp lookbehind
goal: spec-completeness
assignee: "ttraenkler/claude-es2018-regexp"
---

# #8345 -- RegExp VM: word boundary inside a lookbehind reads the wrong unit

## Problem

`\b` and `\B` inside a lookbehind give the wrong answer in the WasmGC RegExp VM:

```js
"abc def".match(/(?<=\b)[d-f]{3}/); // null, should be ["def"]
"ab cdef".match(/(?<=\B)\w{3}/); // ["cde"], should be ["def"]
```

A lookbehind body runs with direction -1. At dispatch entry the VM loads `CH`, the unit a consuming op reads: the
unit at `sp` going forward, the unit at `sp - 1` going backward. The word-boundary arm (`wboundArm`,
`src/runtime/wasmgc/values/regexp-vm-arms.ts`) took `CH` as "the unit after sp" in both directions, so in a
lookbehind it compared the unit before `sp` with itself and never saw a boundary. The TypeScript mirror
(`assertionHolds`, `src/codegen/regex/match-units.ts`) reads both neighbours by side and is correct.

## Measurement

IR census (`scripts/ir-census/prepared-census.mts`, real harness) on main f7a235c5be, 2026-12-21:
`built-ins/RegExp/lookBehind/word-boundary.js` fails with a thrown Test262Error. Split by assertion on the same
head, cases #1 and #2 of the file fail and #3 and #4 pass.

## Implementation Plan

Target module: `src/runtime/wasmgc/values/regexp-vm-arms.ts`, the shared RegExp VM runtime (both compiler paths
use it; this is a runtime fix, not a direct-AST feature).

- One helper `neighbourUnit(operands, after)` pushes the unit at `sp` or at `sp - 1`, or -1 past that end of the
  input. It replaces the two guarded neighbour reads that exist today: the "before" read inside `wboundArm` and
  the one inside `multilineAnchorMatch` (BOL / EOL with the `m` flag).
- `wboundArm` reads both neighbours through it and no longer depends on the direction-specific `CH`.

Acceptance criteria:

- `\b` / `\B` inside positive and negative lookbehinds agree with node, as do `^` / `$` with the `m` flag inside a
  lookbehind (the anchor arm now shares the helper) and forward `\b` / `\B`.
- `built-ins/RegExp/lookBehind/word-boundary.js` passes on the IR path; no RegExp or String test that passes
  today loses its pass.
- Code quality: the file has one guarded neighbour read instead of two, and shrinks.

## Result

Measured 2026-12-22 with `scripts/run-test262-vitest.sh` (`TEST262_COMPILER_PATH=ir`, target standalone) at
57296c1e84 on 1,593 files: every `built-ins/RegExp` file, every `String.prototype`
`match` / `matchAll` / `replace` / `replaceAll` / `search` / `split` file and every RegExp literal file that passed
in the official IR run on main 16b7a835 (1,570 files), plus the 23 ES2018 RegExp files that did not.

| | official run (main 16b7a835) | this change |
| --- | --- | --- |
| pass of the 1,570 passing files | 1,570 | 1,570 |
| `lookBehind/word-boundary.js` | fail | pass |
| lost passes | | 0 |

The base column is the official run, not a run of mine on the merge base. The other 22 non-passing files are
unchanged (other mechanisms).

`regexp-vm-arms.ts` shrinks by 15 lines. The multiline anchor arm changes its emitted bytes without changing its
answers (it now reads its neighbour through the shared helper); the word-boundary arm changes its answers only
inside a lookbehind.
