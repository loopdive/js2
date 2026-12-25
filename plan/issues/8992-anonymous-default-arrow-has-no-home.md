---
id: 8992
title: "An imported anonymous default arrow function is refused on the IR path"
status: wont-fix
completed: 2026-12-24
duplicate_of: 8974
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: s
complexity: S
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: modules
goal: ir-full-coverage
sprint: current
related: [8991, 8093]
---

# #8992 — an imported anonymous default arrow function is refused

**Duplicate.** The same problem as issue 8974, whose fix comes with the npm package work.

## Problem

Found by the npm release thread and checked on 2026-12-24 (main `6d5c829af`). On the Prepared path, on WasmGC and linear memory:

```js
// m.mjs
export default (s) => s;

// b.mjs
import d from "./m.mjs";
export function run(k) { return d(k) + 1; }
```

The compile is refused with `d reads an export with no Prepared home`. A top-level statement in `m.mjs` does not help.
Many small npm packages have this form.

These are right: `export default function (s) { … }`, `export default function f(s) { … }`,
`const f = (s) => s; export default f;`, `export default 5;` and `export const d = (s) => s;`.

## Cause

`isModuleInitDefaultExport` (`src/ir/modules/module-init.ts`) leaves out a default export whose expression defines a function
or a class, so the value gets no global, and `refuseUnloweredImports`
(`src/ir/modules/prepared-import-refusals.ts`) refuses the reader. Read from the code, not traced.

## Implementation Plan

- Give the expression the same global that `export default <expression>` without a function gets (#8093), with the function
  owned by the statement's unit.
- Remove the exclusion in `isModuleInitDefaultExport` as far as the lowering then covers it, instead of adding a second path.

## Acceptance criteria

1. The example answers 5 for `run(4)` on both backends. The name of the function is `default`.
2. The same holds for `export default class { … }` and `export default { f() { … } }`, or each is refused by name.
