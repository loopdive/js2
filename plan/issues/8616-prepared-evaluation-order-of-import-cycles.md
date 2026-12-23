---
id: 8616
title: "Prepared path: modules on an import cycle are evaluated in the wrong order"
status: ready
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir
sprint: current
goal: ir-full-coverage
parent: 8046
depends_on: []
related: [8569, 8093]
---

# Evaluation order of modules on an import cycle

InnerModuleEvaluation (ECMA-262 §16.2.1.6.1.3.1) visits the requested modules in source order, depth first, and
evaluates each one after them. The Prepared path orders a program with a cycle differently. Found by the review of #8569
(2026-12-22); main does the same.

```js
// entry.mjs
import "./x.mjs"; console.log("entry");
// x.mjs
import { k } from "./y.mjs"; import "./dep.mjs"; console.log("x"); export function back() {}
// y.mjs
import { back } from "./x.mjs"; console.log("y"); export function k() {}
// dep.mjs
console.log("dep"); export {};
```

Node prints `y, dep, x, entry`, the Prepared path `dep, x, y, entry`.

## What depends on it

- `src/ir/modules/prepared-import-refusals.ts` refuses `ns.name` and a default import of a binding of `dep` in `y`, but
  not a named import: it would be a ReferenceError or `undefined` in Node and is the initialized value here.
- An exported numeric `var` of a module on a cycle has a typed home whose value before its initializer is 0:
  `import { a } from "./a.mjs"; export var n = 5;` with `a.mjs` reading `String(n)` gives "0", Node "undefined".
- #8569 gives a module on a cycle no homes for untyped bindings, so most such programs are refused by name.

## Acceptance

- The order equals Node's for a cycle, two cycles with a shared module, and a module reached from a cycle.
- An early read of an exported `var` of a module on a cycle gives `undefined`, and of a `let` or `const` throws.
- The three rules above are then one: a read asks the binding's TDZ slot or its `undefined`, and no refusal is left.
