---
id: 8643
title: "`programObjects` reaches its 300-line limit: three predicates move out"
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

# `programObjects` reaches its 300-line limit

`programObjects` (`src/ir/objects/source-plain-objects.ts`) decides which parts of the realm a program can reach. It has
296 lines on main be15fa7e0f. PR 8477, now in the merge queue, adds 4, and `check:func-budget` refuses growth past 300.
Every later PR that adds a line there then fails in the queue. By line count of the open heads (2026-12-22): 8414 +5,
8529 +1, 8542 +1, 8579 +3, 8581 +3, 8416 +6, 8401 +3, 8397 +2, 8403 +1, 8509 +16. PR 8414 failed the check on a
trial merge with be15fa7e0f.

## Implementation Plan

Take out what reads one node and writes nothing of the function's state. The rest of the visitor writes to about 40
locals; taking that apart is a larger change of its own (issue 8606 moves the program facts).

| New, module level, same file | From | Used |
| --- | --- | --- |
| `definesConstructor(node)` | the three tests `present` and `functions` spelled twice | twice |
| `valueOfPresenceTest(node)` | the `"valueOf" in o` block | once |
| `foldedTagNameTest(globals)` | the local `isFoldedTagName` | once |

The three stand beside `readsDescriptor`, `isSyncDelegation` and `iteratesValue`, which have the same form.

Not taken: `iteratorKey`'s test of `Symbol.iterator`. `iteratorKeyReceiver` answers almost the same question, but not for
`Symbol?.iterator` and `(Symbol).iterator`; joining them changes programs.

**Constraint:** no line that an open PR changes in this function moves, so none of them gets a new conflict.

**Acceptance**

- The function has at most 275 lines.
- Same output bytes for every program (`scripts/prepared-byte-identity.mts`), no test changes.
- `git merge-tree` of each PR above with this branch has no conflict that it lacks with main.
- Quality: no parameter list longer than two, no state passed out of the visitor.
