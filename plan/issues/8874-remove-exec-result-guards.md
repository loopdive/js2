---
id: 8874
title: "Prepared path: one question for whether a program holds RegExp"
status: ready
sprint: current
created: 2026-12-23
updated: 2026-12-23
priority: low
feasibility: easy
reasoning_effort: low
task_type: refactor
area: ir
language_feature: RegExp
goal: maintainability
depends_on: [8847]
---

# #8874 -- Prepared path: one question for whether a program holds RegExp

## Problem

Since #8847 every match part is built, so `holdsRegExpExec(objects)` (`dynamic-value-kinds.ts`) answers what
`holdsFamily(program, "regexp")` answers. Its other arms are unreachable where the caller asked `holdsFamily` already:

- `dynamic-regexp-test.ts`, `regexpSymbolMethod`: its rungs exist only with the family;
- `dynamic-string-replace.ts`, the function replacement: `replace` returned before for a program without the family
  (the doc of `regexpReplace` still names the indices);
- `dynamic-prototype-methods.ts`, the `exec` rung, inside the test for the family.

One arm is **reachable**: `regexpMatchOrSearch`. `var s = "ab"; for (var c of s); s["match"]("b")` has the `match` rung,
because iterating a string holds String.prototype, but not the RegExp family, because `programObjects` adds that only
for `callsStringMethods` or a held String. It ends at the abort `NO_EXEC_RESULT` (pinned in
`tests/issue-7920-prepared-string-match.test.ts`), where node answers.

## Why not in #8847

Measured on 2026-12-23 against the heads of the open PRs: seven of them (8438, 8451, 8455, 8457, 8462, 8465, 8503)
change the import line of `holdsRegExpExec` in `dynamic-regexp-test.ts`, and 8664 adds a use of it. The removal would
give each a conflict or a compile error for no change in behaviour.

## Implementation Plan

After those PRs:

1. `programObjects` (`source-plain-objects.ts`): `iteratesString` counts as `callsStringMethods` does for a program that
   names `match` or `search`, so the family is held wherever the rung is.
2. Remove `NO_EXEC_RESULT`, its three arms and `holdsRegExpExec`; `programObjects` asks `realmFamilies.has("regexp")`.

Acceptance: the program above agrees with node; the proving programs keep their bytes; no use of either name is left.
