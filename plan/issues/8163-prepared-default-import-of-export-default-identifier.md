---
id: 8163
title: "Prepared path: a default import of `export default <identifier>` reads the identifier live, not its snapshot"
status: ready
created: 2026-12-19
updated: 2026-12-19
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: fix
area: ir
sprint: current
goal: ir-full-coverage
parent: 8046
depends_on: []
---

# A default import of `export default <identifier>` reads the identifier live

Found in the #8093 review (2026-12-19). A wrong answer, on main before #8093 too.

```js
// pkg.mjs
let v = 1;
export default v;   // §16.2.3.7: *default* holds 1
v = 50;
// bench.mjs
import d from "./pkg.mjs";
export function run(n) { return d + n; }
```

`run(3)`: Node 4; main `b4e8d25a71` and the #8093 branch 53. `resolveModuleBinding` (`src/ir/program-source-units.ts`)
follows the TS checker's alias, which takes `export default v` for an alias of `v`; the spec makes it an
`AssignmentExpression` evaluated into the `*default*` binding. A namespace import's `ns.default` already answers 4 on the
#8093 branch, since it resolves through `src/ir/module-export-resolution.ts`.

## Scope

Resolve a default import (and `import { default as d }`) through `module-export-resolution.ts` as the namespace member
read does, so the read reaches the `ExportAssignment`'s `*default*` home, and record that read in
`declarationsReadAsValues`. A module that imports gets no home yet (#8161), so that case refuses instead of answering
wrongly; measure the test262 module-code sample for passes lost to that refusal before landing.

## Acceptance

The program above answers 4 or refuses; no test262 pass → not-pass in `language/module-code`, `language/import`,
`language/export`.
