---
id: 9770
title: "A key of a binding pattern is taken for the page's global of that name"
status: done
completed: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
priority: high
feasibility: easy
reasoning_effort: low
task_type: bug
area: ir
goal: ir-full-coverage
sprint: current
related: [9298, 9168]
---

# #9770 — `({ top: p }) => p` is refused

## Problem

```js
const f = ({ top: p, name }) => p + name;
console.log(f({ top: 1, name: 2 }));
// The IR path does not support 'top' yet.
```

It keeps `marked` 18.4.4 from compiling. Every name of a global that the page has and the path does not serve is refused so
(`length`, `status`, `event`, `parent`), where the pattern stands in a parameter without a type.

## Cause

`valueSymbol` (`src/ir-option/name-reads.ts`) leaves out what stands as the `name` of its parent. The key of a binding
element is its `propertyName`. It asks the checker for the key's symbol, and where the pattern has no type, the checker
answers the variable of that name.

## Implementation Plan

`valueSymbol` asks `isPropertyKeyName` and `isLabelName` (`src/shared/identifier-positions.ts`), which know every such
position, in place of its own test for labels.

## Acceptance criteria

- Names of globals as keys of patterns in parameters, with a default and with a nested pattern, compile and run, in
  JavaScript and TypeScript.
- A pattern's default that reads such a global is still refused.
- No second list of the positions of property names.

## Result

`tests/issue-9770-global-names-as-keys.test.ts`. The program above prints 3. `marked` 18.0.2 compiles for WASI.
