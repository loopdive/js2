---
id: 9170
title: "Prepared path: `super[k]` with a computed key answers `undefined` for a built-in member the realm left out"
status: done
created: 2026-12-24
updated: 2026-12-25
completed: 2026-12-25
priority: low
horizon: s
feasibility: easy
task_type: bugfix
area: ir
language_feature: super
goal: ir-full-coverage
sprint: backlog
parent: 7354
related: [7692, 8901, 9158]
---

# `super[k]` with a computed key does not ask what the realm left out

```js
class X extends Error { static g(k) { return typeof super[k]; } }
X.g("bi" + "nd"); // node: "function", standalone: "undefined"
```

`o[k]` asks `js.object.unheld` first and ends the program by name (#7692). `superReference`
(`src/ir/objects/super-references.ts`) calls the shared [[Get]] without that question.

## Implementation Plan

- The shared member accesses (`dynamic-shared-member-access.ts`, #8863) get two members whose receiver is not the object
  looked up, `get_from` and `set_from`. Their body is `computedAccess`, as for `Reflect.get` with a receiver, so there is
  no second copy of the question.
- `superReference` calls them for a computed key. `super.x` and `super["x"]` spell theirs and keep the shared [[Get]] and
  [[Set]]; `literalFieldName` decides which it is.
- Acceptance: the program above ends by name; `super.name` keeps its bytes.

## Result

`tests/issue-9170-super-computed-left-out-member.test.ts`. The program above, and the same below a user's class, end by
name; programs that read, write or call by any other key answer as before. A program with a computed `super[k]` grows by
0.7 % to 2.7 % (16 small programs), others keep their bytes.
