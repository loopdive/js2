---
id: 9104
title: "A case block's let, const or class may hide an outer name"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: medium
horizon: s
feasibility: easy
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8952, 8477, 9102]
assignee: "ttraenkler/npm-corpus"
---

# Shadowing in a case block

`minimatch` (a package eslint loads) holds, in a closure whose outer function has a `r`:

```js
switch (e.t) { case "lit": let r = t ? st(e.ch) : void 0; return { re: r }; case "any": … }
```

A block hides outer names since #8952, a case block did not: "redeclaration of 'r'" refused the program.

## Implementation Plan

- `src/ir/bindings/block-shadowing.ts`: `hideShadowed` takes a case block too. A clause that runs without the one that
  declares the name finds the checked cell of the entry (`entry-lexicals.ts` handles case blocks already), so it throws
  the ReferenceError.
- `src/ir/from-ast.ts`, `lowerSwitchStatement`: the discriminant is lowered with the outer names, then the case block is
  entered, then its tests are lowered in its scope. The empty scope that a callback filled later goes away.
- `src/ir/control-flow/switch-dispatch.ts`: `switchTests` answers the hint, `switchDiscriminant` takes the value, so it
  needs no callbacks.

Acceptance: the programs of `tests/issue-9104-case-block-shadows.test.ts` print what Node prints.

## Result

As planned. Not part of it, and older: an outer `let r = "a"` that is written only through an inner `r` refuses
("mutable binding 'r' (string) has no slot representation"), in a block as in a case block.
