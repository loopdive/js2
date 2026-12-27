---
id: 10032
title: "The first pass reads written types itself: a compile makes no program of TypeScript"
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
priority: high
feasibility: hard
reasoning_effort: medium
task_type: refactor
area: ir, frontend
goal: ir-full-coverage
sprint: current
related: [8930, 9876, 9896, 9910, 10009]
---

# #10032 — The first pass without TypeScript's checker

## Problem

A public compile looks at the program twice. The second pass, over the JavaScript form, has js2's own checker (#10009). The
first one reads what the exports, a web page and a command need, and asked TypeScript for the types.

## Implementation Plan

- `src/checker/annotation-types.ts`: the type that an annotation names. The kinds of value come from `written-types.ts`
  (#9896); this adds what a caller of an export has to know: signatures, typed arrays, what a promise resolves to.
- `src/checker/declared-value-types.ts`: the type of a symbol from its declaration: an annotation, JSDoc, or a literal.
- `src/checker/class-members.ts` and `FoundTypes.membersOf`: the member of a class that `a.b` and `a["b"]` mean, for class
  fields with a fixed-width type (#8930).
- `own-checker.ts` joins them. The first pass and `withoutTypeHints` use it, with js2's flow behind it.
- TypeScript's checker is only made for `checkTypes`.

## Acceptance

- No program of TypeScript in a compile without `checkTypes`, on any target.
- The same answer as TypeScript for every global of a page.
- Quality: annotations are read in one place; no second reader of kinds.

## Result
