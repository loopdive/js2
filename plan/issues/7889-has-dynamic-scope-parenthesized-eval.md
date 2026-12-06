---
id: 7889
title: "hasDynamicScope: treat a parenthesised (eval)(s) as a direct eval"
status: blocked
created: 2026-12-06
updated: 2026-12-06
priority: low
feasibility: easy
reasoning_effort: medium
horizon: s
sprint: current
goal: ir-full-coverage
assignee: ttraenkler/L7711
related: [7844, 7885]
---

# `hasDynamicScope`: treat a parenthesised `(eval)(s)` as a direct eval

Found by RV's review of #7844 step A (PR #7918, 2026-12-06). It was taken back out of that PR because it is shared
code that the JS-environment (gc) output reaches.

**Blocked on:** the owner's OK for a change that can affect JS-environment output (CLAUDE.md: keep gc output
byte-identical while that lane exists).

## Problem

`hasDynamicScope` (`src/shared/binding-writes.ts`) recognises a direct eval only as a call whose callee is the bare
identifier `eval`. Under §13.3.6.1, `(eval)(s)` and `((eval))(s)` are direct evals too, because parentheses keep the
Reference. A function that holds one is treated as having no dynamic scope, so its names may resolve by checker
identity although the eval can read or write them.

Its IR callers on the JS target include:
- `fnctor-local-bindings`;
- `native-buffer-surface`;
- `module-binding-script-var`;
- `wrapper-construction`.

## Measured (2026-12-06)

The widening was measured on gc (default and wasi targets), comparing base `94cd14a25c` against base plus the
widening. The inputs were:
- all 59 test262 files containing `(eval)`, including `staging/sm/global/parenthesized-eval-is-direct.js`;
- 4 synthetic parenthesised direct-eval programs (a function, a nested function, an object method, an arrow).

Result: 126 compiles, all **byte-identical**. That shows no change on the corpus; it does not prove that no program
can change.

## Implementation Plan

- **Module:** `src/shared/binding-writes.ts`. `dynamicScopeOf` uses the shared paren-stripping `isDirectEvalCall`
  (`src/shared/body-references-own-this.ts`, exported by #7844) instead of its inline identifier check.
- **Reuses:** `isDirectEvalCall`. **Removes:** the last inline copy of the check.
- **Acceptance:**
  - the owner's OK is recorded here before merge;
  - the gc A/B on the sample corpus and on the 59 `(eval)` files, and `check:prepared-bytes`;
  - a test with a parenthesised direct eval that reads a local.
