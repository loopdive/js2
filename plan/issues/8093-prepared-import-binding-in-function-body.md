---
id: 8093
title: "Prepared path: a default or namespace import binding is not in scope inside a function body"
status: ready
created: 2026-12-16
updated: 2026-12-16
priority: medium
horizon: m
feasibility: medium
reasoning_effort: high
task_type: fix
area: ir
sprint: current
goal: ir-full-coverage
parent: 8046
depends_on: []
---

# Default and namespace import bindings inside a Prepared function body

Found in #8054 slice 3 (review finding 4, 2026-12-16). Inside a function body, the Prepared whole-program path
resolves a named import binding (`import { words } from "./pkg.mjs"`, then `words(x)`), but not a default or
namespace import binding. Both are refused at lowering:

```js
import __pkg from "./pkg.mjs";           // or: import * as __pkgNs from "./pkg.mjs";
export function run(iterations) {
  let sum = 0;
  for (let i = 0; i < iterations; i += 1) sum += Number(__pkg.words("a b").length);
  return sum;
}
```

Measured on the #8054 slice 3 branch (main `aecce7f1c2` merged, Node 24, 2026-12-16) with
`compilePreparedBenchmark(..., { target: "standalone" })`, a three-line package that exports `words`, `kebabCase` and a
default object:

- `import __pkg from …`: `abort-body: … body-shape-rejected: ir/from-ast: identifier "__pkg" is not in scope in run`
- `import * as __pkgNs from …`: `… identifier "__pkgNs" is not in scope in run`
- the same call through a named import compiles.

An object built from named imports inside the function (`const ns = { words }`) was refused the same way in the
slice 3 measurements.

## Impact

The npm-compat perf specs of lodash, webpack, moment, jest, stylelint and tailwindcss (`importClause: "__pkg"` or
`"* as __pkgNs"` in `tests/dogfood/npm-compat-perf-specs.mjs`) refuse on this even once their package compiles. The
generator labels such a refusal `driver: …` (`labelDriverShapeRefusal`), so the row does not blame the package.

## Implementation Plan

To be written by the implementer: locate where `ir/from-ast` resolves an identifier to a module binding (the named
import case that works), and give default and namespace import bindings the same resolution, reading the namespace as
the module's namespace object. Acceptance: both shapes above compile on the Prepared path and return the same value as
Node; a regression test under `tests/`; no change to gc output.
