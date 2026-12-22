---
id: 8643
title: "Two program surveys at their 300-line limit: what reads one node moves out"
status: done
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: s
feasibility: easy
task_type: refactor
area: ir
goal: ir-full-coverage
sprint: current
related: [8441, 8492, 8587]
assignee: "ttraenkler/session-e"
---

# Two program surveys at their 300-line limit

`check:func-budget` refuses a function that grows past 300 lines. Two functions that most Prepared pull requests touch
are at that limit, so pull requests that pass alone fail in the merge queue once another one has landed:

| Function | Lines on main be15fa7e0f | Added by open heads (line counts, 2026-12-22) |
| --- | --- | --- |
| `programObjects` (`src/ir/objects/source-plain-objects.ts`) | 296 | 8477 +4 (in the queue), 8414 +5, 8529 +1, 8542 +1, 8579 +3, 8581 +3, 8416 +6, 8401 +3, 8397 +2, 8403 +1, 8509 +16 |
| `programDynamicContracts` (`src/ir/dynamic/source-dynamic-contracts.ts`) | 298 | 8471 +3, 8536 +2, 8542 +2, 8393 +2, 8461 +1, 8579 +1 |

8414 and 8471 failed the check on a trial merge with main.

## Implementation Plan

Take out what reads one node or one declaration and writes nothing of the function's state. Taking the surveys apart is
a larger change of its own (issue 8606 moves the program facts).

| New, module level, same file | From | Used |
| --- | --- | --- |
| `definesConstructor(node)` | the three tests that `present` and `functions` both spelled | twice |
| `valueOfPresenceTest(node)` | the `"valueOf" in o` block of the visitor | once |
| `foldedTagNameTest(globals)` | the local `isFoldedTagName` | once |
| `declaredOnlyByThisWrites(checker, name, outer)` | the end of `withFallbackIsGlobalProperty` | once |
| `propagatedResult(checker, declaration, propagated)` | the answer of the same name | once |

They stand beside siblings of the same form (`readsDescriptor`, `isSyncDelegation`, `sourceDynamicResult`).

Not taken: `iteratorKey`'s test of `Symbol.iterator`. `iteratorKeyReceiver` answers almost the same question, but not for
`Symbol?.iterator` and `(Symbol).iterator`; joining them changes programs.

**Constraint:** no line moves that an open pull request changes, so none of them gets a new conflict.

**Acceptance**

- Each function has at most 280 lines.
- Same output bytes for every program (`scripts/prepared-byte-identity.mts`), no test changes.
- `git merge-tree` of each pull request above with this branch has no conflict that it lacks with main.
- Quality: no new function takes more than three parameters or writes to the survey's state.
