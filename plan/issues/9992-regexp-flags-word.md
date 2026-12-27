---
id: 9992
title: "Read the flags of an unchanged RegExp from its flags word"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
feasibility: medium
reasoning_effort: medium
task_type: performance
area: runtime
language_feature: regexp
goal: npm-library-support
sprint: current
---

# #9992 — Read the flags of an unchanged RegExp from its flags word

## Problem

`get RegExp.prototype.flags` (§22.2.6.4) reads eight properties, `hasIndices` to `sticky`, each a walk to a getter and
its call. `match`, `replace`, `matchAll` and `split` with a RegExp all begin with that read. In 13 of 126 sample calls
of npm packages it took 13 to 42 % of the time (V8 profile, main 2e9780cee, 2026-12-27).

| per operation, ns | Node 25.9 | before | after |
| --- | ---: | ---: | ---: |
| `/x/g.flags` | 11 | 475 | 49 |
| `"aabbcc".match(/b+/)` | 36 | 579 | 146 |

## Implementation Plan

The realm already knows when no program code can answer one of the reads: `ownProtocol` in `regexp-test-probe.ts`
(#9204; now in its own `regexp-own-protocol.ts`) tells a RegExp of the realm whose prototype is the unchanged `%RegExp.prototype%` (its guard mark, #8150) and
whose only own property is `lastIndex`.

- `buildRegExpFlagsBody` computes a flags word first, and makes the string from the word. For a RegExp that passes
  `ownProtocol` the word is its matcher's; for any other `this` the eight reads set its bits, in the same order as
  before.
- `native-realm-regexp-accessors.ts` passes the operands where the realm makes RegExp objects. The read of a matcher's field is shared with the single flag getters.
- No change to the IR and no second copy of the protocol test.

Acceptance: every way a program can change one of the reads answers as before (own property, replaced or deleted
getter, other prototype, subclass, `compile`, other receivers), and programs without a RegExp compile to the same bytes. A
program with one holds the getter and grows by about 235 bytes before optimization.

## Result

Two builds of the same package, alternating in one process:

| sample call | faster |
| --- | ---: |
| roman-numerals `toArabic` | 2.01x |
| compare-versions, two calls | 1.97x, 1.55x |
| pluralize, four calls | 1.32x to 1.43x |
| min-indent | 1.32x |
| strip-indent | 1.26x |
| minimist, two calls | 1.20x, 1.13x |
| dayjs, two calls | 1.05x, 1.14x |

The other 19 calls of these and five more packages with regular expressions stay within noise.

Tests: `tests/issue-9992-regexp-flags-word.test.ts`, twelve programs compared with Node.
