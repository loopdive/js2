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
depends_on: [8161]
---

# A default import of `export default <identifier>` reads the identifier live

Found in the #8093 review (2026-12-19). A wrong answer on main before #8093; since #8093's round 2 a refusal.

```js
// pkg.mjs
let v = 1;
export default v;   // §16.2.3.7: *default* holds 1
v = 50;
// bench.mjs
import d from "./pkg.mjs";
export function run(n) { return d + n; }
```

`run(3)`: Node 4; main `197afd8286` 53. `resolveModuleBinding` (`src/ir/program-source-units.ts`) follows the TS
checker's alias, which takes `export default v` for an alias of `v`; the spec makes it an `AssignmentExpression`
evaluated into the `*default*` binding. A namespace import's `ns.default` answers 4, since it resolves through
`src/ir/module-export-resolution.ts`. With both in one program (`.tmp/rv2/c7.mts` `ns-default-and-import-default`),
Node 5, main 54. The #8093 branch refuses a default import whose `export default <identifier>` names a written binding
(`prepared-import-refusals.ts`).

## Implementation Plan

- **Module.** `src/ir/program-source-units.ts` (`resolveModuleBinding`): a default import (and `import { default as
  d }`) resolves through `ModuleExports.importBinding`, so the read reaches the `ExportAssignment`'s `*default*` home,
  as `ns.default` does; `declarationsReadAsValues` records the read through the same resolution.
- **Depends on #8161:** only a leaf's `export default` has a home today, and a non-leaf `export default v` read
  through the checker alias passes in test262 today; routing it to a missing home would refuse it. Land after #8161
  gives every `export default` a home, or keep the checker alias for an unwritten identifier.
- **Reuse / removed:** reuses the export resolution and the `*default*` home; removes the written-identifier refusal
  in `prepared-import-refusals.ts`. Part of #8164's fold of import reads into `module-export-resolution.ts`.
- **Code-quality acceptance:** no second resolution of a default import; the checker alias is no longer asked for it.

## Acceptance

Both programs answer as Node; no test262 pass → not-pass in `language/module-code`, `language/import`,
`language/export`.
