---
id: 9170
title: "Prepared path: `super[k]` with a computed key answers `undefined` for a built-in member the realm left out"
status: ready
created: 2026-12-24
updated: 2026-12-24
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

- `superReference`: for an element access, ask as `unlessUnpinned` (`dynamic-member-access.ts`) does, for reads and
  writes, through one helper both use.
- Acceptance: the program above ends by name or answers as node; `super.name` and constant keys keep their bytes; no
  second copy of the question.
