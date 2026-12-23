---
id: 8867
title: "Extract the rootToString condition list into a named predicate next to holdsRealmObject"
status: backlog
created: 2026-12-23
updated: 2026-12-23
priority: low
horizon: s
feasibility: easy
task_type: refactor
area: ir
goal: ir-full-coverage
related: [8848]
---

# One predicate for "may an ordinary object's tag differ from `Object`?"

Follow-up from the adversarial review of [#8848](./8848-implicit-to-string-tag.md) (finding 2).

`conversionBuilders` (`src/ir/program/dynamic-value-chains.ts`) chooses `rootToString` in its local helper
`rootToString(instr)` with the disjunction `tagged` (`deletes`, `argumentsObjects`, `admitted.includes("symbol")`,
`holdsRealmObject`, and `TAGGED_FAMILIES`). All of its terms answer one question: may an ordinary object's tag be
something other than `"Object"`? The question is a property of the program, not of the conversion, and the list
overlaps the family enumeration in `admittedKinds` (`src/ir/program/dynamic-value-kinds.ts`). It grows by one inline
term per PR.

## Implementation Plan

- Wait until the open PRs that edit this list have landed. On 2026-12-23 about 31 open PRs touched the file, and an
  extraction now would conflict with each of them.
- Add one named predicate next to `holdsRealmObject` in `dynamic-value-kinds.ts` (for example
  `objectsMayCarryTag(program, admitted)`), holding the terms and the `#NNNN` reasons for them in its comment.
- `rootToString` calls the predicate. Where `admittedKinds` tests the same families, it reuses the predicate
  or a shared part of it instead of repeating the list.
- Acceptance: emitted bytes unchanged for every program (the change is a pure refactor); the focused tests of the
  issues named in the comment still pass; the `tagged` condition in `rootToString` is one call.
