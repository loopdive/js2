---
id: 8410
title: "Read @@match live in IsRegExp"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: implementation
area: ir
language_feature: IsRegExp and the RegExp constructor
goal: ir-full-coverage
depends_on: [8395]
related: [8056, 8389]
assignee: "ttraenkler/claude-lead"
---

# #8410 -- Read @@match live in IsRegExp

## Problem

IsRegExp (§7.2.8) reads the object's @@match before it looks at the [[RegExpMatcher]] slot. On the Prepared path
(standalone) a program that names Symbol may define that property, and every user of IsRegExp declined it: the RegExp
constructor refused the whole program at compile time ("RegExp construction with a possible Symbol.match override"), and
`includes`, `startsWith` and `endsWith` aborted at run time for any object argument.

## Measurements

Census of 2026-12-21/22 on main 16b7a835 plus #8403 (460 files that fail and mention RegExp): eight files stop at the
constructor's refusal, three at the String methods' abort. `String.prototype.matchAll` and
`RegExp.prototype[Symbol.matchAll]` (#8411) need the same step.

## Implementation Plan

Stacked on #8395, whose lookup of a symbol-keyed method (`string-symbol-protocol.ts`) it reads @@match with.

1. New module `src/ir/program/is-regexp.ts`: `isRealmRegExp`, `isRegExp`, `hasDefaultRegExpMatch` and
   `unlessIsRegExp` move there from `dynamic-regexp-test.ts`, which is long and holds the RegExp methods.
2. `isRegExp` runs the specification's steps where the program names Symbol (`byMatchProperty`). A program that does
   not keeps the present test and its bytes.
3. `getSymbolProperty` is the lookup taken out of `bySymbolMethod`, one function for both.
4. The RegExp constructor drops its refusal. A RegExp whose @@match is made false is still copied by its slots.

Duplicate removed: the second answer of `unlessIsRegExp` for programs that name Symbol. Not in scope: a Proxy argument
(named abort).

### Acceptance criteria

- The files above pass where IsRegExp was the only obstacle; none that passed stops passing.
- Programs that do not name Symbol keep their bytes.
- Code quality: one IsRegExp for all users; no function over the size budget; `dynamic-regexp-test.ts` shrinks.

## Result

Census on the Prepared path, real harness, 2026-12-22, 199 files (the eleven above, `built-ins/RegExp/*.js` without
the S15 files, `RegExp/Symbol.species`, String `includes`, `startsWith`, `endsWith`). Base: 0e49d5df7e (#8395).

- 181 pass before, 192 after. The eleven files that stopped at IsRegExp all pass; none that passed fails.
- A Proxy argument aborts by name.
- Size of ordinary programs, against #8395 at 9edc3cde1d: six small programs without Symbol, or with Symbol.iterator
  only, have the same size. `Symbol("a")` with `includes("x")` is 70,992 bytes against 71,058. Only a program that can
  reach Symbol.match pays for the live read, about 0.7 KB.

### After the review of #8395 (2026-12-22)

IsRegExp asks `mayReplaceSymbolMethod`, as `replace` and `split` do since that review: a program that only calls
`Symbol("a")` keeps the slot test. The same question replaces "names Symbol" in `String.prototype.match` and `search`,
which aborted in every such program and now answer; where the program can reach the symbol they still abort.

Also corrected: the expectation of `tests/issue-7354-o2-object-values.test.ts` ("answers no objects, and objects"),
stale on main.
