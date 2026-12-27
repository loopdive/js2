---
id: 9774
title: "Prepared path: `replace` and `split` by a RegExp with its own `exec` or flags"
status: done
assignee: ttraenkler/es5-rest
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ir
language_feature: regexp
goal: spec-completeness
sprint: current
related: [7826, 8389, 8395, 9738]
---

# #9774 — a RegExp's own `exec` and flags

## Problem

`"abc".replace(r, "x")` and `"abc".split(r)` run the realm's matcher, which reads neither an `exec` nor flags that the
program gave `r` or `RegExp.prototype`. Where they are there, the call ends the program ("on a RegExp with an own property
besides lastIndex"). Only a program that names `Symbol` runs the steps of `@@replace` and `@@split`, which read them.
`staging/sm/RegExp/split-deleted-flags.js` and `staging/sm/String/replace-bad-dollar-single-quote.js` stop there.

## Implementation Plan

`source-plain-objects.ts`: a program that writes, deletes or defines a property that these steps read (`exec`, `flags`,
the name of a flag) and holds a RegExp gets the two methods in `regexpSymbolMethods`, as one that names their symbols
does. No new lowering: `dynamic-string-replace.ts` and `dynamic-string-split.ts` have asked that set since #8389.

The check goes by the name alone, whatever object is written, but for `this`: `config.global = 1` beside a `replace` or
`split` of a RegExp costs about 70 KB in a small program. A program without either method pays nothing.

**Left out.** `Object.assign(r, { exec })`, a replaced `constructor` and an unrelated own property (`r.foo = 1`) are still
the abort in a small program.

**Acceptance criteria.** Both files pass and the programs below agree with node; a program without such a write has the
same bytes. Code quality: one predicate, no second path.

## Result

Both files pass (2026-12-26, on main of that day).
