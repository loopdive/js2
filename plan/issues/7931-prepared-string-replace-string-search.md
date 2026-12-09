---
id: 7931
title: "String.prototype.replace with a search value that is not a RegExp (Prepared path)"
status: done
completed: 2026-12-09
created: 2026-12-09
updated: 2026-12-09
priority: medium
horizon: s
feasibility: medium
sprint: current
goal: ir-full-coverage
parent: 7350
related: [7700, 7826]
---

# String.prototype.replace with a search value that is not a RegExp

## Problem

On the Prepared path, `String.prototype.replace` runs only with a realm RegExp as the search value (#7700). Any other
search value is the run-time abort "String.prototype.replace with a search value that is not a RegExp". The ES5
Prepared census of 2026-12-08/09 (main 5f97e0aa / a9df2da8, local, standalone, honest oracle) has 12 files at that
abort and 6 at "with a function replacement"; the latter are all RegExp searches and stay out of scope here.

## Implementation Plan

Target structure:

- New module `src/ir/program/dynamic-string-replace.ts` (§22.1.3.19 steps 3–13 for a string search), beside its
  siblings `dynamic-string-split.ts` and `dynamic-string-concat.ts`. Steps in the specification's order:
  - ToString(this);
  - ToString(searchValue);
  - IsCallable(replaceValue), else ToString(replaceValue);
  - the realm's `js.object.string-index-of`;
  - the two `js.object.string-substring` halves around the match, joined with `string.concat`.
  - A function replacement is called like Array callbacks are (`irClosureMethodReference(3)`, `this` undefined) with
    (matched, position, string), and its answer converted.
  - A template holding `$` is the run-time abort. A string search has no captures, but `$&`, `` $` ``, `$'` and `$$`
    would need GetSubstitution, which lives in the RegExp VM.
- `dynamic-regexp-test.ts` `regexpReplace`: the not-RegExp arm runs the string search. Two cases stay the abort:
  - the program names `Symbol` (an object may hold its own @@replace);
  - the search is %RegExp.prototype% or inherits from it (its @@replace is the realm's).
- Reuse:
  - `argumentText` (ToString of an argument, "undefined" when absent) moves beside `toPropertyKey` in
    `dynamic-object-statics.ts`: the native-string half of `stringArgument`, shared without an import cycle.
  - Split's inline "inherits RegExp.prototype" arm becomes `unlessRegExpHeir`, shared by split and replace, which
    removes the duplicate.
  - The position arithmetic is `string-positions.ts`.

Acceptance:

- the census files at the abort pass or move to a named gap;
- no pass → not-pass on the measured subset;
- quality: no second ToString / heir / position helper; the module follows split's shape.

## Result

Census of 260 files (the 140 ES5 files that call `.replace(` or `.split(`, plus 120 random `built-ins/String` files),
branch on main a9df2da8 against the 2026-12-08/09 main census, local, standalone, honest oracle: 19 failures now
pass (12 `String/prototype/replace`, 6 `language/function-code/10.4.3-1-10x` whose callback checks its `this`, 1
`concat` that may be main's own progress), 0 pass → not-pass. The 6 remaining replace failures are function
replacements with a RegExp search (the realm's RegExp replace has no callback): a separate gap.
