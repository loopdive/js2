---
id: 9219
title: "Prepared path: String.prototype.replace of a text expands a template that holds `$`"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
feasibility: easy
task_type: bugfix
area: ir
language_feature: string-replace
goal: npm-library-support
sprint: current
parent: 7354
related: [7931, 8429, 8395, 8928, 9010]
---

# `text.replace("x", "[$&]")` with a text as the search value

```js
"abc".replace("b", "[$&]"); // node: "a[b]c", standalone: ends the program by name
```

marked builds its regular expressions this way while it loads (`source.replace("name", other)` where the other text
holds a `$`), so it never got past that. `replaceAll` has expanded such a template since #8429; `replace` (#7931) is
older than `get-substitution.ts` and still refused.

## Implementation Plan

All in `src/ir/program/string-search-replace.ts`:

- `replace` and `replaceAll` become one method (`replacing`) over what they differ in, which occurrences are replaced
  (`firstMatch`, `everyMatch`). `templateOf` gives the replacement both use, so the refusal and the second copy of the
  template arm go, and so do the two shapes of a replacement (`FirstReplacement`, `EveryReplacement`).
- A template the source spells is known to hold a `$` or not, so only one arm is written for it.

Acceptance: the same answers as Node for `replace` and `replaceAll` over subjects, searches and templates with every form
of `$`; the module is shorter than before; a program whose template has no `$` does not grow.

## Result

2026-12-25, on main 7f910289b3.

- `tests/prepared-string-replace-string-search.test.ts` compares 275 combinations for each method with Node.
- Size: a program with `"aba".replace("a", "x")` 23,693 to 23,552 bytes; one with a template known only at run time
  61,580 to 62,032.
- marked loads now. Its first sample call then needs `Number.parseInt` as in PR 8827 (with it 1 of 2 calls answer as
  Node) and the second the iteration of a string (#9010).
- All 805 rows of `scripts/prepared-byte-identity.mts` equal main.

A fresh-context review (278 comparisons with Node, no wrong answer) asked for the reuse of `nativeText`, one exit in
`templateOf`, one place for "an argument the call does not pass is the text `undefined`" (`constantArgumentOf`) and a
name of its own for the replacement's type; all are in.
