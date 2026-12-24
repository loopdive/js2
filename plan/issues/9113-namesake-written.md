---
id: 9113
title: "Prepared IR path: a local whose name only another binding writes"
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
related: [7014, 8952, 9104]
assignee: "ttraenkler/npm-corpus"
---

# A write of an inner namesake

`minimatch` (eslint loads it) holds, in one function:

```js
let r = "[^/]*?";
{ let r = ""; r += c; }
return r;
```

It refused: "mutable binding 'r' (string) has no slot representation" (measured with eslint, 2026-12-24).
`collectMutatedLetNames` collects written locals by name. The step before it, `widensLocalToDynamic`, asks by symbol, so
the outer text, which nothing writes, kept its text type. A text has no slot, and the binding was refused.

## Implementation Plan

- `bindLocalName` (`src/ir/from-ast.ts`), by `onlyNamesakesWritten` (`closure-captures.ts`): on the Prepared lane, where the value has no slot and nothing writes the
  declaration's own binding (`preparedBindingRewritten`, which exists and answers by symbol), the name binds as an SSA local, as an
  unwritten one does. The question is asked only where the compile was refused before, so every program that compiled
  keeps its bytes.
- Rejected: collecting the written names by symbol. `mutatedLets` is read by name in over 20 places and on both lanes.

Acceptance: `tests/issue-9113-namesake-written.test.ts` agrees with Node; outer bindings that are written still work.

## Result

As planned: the ten programs agree with Node.
