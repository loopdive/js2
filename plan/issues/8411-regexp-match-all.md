---
id: 8411
title: "RegExp.prototype[Symbol.matchAll] and String.prototype.matchAll"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: implementation
area: ir
language_feature: matchAll and RegExp String iterators
goal: ir-full-coverage
depends_on: [8410]
related: [8129, 8234, 8389, 8395]
assignee: "ttraenkler/claude-lead"
---

# #8411 -- RegExp.prototype[Symbol.matchAll] and String.prototype.matchAll

## Problem

On the Prepared path (standalone) `RegExp.prototype` held no property under `Symbol.matchAll`,
%RegExpStringIteratorPrototype% did not exist, and `"s".matchAll(re)` was refused at compile time.

## Measurements

Census of 2026-12-21/22 on main 16b7a835 plus #8403 (460 files that fail and mention RegExp): 48 files stop at the
missing `Symbol.matchAll` key, three at the String method.

## Implementation Plan

Stacked on #8410, whose live IsRegExp decides whether the argument is a RegExp.

1. One row in each existing table: `REGEXP_SYMBOL_METHODS`, `ITERATOR_OBJECTS`, `NATIVE_STRING_PROTOTYPE_ALGORITHMS`.
   Selectors at the very end of `NATIVE_INTRINSIC_SELECTORS`, one by one.
2. `src/ir/program/regexp-string-iterator.ts`: CreateRegExpStringIterator and `next`. [[IteratedObject]] is a private
   Array of the RegExp, the string and the flags. `next` runs RegExpExec, so a program's own `exec` counts.
3. `src/ir/program/regexp-match-all.ts`: the two methods. The species comes from `speciesConstructor` (#8234).

Reused, with a copy removed each: `iteratorNext`, the frame of every family's `next`, taken out of
`iteratorObjectNext`; `takeMatch`, one match of a global RegExp, taken out of `eachGlobalMatch`; `lengthNumber`
(ToLength), written out in `advance` before; `regExpCreate`, written out in `regexpMatchOrSearch` before; and
`constructRegExp`, the constructor's own body as a built-in's step.

### Acceptance criteria

- The matchAll files pass where these methods were the only obstacle; no file that passed stops passing.
- Programs that neither use matchAll nor hold %Symbol% keep their bytes.
- Code quality: no second loop over matches, no second iterator frame, no unit over the size budgets.

## Result

RESULT
