---
id: 9376
title: "IR: stored functions keep their text when the program around them is edited"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-25
updated: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
parent: 9375
related: [9188]
assignee: "ttraenkler/claude-incremental-rebuild"
---

# #9376 — Stored functions keep their text when the program around them is edited

## Problem

The function store (#9188) finds a function by its text. Measured 2026-12-25 on
the branch of PR 9071 (`2d0e59af5`, Node 22.24): Acorn is compiled into an empty
store, one local variable in `getLineInfo` is renamed, and Acorn is compiled
again. 855 of 1,401 questions find no answer, although the finished code of no
function depends on that name.

Three fields shift in functions nobody edited:

| Field | Holds | Shifts when |
| --- | --- | --- |
| `prototypeMethod` of a call or closure | file and offset of a method on a prototype | any character is added or removed before it |
| `ordinal` of a function | its place among its siblings | a function is added before it |
| `name` of a function, and of a reference to one | `…__closure_73` | a closure is added before it |

## Implementation Plan

`relocatable-function.ts` already numbers identities by their first use and
keeps a table of what each number stands for. These three fields join it: no new
mechanism, no change to a stage or to the store.

- `prototypeMethod` is an identity: passes hand it on and never read it.
- `ordinal` and `name` are numbered only on the function itself, and `name`
  also on a reference whose binding is a unit. A property name, a runtime
  function's name and the ordinal of a field stay in the text.

Acceptance: identical bytes without a store, while it fills and from it; an edit
costs questions only for functions that differ; one numbering for all of it, no
second mechanism beside the identities.

## Result

Questions without an answer, of about 1,400 (Acorn) and 276 (`richards`, a
class-based benchmark):

| Edit | Before | After |
| --- | --- | --- |
| Acorn: rename a local variable | 855 | 21 |
| Acorn: add a statement with a message | 884 | 258 |
| Acorn: add a helper function | 938 | 288 |
| Acorn: add a method | 1,203 | 267 |
| richards: add a helper function | 66 | 9 |
| richards: add a method | 81 | 6 |

- 805 of 805 proving programs have the same bytes without a store, while one
  store fills across programs, and from it.
- The rest of the misses in Acorn are functions with an error message that says
  its own line (`Not supported by js2: … (m.mjs:5898:22)`). A place inside a
  text of the program cannot be told from the program's own text, and folding
  can move it into another text, so it is not numbered. #9375 lists it.
- Build time hardly moves (Acorn 42.5 and 38.8 s, one run each): the stages
  that use the store are a small part of a build. This is a precondition for
  #9375, not a speed-up of its own.
- Nothing to simplify in the touched code: the change adds rows to the existing
  numbering.

Review (fresh context, 2026-12-25): no input found that gives a wrong result,
after following all 122 files the stages reach. Fixed from it: a loose test
bound, a needless helper, and the rule for pass authors is now stated at
`functionStage`.
