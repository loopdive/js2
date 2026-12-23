---
id: 8612
title: "Prepared path: escape and unescape as values and as properties of the global object"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: feature
area: ir, runtime
goal: ir-full-coverage
depends_on: [8400, 8572]
related: [4516, 8400, 8572]
---

# #8612 — Prepared path: `escape` and `unescape` as values

#8400 serves the direct calls of `escape` and `unescape` (Annex B §B.2.1). Eight files of
`test/annexB/built-ins/{escape,unescape}` read the function itself (`length`, `name`, `not-a-constructor`,
`prop-desc`) and still do not pass; two more (`argument_bigint`) stop at a BigInt literal.

## Implementation Plan

#8572 holds the URI functions as values, driven by one name list. The two names join that list; no new arm.

| module | change |
| --- | --- |
| `src/shared/contracts/realm-string-functions.ts` | `HELD_STRING_FUNCTION_NAMES` becomes the URI functions plus Annex B's pair, each named by its own list |
| `src/runtime/contracts/native-realm-catalog.ts` | rows from both lists, no property of the global object (#8679); Annex B's are marked legacy and normative optional, as its other members are; the two selectors beside the URI functions' |
| `src/ir/program/native-realm-requirements.ts` | a family of their own: their contracts throw nothing, so a program that only calls `escape` holds no more than before |

Acceptance: the eight files pass but the two `prop-desc.js`, none is lost; no name is spelled outside the lists and the contract table.

## Result (2026-12-23, branch `claude/ir-escape-values`, on top of #8572)

| tree | passing of the 35 files in `annexB/built-ins/{escape,unescape}` |
| --- | ---: |
| main `e5731fa4c2` (full IR run) | 0 |
| #8400 (its own measurement) | 25 |
| this branch (`prepared-census.mts --harness real`, all 35 run) | 31 |

Open:

- the two `argument_bigint.js` files, at `unsupported expression kind BigIntLiteral`;
- waiting for #8679: `annexB/built-ins/{escape,unescape}/prop-desc.js`, which read the property's
  descriptor from the global object. As for `parseInt`, any access of that property is the named abort, because a bare
  `escape` reads the intrinsic and would miss a write.

`escape(...list)` works now, because a spread call goes through the held value. Not solved here: where a program's
top-level code calls nothing, a function nobody calls refuses the whole program if it calls one of these functions
through a value (`escape(...a)`, `escape?.(a)`, `new escape(1)`, `a.map(escape)`, `escape.call(null, a)`,
`var f = escape; f(a)`). The message (`physical setup cannot be materialized … js.closure.call:1`) names neither the
function nor the call. The gap is older: `Math.abs`, `String` and `Boolean(...a)` have it on main. It gets its own issue.
